import "./style.css";
import * as THREE from "three";
import { SoundEngine } from "./audio/sound";
import { GAME_NAME } from "./branding";
import {
  type Creature,
  CREATURE_SPECIES,
  Creatures,
  type CreatureSpecies,
  NIGHT_GUESTS,
  SPECIES,
} from "./game/creatures";
import { type DiscoveryId, Journal } from "./game/discoveries";
import { Bag, craft, digSeconds, dropFor } from "./game/items";
import { createTranslator, resolveLocale, type Translator } from "./i18n";
import { GamepadInput } from "./input/gamepad";
import { ChunkMeshManager } from "./render/chunk-mesh-manager";
import { CpuRenderer } from "./render/cpu-renderer";
import { CreatureRenderer } from "./render/creature-renderer";
import { environmentAt } from "./render/environment";
import { HeldBlock } from "./render/held-block";
import { Particles } from "./render/particles";
import { Rain } from "./render/rain";
import { QUALITY_PROFILES, WorldRenderer } from "./render/renderer";
import { DAY_LENGTH_SECONDS, STARTUP_PHASE, skyStateAt } from "./render/sky";
import { createTextureAtlas } from "./render/texture-atlas";
import { applyWeather, type Weather, weatherAt } from "./render/weather";
import { PlayerController } from "./player/controller";
import { BlockInteraction } from "./player/interaction";
import { aabbFromFeetPosition, aabbIntersectsSolid } from "./player/physics";
import { raycastVoxels } from "./player/raycast";
import { defaultSettings, type Settings, SettingsStore } from "./settings";
import { Hotbar, sanitizeHotbar } from "./ui/hotbar";
import { Hud } from "./ui/hud";
import { Inventory } from "./ui/inventory";
import { Menu } from "./ui/menu";
import { isTouchDevice, TouchControls } from "./ui/touch-controls";
import { BLOCKS, BlockId, isSolid } from "./world/blocks";
import { CHUNK_HEIGHT, CHUNK_SIZE, worldToChunk } from "./world/coords";
import { EditStore } from "./world/edit-store";
import { mulberry32 } from "./world/rng";
import { loadPlayerSave, storePlayerSave } from "./world/player-save";
import { findPleasantSpawn } from "./world/spawn";
import {
  type ChunkGenerator,
  ChunkStreamer,
  createSyncGenerator,
  createWorkerGenerator,
} from "./world/streamer";
import { Biome, createColumnSampler, SEA_LEVEL } from "./world/terrain";
import { World } from "./world/world";

const DEFAULT_SEED = 2026;
const LAST_SEED_KEY = "voxel-world:last-seed";
const STREAM_RADIUS_CPU = 4;
const WARMUP_RADIUS_CHUNKS = 2;
const SAVE_INTERVAL_MS = 4000;
const PET_REACH = 4.5;

// Debug handle for the end-to-end harness (scripts/visual-check.mjs): lets
// an automated browser assert on game state instead of guessing from
// pixels, and stage a shot (time of day, vantage point) for screenshots.
declare global {
  interface Window {
    /** Called by the Android shell's back button; true = handled here. */
    __nativeBack?: () => boolean;
    __mc?: {
      position: () => { x: number; y: number; z: number };
      blockAt: (x: number, y: number, z: number) => number;
      target: () => { x: number; y: number; z: number } | null;
      pitch: () => number;
      mode: () => string;
      renderer: () => "webgl" | "cpu";
      touch: () => boolean;
      loadedChunks: () => number;
      meshedChunks: () => number;
      pendingChunks: () => number;
      seed: number;
      /** Freezes the clock at a day phase (0..1); null lets it run again. */
      setTime: (phase: number | null) => void;
      setQuality: (level: string) => void;
      teleport: (x: number, y: number, z: number, yaw: number, pitch: number) => void;
      groundAt: (x: number, z: number) => number;
      locate: (biome: number, skip?: number) => { x: number; z: number; h: number } | null;
      stats: () => Record<string, number | undefined>;
      hotbar: () => number[];
      flying: () => boolean;
      inventoryOpen: () => boolean;
      gameMode: () => string;
      setMode: (mode: string) => void;
      /** What's in the Adventure bag, by block id. */
      bag: () => Record<string, number>;
      give: (block: number, amount: number) => void;
      discoveries: () => string[];
      digging: () => number;
      /** The animals around, nearest first. */
      creatures: () => {
        id: number;
        species: string;
        x: number;
        y: number;
        z: number;
        mood: string;
        distance: number;
      }[];
      /** Stages an animal for tests and screenshots. */
      addCreature: (species: string, x: number, z: number, facing?: number) => boolean;
      clearCreatures: () => void;
      settings: () => Record<string, string | number | boolean>;
      /** Forces the weather (overcast, rain in 0..1); null returns to the forecast. */
      setWeather: (overcast: number | null, rain?: number) => void;
      /** Stages a scene for screenshots; not recorded as a player edit. */
      setBlock: (x: number, y: number, z: number, id: number) => void;
    };
  }
}

/** A dead "Play" button is the worst failure mode a browser game can
 * have. If anything at all goes wrong during boot — and the WebGL and
 * worker paths already have their own fallbacks — say so, visibly, in the
 * menu the player is already looking at. */
function showFatalError(error: unknown, t: Translator): void {
  const content = document.querySelector("#overlay-content");
  if (!content) return;
  const message = error instanceof Error ? error.message : String(error);
  const screen = document.createElement("div");
  screen.className = "menu-screen";
  const title = document.createElement("h2");
  title.textContent = t("fatalTitle", { name: GAME_NAME });
  const detail = document.createElement("p");
  detail.textContent = message;
  const hint = document.createElement("p");
  hint.className = "panel-hint";
  hint.textContent = t("fatalHint");
  screen.append(title, detail, hint);
  content.replaceChildren(screen);
}

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function boot(): void {
  const app = document.querySelector<HTMLDivElement>("#app");
  if (!app) throw new Error("#app not found");
  const hotbarContainer = document.querySelector<HTMLDivElement>("#hotbar");
  if (!hotbarContainer) throw new Error("#hotbar not found");
  const menuRoot = document.querySelector<HTMLElement>("#overlay-content");
  if (!menuRoot) throw new Error("#overlay-content not found");

  // A shareable world: ?seed=1234 loads the same terrain for everyone.
  // Without one, return to the world played last.
  const params = new URLSearchParams(window.location.search);
  const parseSeed = (text: string | null): number =>
    text === null ? NaN : Number.parseInt(text, 10);
  const fromUrl = parseSeed(params.get("seed"));
  const fromLast = parseSeed(readStorage(LAST_SEED_KEY));
  const SEED = Number.isFinite(fromUrl)
    ? fromUrl
    : Number.isFinite(fromLast)
      ? fromLast
      : DEFAULT_SEED;
  try {
    window.localStorage.setItem(LAST_SEED_KEY, SEED.toString());
  } catch {
    // Private browsing: the world just won't be remembered.
  }

  const touch = isTouchDevice();
  const cores = navigator.hardwareConcurrency || 4;
  const settings = new SettingsStore(window.localStorage, defaultSettings({ touch, cores }));
  // URL overrides, for benchmarks and the screenshot harness.
  const qualityParam = params.get("quality");
  if (
    qualityParam === "low" ||
    qualityParam === "medium" ||
    qualityParam === "high" ||
    qualityParam === "ultra"
  ) {
    settings.values.quality = qualityParam;
  }
  const langParam = params.get("lang");
  if (langParam === "en" || langParam === "fr") settings.values.language = langParam;
  const t = createTranslator(resolveLocale(settings.values.language, navigator.languages));
  document.documentElement.lang = t.locale;
  const viewParam = Number.parseInt(params.get("view") ?? "", 10);
  if (Number.isFinite(viewParam)) {
    settings.values.viewDistance = Math.max(2, Math.min(16, viewParam));
  }

  const world = new World(SEED);
  const atlas = createTextureAtlas(SEED);
  const sampleColumn = createColumnSampler(SEED);
  const sound = new SoundEngine();
  sound.setVolume(settings.values.volume);

  // The renderer: WebGL2 when the browser can, an in-house CPU raycaster
  // when it can't. Same world, same physics, same controls either way.
  let webgl: WorldRenderer | null = null;
  let cpu: CpuRenderer | null = null;
  let chunkMeshes: ChunkMeshManager | null = null;
  let particles: Particles | null = null;
  let heldBlock: HeldBlock | null = null;
  let rain: Rain | null = null;
  let creatures: Creatures | null = null;
  let creatureView: CreatureRenderer | null = null;
  let highlight: THREE.LineSegments | null = null;
  let digVeil: THREE.Mesh | null = null;
  try {
    const renderer = new WorldRenderer(
      app,
      SEED,
      settings.values.quality,
      settings.values.viewDistance,
    );
    const meshes = new ChunkMeshManager(
      renderer.scene,
      world,
      { terrain: renderer.terrainMaterial, water: renderer.waterMaterial },
      Math.max(1, Math.min(3, cores - 2)),
    );
    const directOutput = (): boolean =>
      !QUALITY_PROFILES[renderer.qualityLevel].post || !renderer.supportsPost;
    const sparks = new Particles(renderer.scene, SEED, directOutput());
    // The camera carries the held block, so it has to be part of the scene.
    renderer.scene.add(renderer.camera);
    const hand = new HeldBlock(renderer.camera, renderer.uniforms, directOutput());
    const shower = new Rain(renderer.scene, directOutput());
    // Fewer animals on a phone; none at all with the CPU raycaster.
    const population = touch ? 10 : 16;
    const animals = new Creatures(
      {
        getBlock: (x, y, z) => world.getBlock(x, y, z),
        isLoaded: (x, z) => world.hasChunk(worldToChunk(x), worldToChunk(z)),
        land: (x, z) => {
          const column = sampleColumn(x, z);
          return {
            height: column.terrainHeight,
            biome: column.biome,
            snowy: column.isSnowy || column.frozen,
          };
        },
      },
      mulberry32((SEED ^ Date.now()) >>> 0),
      population,
    );
    const herds = new CreatureRenderer(
      renderer.scene,
      renderer.uniforms,
      population + NIGHT_GUESTS + 8,
      {
        direct: directOutput(),
        shadows: renderer.hasShadows,
      },
    );
    renderer.onMaterialsChanged = () => {
      herds.setOptions({ direct: directOutput(), shadows: renderer.hasShadows });
      meshes.setMaterials({ terrain: renderer.terrainMaterial, water: renderer.waterMaterial });
      sparks.setDirect(directOutput());
      hand.setDirect(directOutput());
      shower.setDirect(directOutput());
    };
    creatures = animals;
    creatureView = herds;
    heldBlock = hand;
    rain = shower;
    highlight = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.004, 1.004, 1.004)),
      new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.75 }),
    );
    highlight.visible = false;
    highlight.renderOrder = 15;
    renderer.scene.add(highlight);
    // A dark veil that thickens over a block as it's dug.
    digVeil = new THREE.Mesh(
      new THREE.BoxGeometry(1.006, 1.006, 1.006),
      new THREE.MeshBasicMaterial({
        color: 0x000000,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      }),
    );
    digVeil.visible = false;
    digVeil.renderOrder = 14;
    renderer.scene.add(digVeil);
    if (params.has("fullres")) renderer.lockFullResolution();
    webgl = renderer;
    chunkMeshes = meshes;
    particles = sparks;
  } catch (webglError) {
    console.warn("WebGL2 unavailable, switching to the CPU raycaster:", webglError);
    cpu = new CpuRenderer(app, world, SEED);
  }
  const view = webgl ?? cpu;
  if (!view) throw new Error("no renderer could be created");
  const { camera, domElement } = view;

  const editStore = new EditStore(window.localStorage, SEED);
  const streamer = new ChunkStreamer(world, {
    // One extra ring of data beyond what's drawn: lighting a chunk reads
    // all eight of its neighbors.
    radius: webgl ? settings.values.viewDistance + 1 : STREAM_RADIUS_CPU,
    editStore,
    shape: webgl ? "disc" : "square",
    meshWhenSurrounded: webgl !== null,
    onLoad: (cx, cz) => {
      chunkMeshes?.chunkLoaded(cx, cz);
    },
    onUnload: (cx, cz) => {
      chunkMeshes?.chunkUnloaded(cx, cz);
    },
  });
  const receive = (cx: number, cz: number, buffer: Uint8Array): void => {
    streamer.receive(cx, cz, buffer);
  };
  let generator: ChunkGenerator;
  try {
    if (typeof Worker === "undefined") throw new Error("workers unavailable");
    generator = createWorkerGenerator(SEED, receive, cores >= 6 ? 2 : 1);
  } catch {
    // No module workers? Generate on the main thread — slower on chunk
    // arrival, but the game works everywhere.
    generator = createSyncGenerator(SEED, receive);
  }
  streamer.attachGenerator(generator);

  // Start where the player left off, or somewhere pleasant.
  const saved = loadPlayerSave(window.localStorage, SEED);
  const spawn = findPleasantSpawn(SEED);
  const startX = saved?.x ?? spawn.x;
  const startZ = saved?.z ?? spawn.z;
  // Ground under the player's feet before the first frame; the rest streams in.
  streamer.warmUp(startX, startZ, WARMUP_RADIUS_CHUNKS);

  const player = new PlayerController(camera, domElement, world, startX, startZ, {
    sensitivity: settings.values.sensitivity,
    invertY: settings.values.invertY,
    autoJump: settings.values.autoJump,
    viewBob: settings.values.viewBob,
    fov: settings.values.fov,
  });
  if (saved) {
    // Only trust a saved position that isn't inside rock (the world
    // generator may have changed since it was written).
    const stuck = aabbIntersectsSolid(aabbFromFeetPosition(saved), (x, y, z) =>
      isSolid(world.getBlock(x, y, z)),
    );
    if (!stuck && saved.y > 0 && saved.y < CHUNK_HEIGHT + 64) player.restore(saved);
  }

  const hotbar = new Hotbar(hotbarContainer, atlas.canvas, sanitizeHotbar(saved?.hotbar), (name) =>
    t.block(name),
  );
  if (saved) hotbar.select(saved.slot);
  const inventory = new Inventory(app, atlas.canvas, t);

  // ---- game mode: Creative (everything, unlimited) or Adventure ----
  const modeParam = params.get("mode");
  let mode: "creative" | "adventure" =
    modeParam === "adventure" || modeParam === "creative" ? modeParam : (saved?.mode ?? "creative");
  const bag = new Bag(saved?.bag);
  const journal = new Journal(saved?.journal as { found?: unknown; placed?: unknown } | undefined);
  const inventoryState = (): { bag: Bag | null; journal: Journal } => ({
    bag: mode === "adventure" ? bag : null,
    journal,
  });
  const celebrate = (found: DiscoveryId[]): void => {
    for (const id of found) {
      hud.announce(t("discovered", { name: t.discovery(id) }));
      sound.discover();
    }
  };
  const hud = new Hud(app);
  hud.setStatsVisible(settings.values.showStats);

  const interaction = new BlockInteraction(
    camera,
    domElement,
    world,
    chunkMeshes ?? { blockChanged: () => undefined },
    hotbar,
    player,
  );
  interaction.onEdit = (edit) => {
    editStore.record(edit.x, edit.y, edit.z, edit.id);
    heldBlock?.use();
    if (edit.id === BlockId.AIR) {
      sound.breakBlock(edit.previous);
      particles?.burst(edit.x, edit.y, edit.z, edit.previous);
      if (mode === "adventure") {
        // What was dug goes in the bag — and onto the hotbar if it's new.
        const drop = dropFor(edit.previous);
        if (drop !== BlockId.AIR && bag.add(drop) > 0 && !hotbar.contents.includes(drop)) {
          const free = hotbar.contents.findIndex((block) => bag.count(block) === 0);
          if (free >= 0) hotbar.setSlot(free, drop);
        }
      }
      celebrate(journal.dug(edit.previous));
    } else {
      sound.placeBlock(edit.id);
      if (mode === "adventure") bag.remove(edit.id);
      celebrate(journal.built(edit.id));
    }
  };

  // ---- animals ----
  const look = new THREE.Vector3();
  /** The animal under the crosshair, unless there's a wall in between. */
  const targetedCreature = (): Creature | null => {
    if (!creatures) return null;
    camera.getWorldDirection(look);
    const wall = raycastVoxels(camera.position, look, PET_REACH, (x, y, z) =>
      isSolid(world.getBlock(x, y, z)),
    );
    return creatures.pick(camera.position, look, wall?.distance ?? PET_REACH);
  };
  interaction.intercept = () => {
    const creature = targetedCreature();
    if (!creature) return false;
    if (creatures?.pet(creature)) {
      heldBlock?.use();
      sound.creature(creature.species, 1);
      const top = creature.y + SPECIES[creature.species].body.height * creature.size;
      particles?.hearts(creature.x, top, creature.z);
      celebrate(journal.befriended(creature.species));
    }
    return true;
  };
  if (creatures) {
    creatures.onCall = (creature) => {
      const p = player.position;
      const distance = Math.hypot(creature.x - p.x, creature.y - p.y, creature.z - p.z);
      if (player.isActive && distance < 22)
        sound.creature(creature.species, 0.6 * (1 - distance / 22));
    };
  }
  interaction.onDigTick = (block) => {
    sound.step(block);
  };
  bag.onChange = () => {
    hotbar.refresh();
    inventory.refresh();
  };
  const applyMode = (): void => {
    const adventure = mode === "adventure";
    interaction.digSeconds = adventure ? digSeconds : undefined;
    interaction.canPlace = adventure ? (block) => bag.count(block) > 0 : undefined;
    hotbar.setCounts(adventure ? (block) => bag.count(block) : null);
    player.setFlightAllowed(!adventure);
    touchControls?.setFlightAllowed(!adventure);
  };
  interaction.onPick = (id) => {
    hotbar.pick(id);
  };

  /** Photo mode: everything but the world is hidden. */
  let hudHidden = false;
  let wantScreenshot = false;
  const gamepad = new GamepadInput();
  let padDriving = false;

  // ---- time of day ----
  let gameTime = saved?.time ?? STARTUP_PHASE * DAY_LENGTH_SECONDS;
  let frozenTime: number | null = null;
  let forcedWeather: Weather | null = null;
  /** Lightning: a flash that decays, and when the next strike is due. */
  let flash = 0;
  let nextStrike = 20;

  const persist = (): void => {
    storePlayerSave(window.localStorage, SEED, {
      ...player.pose(),
      // Absolute, not wrapped to a day: the weather is a function of it.
      time: gameTime,
      hotbar: [...hotbar.contents],
      slot: hotbar.selectedSlot,
      mode,
      bag: bag.toJSON(),
      journal: journal.toJSON(),
    });
  };

  hotbar.onChange = () => {
    hud.announce(t.block(BLOCKS[hotbar.selectedBlock].name));
    sound.select();
  };

  // ---- inventory ----
  const setInventory = (open: boolean): void => {
    if (open === inventory.isOpen) return;
    if (open && !player.isActive) return;
    if (open) inventory.show(inventoryState());
    else inventory.hide();
    interaction.enabled = !open;
    if (open) player.openUi();
    else player.closeUi();
    sound.click();
  };
  inventory.onChoose = (block) => {
    hotbar.assign(block);
    setInventory(false);
  };
  inventory.onCraft = (recipe) => {
    if (mode !== "adventure" || !craft(bag, recipe)) return;
    sound.placeBlock(recipe.output);
    hud.announce(
      t("crafted", { amount: recipe.amount, name: t.block(BLOCKS[recipe.output].name) }),
    );
    if (!hotbar.contents.includes(recipe.output)) {
      const free = hotbar.contents.findIndex((block) => bag.count(block) === 0);
      if (free >= 0) hotbar.setSlot(free, recipe.output);
    }
    celebrate(journal.crafted());
  };
  inventory.onClose = () => {
    setInventory(false);
  };

  // ---- on-screen controls for touch devices ----
  const touchControls = touch
    ? new TouchControls(app, {
        isActive: () => player.isActive && !inventory.isOpen,
        onInput: (input) => {
          player.setExternalInput(input);
        },
        onLook: (dx, dy) => {
          player.lookBy(dx, dy);
        },
        onBreak: () => {
          interaction.breakTargetedBlock();
        },
        onPlace: () => {
          interaction.placeTargetedBlock();
        },
        onPause: () => {
          player.releaseControl();
        },
        onInventory: () => {
          setInventory(true);
        },
        onToggleFly: () => {
          player.toggleFlight();
        },
      })
    : null;
  let touchVisible = false;
  touchControls?.setFlying(player.isFlying);
  applyMode();

  // ---- menu and settings ----
  const menu = new Menu(menuRoot, settings, {
    seed: SEED,
    touch,
    t,
    onLanguageChange: () => {
      persist();
      window.location.reload();
    },
    mode,
    onModeChange: (next) => {
      mode = next;
      applyMode();
      persist();
    },
    canUsePost: webgl?.supportsPost ?? false,
    onClick: () => {
      sound.unlock();
      sound.click();
    },
    onOpenWorld: (seed) => {
      persist();
      const url = new URL(window.location.href);
      url.searchParams.set("seed", seed.toString());
      window.location.href = url.toString();
    },
    onResetWorld: () => {
      editStore.clear();
      window.location.reload();
    },
  });

  const applySetting = (values: Settings, key: keyof Settings): void => {
    switch (key) {
      case "quality":
        webgl?.setQuality(values.quality);
        break;
      case "viewDistance":
        webgl?.setViewDistance(values.viewDistance);
        if (webgl) streamer.setRadius(values.viewDistance + 1);
        break;
      case "fov":
        player.options.fov = values.fov;
        break;
      case "sensitivity":
        player.options.sensitivity = values.sensitivity;
        break;
      case "invertY":
        player.options.invertY = values.invertY;
        break;
      case "autoJump":
        player.options.autoJump = values.autoJump;
        break;
      case "viewBob":
        player.options.viewBob = values.viewBob;
        break;
      case "volume":
        sound.setVolume(values.volume);
        break;
      case "showStats":
        hud.setStatsVisible(values.showStats);
        break;
      case "language":
        break; // applied by a reload (see the menu's onLanguageChange)
    }
  };
  settings.onChange(applySetting);

  player.onResume = () => {
    sound.unlock();
    sound.setPaused(false);
    menu.markStarted();
  };
  player.onPause = () => {
    inventory.hide();
    interaction.enabled = true;
    menu.show("main");
    sound.setPaused(true);
    persist();
  };
  player.onFlightChange = (flying) => {
    hud.announce(t(flying ? "flying" : "walking"));
    touchControls?.setFlying(flying);
  };
  player.events = {
    onStep: (block) => {
      sound.step(block);
    },
    onJump: () => {
      sound.jump();
    },
    onLand: (fallSpeed, block) => {
      sound.land(fallSpeed, block);
    },
    onSplash: (entering) => {
      sound.splash(entering);
      const p = player.position;
      if (entering) particles?.splash(p.x, Math.floor(p.y) + 0.9, p.z);
    },
  };

  // Android's back button: close what's open, then pause; only from the
  // menu does it leave the app (the shell sends it to the background).
  window.__nativeBack = () => {
    if (inventory.isOpen) {
      setInventory(false);
      return true;
    }
    if (player.isActive) {
      player.releaseControl();
      return true;
    }
    return false;
  };

  window.addEventListener("keydown", (e) => {
    if (e.repeat) return;
    if (e.code === "KeyE") {
      setInventory(!inventory.isOpen);
    } else if (e.code === "Escape" && inventory.isOpen) {
      // Escape already released the pointer; leave play cleanly.
      player.releaseControl();
    } else if (e.code === "F3") {
      e.preventDefault();
      settings.set("showStats", !settings.values.showStats);
    } else if (e.code === "F1") {
      // Photo mode: nothing on screen but the world.
      e.preventDefault();
      hudHidden = !hudHidden;
      app.classList.toggle("hud-hidden", hudHidden);
    } else if (e.code === "F2") {
      e.preventDefault();
      wantScreenshot = true;
    }
  });

  window.addEventListener("resize", () => {
    webgl?.resize(window.innerWidth, window.innerHeight);
    cpu?.resize(window.innerWidth, window.innerHeight);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      persist();
      sound.setPaused(true);
    } else if (player.isActive) {
      sound.setPaused(false);
    }
  });
  window.addEventListener("pagehide", persist);

  // ---- how far underground is the camera? ----
  let caveFactor = 0;
  let caveColumnKey = "";
  let caveColumnHeight = 0;
  const caveTarget = (): number => {
    const c = camera.position;
    const bx = Math.floor(c.x);
    const bz = Math.floor(c.z);
    const key = `${bx.toString()},${bz.toString()}`;
    if (key !== caveColumnKey) {
      caveColumnKey = key;
      caveColumnHeight = sampleColumn(bx, bz).terrainHeight;
    }
    if (c.y > caveColumnHeight - 5) return 0;
    // Under the natural surface: a cave only if there's a roof overhead.
    const from = Math.floor(c.y) + 1;
    for (let y = from; y < Math.min(CHUNK_HEIGHT, from + 48); y++) {
      if (isSolid(world.getBlock(bx, y, bz))) return 1;
    }
    return 0;
  };

  /** Where fireflies may appear: over grass, on dry land. */
  const fireflyGround = (x: number, z: number): number => {
    const profile = sampleColumn(Math.floor(x), Math.floor(z));
    const meadow =
      profile.biome === Biome.PLAINS ||
      profile.biome === Biome.FOREST ||
      profile.biome === Biome.AUTUMN;
    return meadow && profile.terrainHeight > SEA_LEVEL ? profile.terrainHeight : -1;
  };

  window.__mc = {
    position: () => ({ ...player.position }),
    blockAt: (x, y, z) => world.getBlock(x, y, z),
    target: () => {
      const hit = interaction.raycastFromCamera();
      return hit ? { x: hit.blockX, y: hit.blockY, z: hit.blockZ } : null;
    },
    pitch: () => player.eyePitch,
    mode: () => player.mode,
    renderer: () => (webgl ? "webgl" : "cpu"),
    touch: () => touchControls !== null,
    loadedChunks: () => world.loadedChunkCount,
    meshedChunks: () => chunkMeshes?.meshedChunkCount ?? world.loadedChunkCount,
    pendingChunks: () => streamer.pendingCount,
    seed: SEED,
    setTime: (phase) => {
      frozenTime = phase === null ? null : phase * DAY_LENGTH_SECONDS;
    },
    setQuality: (level) => {
      if (level === "low" || level === "medium" || level === "high" || level === "ultra") {
        settings.set("quality", level);
      }
    },
    teleport: (x, y, z, yaw, pitch) => {
      player.restore({ x, y, z, yaw, pitch, flying: true });
    },
    groundAt: (x, z) => sampleColumn(x, z).terrainHeight,
    locate: (biome, skip = 0) => {
      let found = 0;
      for (let radius = 0; radius < 4000; radius += 24) {
        for (let i = -radius; i <= radius; i += 24) {
          for (const [x, z] of [
            [i, -radius],
            [i, radius],
            [-radius, i],
            [radius, i],
          ] as const) {
            const p = sampleColumn(x, z);
            if (p.biome === biome && found++ >= skip) return { x, z, h: p.terrainHeight };
          }
        }
      }
      return null;
    },
    stats: () => ({
      ...webgl?.stats(),
      quads: chunkMeshes?.quadTotal,
      queued: chunkMeshes?.queuedCount,
      scale: webgl?.renderScale,
      fps: hud.fps,
    }),
    hotbar: () => [...hotbar.contents],
    flying: () => player.isFlying,
    inventoryOpen: () => inventory.isOpen,
    gameMode: () => mode,
    setMode: (next) => {
      if (next !== "creative" && next !== "adventure") return;
      mode = next;
      applyMode();
    },
    bag: () => bag.toJSON(),
    give: (block, amount) => {
      bag.add(block as BlockId, amount);
    },
    discoveries: () => journal.toJSON().found,
    digging: () => interaction.digProgress?.fraction ?? 0,
    creatures: () => {
      const p = player.position;
      return (creatures?.list ?? [])
        .filter((c) => !c.leaving)
        .map(({ id, species, x, y, z, mood }) => ({
          id,
          species,
          x,
          y,
          z,
          mood,
          distance: Math.hypot(x - p.x, y - p.y, z - p.z),
        }))
        .sort((a, b) => a.distance - b.distance);
    },
    addCreature: (species, x, z, facing) => {
      const known = CREATURE_SPECIES.find((s): s is CreatureSpecies => s === species);
      if (!known || !creatures) return false;
      const y = creatures.floorAt(known, Math.floor(x), Math.floor(z));
      if (y === null) return false;
      const { isSnowy, frozen } = sampleColumn(Math.floor(x), Math.floor(z));
      const creature = creatures.add(known, x, y, z, isSnowy || frozen);
      if (facing !== undefined) {
        // Holds the pose for the camera.
        creature.yaw = facing;
        creature.heading = facing;
        creature.timer = 1e9;
      }
      return true;
    },
    clearCreatures: () => {
      creatures?.list.splice(0);
    },
    settings: () => ({ ...settings.values }),
    setWeather: (overcast, amount = 0) => {
      forcedWeather = overcast === null ? null : { overcast, rain: amount };
    },
    setBlock: (x, y, z, id) => {
      if (!(id in BLOCKS) || y < 1 || y >= CHUNK_HEIGHT) return;
      world.setBlock(x, y, z, id as BlockId);
      chunkMeshes?.blockChanged(x, y, z, id);
    },
  };

  // Installable and playable offline (web production builds only; the
  // desktop and mobile shells already ship every file on disk).
  if (import.meta.env.PROD && import.meta.env.MODE !== "native" && "serviceWorker" in navigator) {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => undefined);
  }

  let lastTime = performance.now();
  let lastSave = lastTime;
  let lastLook = lastTime;
  const frame = (time: number): void => {
    const frameDelta = time - lastTime;
    const dt = Math.min(frameDelta / 1000, 0.1); // clamp to avoid a huge step after a tab switch
    lastTime = time;
    gameTime += dt;
    const clock = frozenTime ?? gameTime;

    // Adaptive quality: feed the real frame cadence so the renderer can
    // trade resolution for a fluid frame rate on weaker (mobile) hardware.
    webgl?.tickAdaptive(frameDelta);

    const controlsVisible = player.isActive && !inventory.isOpen;
    if (touchControls && controlsVisible !== touchVisible) {
      touchVisible = controlsVisible;
      touchControls.setVisible(touchVisible);
    }
    hotbar.enabled = player.isActive && !inventory.isOpen;

    const pad = gamepad.poll(dt);
    if (pad) {
      if (pad.pause) {
        if (player.isActive) player.releaseControl();
        else player.requestControl();
      }
      if (player.isActive) {
        if (pad.inventory) setInventory(!inventory.isOpen);
        if (!inventory.isOpen) {
          // Only take over movement while the pad is actually in use, so
          // it never fights the keyboard or the touch joystick.
          if (pad.active || padDriving) {
            padDriving = pad.active;
            player.setExternalInput(
              pad.active
                ? {
                    forward: pad.forward,
                    right: pad.right,
                    jump: pad.jump,
                    sprint: pad.sprint,
                    descend: pad.descend,
                  }
                : null,
            );
          }
          if (pad.lookX !== 0 || pad.lookY !== 0) player.lookBy(pad.lookX, pad.lookY);
          if (pad.breakBlock) interaction.breakTargetedBlock();
          if (pad.placeBlock) interaction.placeTargetedBlock();
          if (pad.hotbarStep !== 0) hotbar.cycle(pad.hotbarStep);
          if (pad.toggleFlight) player.toggleFlight();
        }
      }
    }

    streamer.update(player.position.x, player.position.z);
    player.update(dt);

    if (chunkMeshes) {
      chunkMeshes.setFocus(player.position.x, player.position.z);
      for (const { cx, cz } of streamer.drainDirty(64)) chunkMeshes.updateChunk(cx, cz);
      chunkMeshes.pump();
    }

    interaction.update(dt);
    const digging = interaction.digProgress;
    if (digVeil) {
      digVeil.visible = digging !== null;
      if (digging) {
        digVeil.position.set(digging.x + 0.5, digging.y + 0.5, digging.z + 0.5);
        (digVeil.material as THREE.MeshBasicMaterial).opacity = 0.12 + 0.5 * digging.fraction;
      }
    }

    const aiming = player.isActive && !inventory.isOpen;
    const animal = aiming ? targetedCreature() : null;
    hud.setHint(
      animal && animal.happy <= 0
        ? t(touch ? "petHintTouch" : "petHint", { name: t.creature(animal.species) })
        : null,
    );
    const hit = aiming && !animal ? interaction.raycastFromCamera() : null;
    if (highlight) {
      highlight.visible = hit !== null;
      if (hit) highlight.position.set(hit.blockX + 0.5, hit.blockY + 0.5, hit.blockZ + 0.5);
    }
    cpu?.setHighlight(hit ? { x: hit.blockX, y: hit.blockY, z: hit.blockZ } : null);

    caveFactor += (caveTarget() - caveFactor) * (1 - Math.exp(-dt * 1.6));
    const underwater = player.eyeInWater;

    // Weather follows the game clock, not the (possibly frozen) time of day.
    const weather = forcedWeather ?? weatherAt(SEED, gameTime);
    flash = Math.max(0, flash - dt * 5);
    if (weather.rain > 0.75) {
      nextStrike -= dt;
      if (nextStrike <= 0) {
        flash = 1;
        nextStrike = 9 + Math.random() * 22;
        if (caveFactor < 0.5) sound.thunder();
      }
    }
    const environment = applyWeather(environmentAt(clock), weather, flash * (1 - caveFactor));
    const sheltered = rain?.sheltered(camera.position) ?? false;

    sound.update({
      night: environment.night,
      underwater,
      cave: caveFactor,
      speed: Math.hypot(player.velocity.x, player.velocity.y, player.velocity.z),
      rain: weather.rain,
      sheltered,
    });

    // The journal looks around about once a second.
    if (player.isActive && time - lastLook > 1000) {
      lastLook = time;
      const here = sampleColumn(Math.floor(player.position.x), Math.floor(player.position.z));
      celebrate(
        journal.observe({
          biome: here.biome,
          y: player.position.y,
          underground: caveFactor > 0.5,
          swimming: underwater,
          flying: player.isFlying,
          night: environment.night,
          rain: weather.rain,
          snowing: here.frozen || here.isSnowy,
        }),
      );
    }

    if (time - lastSave > SAVE_INTERVAL_MS && player.isActive) {
      lastSave = time;
      persist();
    }

    hud.frame(time, {
      x: player.position.x,
      y: player.position.y,
      z: player.position.z,
      chunks: world.loadedChunkCount,
      seed: SEED,
      note: webgl
        ? `${webgl.qualityLevel} ${Math.round(webgl.renderScale * 100).toString()}%`
        : `cpu ${(cpu?.internalWidth ?? 0).toString()}p`,
    });

    if (creatures && creatureView) {
      creatures.update(dt, {
        player: player.position,
        yaw: camera.rotation.y,
        night: environment.night,
        range: Math.min(44, settings.values.viewDistance * CHUNK_SIZE - 8),
      });
      creatureView.update(creatures, camera.position);
    }

    if (webgl) {
      const open = 1 - caveFactor;
      heldBlock?.setBlock(hotbar.selectedBlock);
      heldBlock?.update(
        dt,
        player.bob,
        [
          environment.ambientSky[0] * open + environment.lightColor[0] * 0.45 * open + 0.16,
          environment.ambientSky[1] * open + environment.lightColor[1] * 0.45 * open + 0.15,
          environment.ambientSky[2] * open + environment.lightColor[2] * 0.45 * open + 0.13,
        ],
        player.isActive && !hudHidden,
      );
      particles?.update(
        dt,
        player.position,
        environment.night * open,
        [
          environment.ambientSky[0] * open + environment.lightColor[0] * 0.5 * open + 0.02,
          environment.ambientSky[1] * open + environment.lightColor[1] * 0.5 * open + 0.02,
          environment.ambientSky[2] * open + environment.lightColor[2] * 0.5 * open + 0.02,
        ],
        window.innerHeight * webgl.renderer.getPixelRatio(),
        camera.fov,
        environment.exposure,
        fireflyGround,
      );
      // Cold places get snow instead of rain.
      const here = sampleColumn(Math.floor(camera.position.x), Math.floor(camera.position.z));
      rain?.update(
        dt,
        camera,
        world,
        underwater ? 0 : weather.rain * open,
        here.frozen || here.isSnowy,
        [
          environment.ambientSky[0] + environment.lightColor[0] * 0.3,
          environment.ambientSky[1] + environment.lightColor[1] * 0.3,
          environment.ambientSky[2] + environment.lightColor[2] * 0.3,
        ],
        environment.exposure,
      );
      webgl.setWeather(weather.overcast, weather.rain);
      webgl.setCaveFactor(caveFactor);
      webgl.setEnvironment(environment, time / 1000, underwater);
      webgl.render();
      if (wantScreenshot) {
        // The drawing buffer is only readable in the task that drew it.
        wantScreenshot = false;
        webgl.domElement.toBlob((blob) => {
          if (!blob) return;
          const link = document.createElement("a");
          link.href = URL.createObjectURL(blob);
          link.download = `${GAME_NAME.toLowerCase()}-${Date.now().toString()}.png`;
          link.click();
          setTimeout(() => {
            URL.revokeObjectURL(link.href);
          }, 5000);
        }, "image/png");
        hud.announce(t("screenshotSaved"));
      }
    } else if (cpu) {
      cpu.applySky(skyStateAt(clock));
      cpu.render(clock);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

try {
  boot();
} catch (error) {
  console.error(error);
  showFatalError(error, createTranslator(resolveLocale("auto", navigator.languages)));
}
