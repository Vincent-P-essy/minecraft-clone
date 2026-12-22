import {
  aabbFromFeetPosition,
  aabbIntersectsSolid,
  type Body,
  GRAVITY,
  moveAndCollide,
  type SolidQuery,
  type Vec3,
} from "../player/physics";
import { BlockId, LIGHT_EMISSION, LIGHT_OPACITY, SOLID } from "../world/blocks";
import { CHUNK_HEIGHT } from "../world/coords";
import { Biome } from "../world/terrain";

/** The animals that share the world: they wander, graze, rest at night,
 * paddle, look up when the player comes near — and follow whoever pets
 * them for a while. Nothing can hurt them and they can't hurt anything.
 *
 * This is the simulation only: no Three.js, no DOM. It keeps a small
 * population around the player, appearing and leaving out of the way, and
 * reads the world through three small queries, so it runs in a test
 * against a hand-made patch of ground. */

export const CREATURE_SPECIES = [
  "rabbit",
  "deer",
  "fox",
  "duck",
  "tortoise",
  "penguin",
  "ibex",
  "lumi",
] as const;
export type CreatureSpecies = (typeof CREATURE_SPECIES)[number];

export interface SpeciesTraits {
  readonly body: Body;
  /** Walking speed, blocks per second. */
  readonly speed: number;
  /** Strides per block travelled: how fast the legs go for that speed. */
  readonly cadence: number;
  /** At home on water: swims out by choice, and may appear there. */
  readonly swims: boolean;
  /** When it's up and about; day animals rest at night, night ones only
   * appear after dark and slip away at dawn. */
  readonly active: "day" | "night";
  readonly group: readonly [number, number];
}

export const SPECIES: Readonly<Record<CreatureSpecies, SpeciesTraits>> = {
  rabbit: {
    body: { width: 0.45, height: 0.6 },
    speed: 1.7,
    cadence: 5.5,
    swims: false,
    active: "day",
    group: [2, 3],
  },
  deer: {
    body: { width: 0.75, height: 1.5 },
    speed: 1.5,
    cadence: 4.2,
    swims: false,
    active: "day",
    group: [1, 3],
  },
  fox: {
    body: { width: 0.55, height: 0.8 },
    speed: 1.9,
    cadence: 5.4,
    swims: false,
    active: "day",
    group: [1, 2],
  },
  duck: {
    body: { width: 0.4, height: 0.6 },
    speed: 0.9,
    cadence: 9,
    swims: true,
    active: "day",
    group: [2, 4],
  },
  tortoise: {
    body: { width: 0.75, height: 0.6 },
    speed: 0.4,
    cadence: 9,
    swims: false,
    active: "day",
    group: [1, 2],
  },
  penguin: {
    body: { width: 0.5, height: 1 },
    speed: 0.9,
    cadence: 8,
    swims: true,
    active: "day",
    group: [3, 5],
  },
  ibex: {
    body: { width: 0.7, height: 1.2 },
    speed: 1.5,
    cadence: 4.6,
    swims: false,
    active: "day",
    group: [1, 3],
  },
  lumi: {
    body: { width: 0.5, height: 0.7 },
    speed: 1.1,
    cadence: 6,
    swims: false,
    active: "night",
    group: [1, 3],
  },
};

/** Who lives where. Night animals are only drawn from here after dark. */
const RESIDENTS: Readonly<Record<Biome, readonly CreatureSpecies[]>> = {
  [Biome.OCEAN]: ["duck"],
  [Biome.BEACH]: ["duck", "tortoise"],
  [Biome.PLAINS]: ["rabbit", "rabbit", "deer", "duck", "lumi"],
  [Biome.FOREST]: ["deer", "deer", "rabbit", "fox", "lumi"],
  [Biome.AUTUMN]: ["fox", "fox", "deer", "rabbit", "lumi"],
  [Biome.PINE]: ["deer", "fox", "rabbit", "lumi"],
  [Biome.DESERT]: ["tortoise"],
  [Biome.TUNDRA]: ["penguin", "penguin", "rabbit"],
  [Biome.MOUNTAIN]: ["ibex"],
  [Biome.SNOW_PEAK]: ["ibex", "penguin"],
};

export function residentsOf(biome: Biome, night: number): readonly CreatureSpecies[] {
  const dark = night > 0.6;
  return RESIDENTS[biome].filter((species) => dark || SPECIES[species].active === "day");
}

/** Ground an animal may appear on: the land itself, never something a
 * player built — nobody wants a deer in the kitchen. */
const NATURAL_GROUND = new Set<BlockId>([
  BlockId.GRASS,
  BlockId.DIRT,
  BlockId.STONE,
  BlockId.SAND,
  BlockId.SNOW,
  BlockId.FROSTED_GRASS,
  BlockId.GRAVEL,
  BlockId.CLAY,
  BlockId.ICE,
  BlockId.SANDSTONE,
]);

/** Everything the simulation needs to know about the world. */
export interface CreatureHabitat {
  getBlock(x: number, y: number, z: number): BlockId;
  /** False where the world isn't generated yet: animals wait at its edge. */
  isLoaded(x: number, z: number): boolean;
  /** Natural ground height and what kind of land it is. */
  land(x: number, z: number): { height: number; biome: Biome; snowy: boolean };
}

export interface CreatureContext {
  readonly player: Vec3;
  /** Which way the player looks, flat: animals don't pop up in plain view. */
  readonly yaw: number;
  /** 0 by day, 1 at night. */
  readonly night: number;
  /** How far away animals are still worth simulating, in blocks. */
  readonly range: number;
}

export type Mood = "idle" | "walk" | "graze" | "rest" | "follow";

export interface Creature {
  readonly id: number;
  readonly species: CreatureSpecies;
  /** Individual size, about 0.85..1.1. */
  readonly size: number;
  /** Individual colouring, 0..1; snow-country animals wear white. */
  readonly tint: number;
  readonly snowy: boolean;
  x: number;
  y: number;
  z: number;
  vy: number;
  yaw: number;
  mood: Mood;
  /** Seconds left in the current mood. */
  timer: number;
  heading: number;
  onGround: boolean;
  inWater: boolean;
  /** Animation state, eased: leg phase, how much of a stride, head, crouch. */
  phase: number;
  stride: number;
  headPitch: number;
  headYaw: number;
  crouch: number;
  /** Fades in on arrival, out on leaving: 0..1. */
  presence: number;
  leaving: boolean;
  /** Seconds of joy left after being petted. */
  happy: number;
  following: number;
  /** Light where it stands, 0..1. */
  sky: number;
  glow: number;
  lightTimer: number;
  callTimer: number;
  /** Seconds of ignoring buoyancy while it climbs out onto a bank. */
  climbing: number;
}

const STEP = 1 / 60;
const MAX_STEPS = 6;
const NEAR_SPAWN = 16;
const HOP_SPEED = 8;
/** How many more animals than usual there may be at night. */
export const NIGHT_GUESTS = 5;
const FOLLOW_SECONDS = 40;
const HAPPY_SECONDS = 1.6;
const NOTICE_DISTANCE = 6;

const wrap = (angle: number): number => Math.atan2(Math.sin(angle), Math.cos(angle));
const ease = (rate: number, dt: number): number => 1 - Math.exp(-rate * dt);
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export class Creatures {
  readonly list: Creature[] = [];
  /** An animal says something; how loud is up to the listener. */
  onCall: ((creature: Creature) => void) | undefined;

  private readonly habitat: CreatureHabitat;
  private readonly rng: () => number;
  private readonly capacity: number;
  private readonly solid: SolidQuery;
  private nextId = 1;
  private spawnTimer = 0;
  private accumulator = 0;

  constructor(habitat: CreatureHabitat, rng: () => number, capacity = 16) {
    this.habitat = habitat;
    this.rng = rng;
    this.capacity = capacity;
    // The edge of the generated world is a wall, not a cliff.
    this.solid = (x, y, z) => !habitat.isLoaded(x, z) || SOLID[habitat.getBlock(x, y, z)] === 1;
  }

  update(dt: number, context: CreatureContext): void {
    this.tendPopulation(dt, context);
    this.accumulator = Math.min(this.accumulator + dt, STEP * MAX_STEPS);
    while (this.accumulator >= STEP) {
      this.accumulator -= STEP;
      for (const creature of this.list) this.step(creature, STEP, context);
    }
    for (let i = this.list.length - 1; i >= 0; i--) {
      const c = this.list[i];
      if (c && c.leaving && c.presence <= 0) this.list.splice(i, 1);
    }
  }

  /** Places one animal; used by the population keeper, tests and staging. */
  add(species: CreatureSpecies, x: number, y: number, z: number, snowy = false): Creature {
    const r = this.rng;
    const yaw = r() * Math.PI * 2;
    const creature: Creature = {
      id: this.nextId++,
      species,
      size: 0.86 + r() * 0.24,
      tint: r(),
      snowy,
      x,
      y,
      z,
      vy: 0,
      yaw,
      mood: "idle",
      timer: r() * 2,
      heading: yaw,
      onGround: false,
      inWater: false,
      phase: r() * 6,
      stride: 0,
      headPitch: 0,
      headYaw: 0,
      crouch: 0,
      presence: 0,
      leaving: false,
      happy: 0,
      following: 0,
      sky: 1,
      glow: 0,
      lightTimer: 0,
      callTimer: 3 + r() * 20,
      climbing: 0,
    };
    this.list.push(creature);
    return creature;
  }

  /** The animal under the crosshair, if one is closer than `maxDistance`.
   * Boxes are a little generous: small, moving things are hard to aim at. */
  pick(origin: Vec3, direction: Vec3, maxDistance: number): Creature | null {
    let best: Creature | null = null;
    let nearest = maxDistance;
    for (const c of this.list) {
      if (c.leaving) continue;
      const { width, height } = SPECIES[c.species].body;
      const half = (width / 2) * c.size + 0.15;
      const distance = rayBox(
        origin,
        direction,
        { x: c.x - half, y: c.y - 0.05, z: c.z - half },
        { x: c.x + half, y: c.y + height * c.size + 0.15, z: c.z + half },
      );
      if (distance !== null && distance < nearest) {
        nearest = distance;
        best = c;
      }
    }
    return best;
  }

  /** Pets an animal: it's delighted, and tags along for a while. False if
   * it's still busy enjoying the last time. */
  pet(creature: Creature): boolean {
    if (creature.happy > 0 || creature.leaving) return false;
    creature.happy = HAPPY_SECONDS;
    creature.following = FOLLOW_SECONDS;
    creature.mood = "follow";
    creature.timer = FOLLOW_SECONDS;
    return true;
  }

  // ---- population ----

  private tendPopulation(dt: number, context: CreatureContext): void {
    const { player, night, range } = context;
    for (const c of this.list) {
      const distance = Math.hypot(c.x - player.x, c.z - player.z);
      const lateNightAnimal = SPECIES[c.species].active === "night" && night < 0.3;
      const gone = !this.habitat.isLoaded(Math.floor(c.x), Math.floor(c.z));
      if (gone) c.presence = 0;
      if (gone || distance > range * 1.35 || lateNightAnimal) c.leaving = true;
    }
    this.spawnTimer -= dt;
    if (this.spawnTimer > 0) return;
    // Quick to fill an empty land (a new world, a long flight), then slow.
    this.spawnTimer = this.list.length < this.capacity / 2 ? 0.15 : 1.2;
    // After dark there's room for a few night visitors beside the sleepers.
    const nightfall = night > 0.6 && this.capacity > 0;
    if (nightfall && this.list.length < this.capacity + NIGHT_GUESTS && this.rng() < 0.5) {
      this.trySpawn(context, "night", this.capacity + NIGHT_GUESTS);
    } else if (this.list.length < this.capacity) {
      this.trySpawn(context, "day", this.capacity);
    }
  }

  private trySpawn(
    { player, yaw, night, range }: CreatureContext,
    active: "day" | "night",
    limit: number,
  ): void {
    const r = this.rng;
    const angle = r() * Math.PI * 2;
    const distance = NEAR_SPAWN + r() * Math.max(4, range - NEAR_SPAWN);
    const dx = Math.cos(angle);
    const dz = Math.sin(angle);
    // Up close and in front of the player, something would visibly appear.
    const ahead = -Math.sin(yaw) * dx - Math.cos(yaw) * dz;
    if (ahead > 0.3 && distance < range * 0.6) return;

    const cx = Math.floor(player.x + dx * distance);
    const cz = Math.floor(player.z + dz * distance);
    if (!this.habitat.isLoaded(cx, cz)) return;
    const land = this.habitat.land(cx, cz);
    const candidates = residentsOf(land.biome, night).filter((s) => SPECIES[s].active === active);
    const species = candidates[Math.floor(r() * candidates.length)];
    if (species === undefined) return;
    // No crowding: a few kinds spread around beat one big herd.
    if (this.list.filter((c) => c.species === species).length >= this.capacity * 0.4) return;

    const [min, max] = SPECIES[species].group;
    const count = Math.min(min + Math.floor(r() * (max - min + 1)), limit - this.list.length);
    for (let i = 0; i < count; i++) {
      const x = cx + Math.round((r() - 0.5) * (i === 0 ? 0 : 6));
      const z = cz + Math.round((r() - 0.5) * (i === 0 ? 0 : 6));
      const y = this.floorAt(species, x, z);
      if (y !== null) this.add(species, x + 0.5, y, z + 0.5, land.snowy);
    }
  }

  /** The height an animal can stand (or float) at in this column, or null. */
  floorAt(species: CreatureSpecies, x: number, z: number): number | null {
    if (!this.habitat.isLoaded(x, z)) return null;
    const { height } = this.habitat.land(x, z);
    const { body, swims } = SPECIES[species];
    for (let y = Math.min(CHUNK_HEIGHT - 3, height + 14); y >= height - 1 && y > 0; y--) {
      const ground = this.habitat.getBlock(x, y, z);
      if (ground === BlockId.WATER) return swims ? y + 0.6 : null;
      if (SOLID[ground] !== 1) continue;
      if (!NATURAL_GROUND.has(ground)) return null;
      const feet = { x: x + 0.5, y: y + 1, z: z + 0.5 };
      return aabbIntersectsSolid(aabbFromFeetPosition(feet, body), this.solid) ? null : y + 1;
    }
    return null;
  }

  // ---- one animal, one step ----

  private step(c: Creature, dt: number, context: CreatureContext): void {
    const traits = SPECIES[c.species];
    const { player } = context;
    c.presence = clamp(c.presence + (c.leaving ? -dt : dt) * 1.6, 0, 1);
    c.happy = Math.max(0, c.happy - dt);
    c.following = Math.max(0, c.following - dt);
    c.climbing = Math.max(0, c.climbing - dt);

    const toX = player.x - c.x;
    const toZ = player.z - c.z;
    const distance = Math.hypot(toX, toZ);
    const near = distance < NOTICE_DISTANCE && Math.abs(player.y - c.y) < 4;

    c.timer -= dt;
    if (c.mood === "follow") {
      if (c.following <= 0 || distance > 24) this.settle(c, context.night);
    } else if (c.timer <= 0) {
      this.settle(c, context.night);
    }

    // ---- where to, and how fast ----
    let speed = 0;
    if (c.mood === "walk") {
      speed = traits.speed;
    } else if (c.mood === "follow" && c.happy <= 0) {
      c.heading = Math.atan2(-toX, -toZ);
      if (distance > 2.4) speed = traits.speed * clamp(distance / 3, 1, 1.9);
    }
    if (distance < 0.85 && Math.abs(player.y - c.y) < 1.5) {
      // Never underfoot: step aside.
      c.heading = Math.atan2(toX, toZ);
      speed = traits.speed;
    }
    c.yaw = wrap(c.yaw + clamp(wrap(c.heading - c.yaw), -4 * dt, 4 * dt));
    // Turn first, then go.
    if (Math.abs(wrap(c.heading - c.yaw)) > 1.2) speed *= 0.2;

    const forwardX = -Math.sin(c.yaw);
    const forwardZ = -Math.cos(c.yaw);
    if (speed > 0) speed = this.lookAhead(c, traits, forwardX, forwardZ, speed);
    // Even a tortoise needs some way on it to clear a step.
    if (speed > 0 && ((!c.onGround && !c.inWater) || c.climbing > 0)) speed = Math.max(speed, 1.8);

    // ---- move ----
    this.unstick(c, traits.body);
    const surface = this.waterSurface(c);
    c.inWater = surface !== null;
    if (surface !== null && c.climbing <= 0) {
      // Everything floats, the light ones higher.
      const target = surface - (traits.swims ? 0.2 : traits.body.height * 0.55);
      c.vy = clamp((target - c.y) * 6, -3, 3);
    } else {
      c.vy = Math.max(-30, c.vy - GRAVITY * dt);
    }
    if (c.happy > 0 && c.onGround && c.species !== "tortoise") c.vy = 4.2; // little jumps of joy
    const moved = moveAndCollide(
      c,
      { x: 0, y: c.vy, z: 0 },
      forwardX * speed * dt,
      c.vy * dt,
      forwardZ * speed * dt,
      this.solid,
      traits.body,
    );
    const travelled = Math.hypot(moved.position.x - c.x, moved.position.z - c.z);
    c.x = moved.position.x;
    c.y = moved.position.y;
    c.z = moved.position.z;
    c.vy = moved.velocity.y;
    c.onGround = moved.onGround;

    this.animate(c, dt, travelled, near, toX, toZ, player.y);

    c.lightTimer -= dt;
    if (c.lightTimer <= 0) {
      c.lightTimer = 0.9 + this.rng() * 0.5;
      this.senseLight(c);
    }
    c.callTimer -= dt;
    if (c.callTimer <= 0) {
      c.callTimer = 10 + this.rng() * 26;
      if (c.mood !== "rest" && c.presence === 1) this.onCall?.(c);
    }
  }

  /** Picks something new to do. */
  private settle(c: Creature, night: number): void {
    const r = this.rng;
    const roll = r();
    const sleepy = SPECIES[c.species].active === "day" && night > 0.6;
    if (roll < (sleepy ? 0.75 : 0.08)) {
      c.mood = "rest";
      c.timer = 8 + r() * 14;
    } else if (roll < (sleepy ? 0.85 : 0.5)) {
      c.mood = "walk";
      c.timer = 2 + r() * 4;
      c.heading = wrap(c.yaw + (r() - 0.5) * 3);
    } else if (roll < 0.8 && !c.inWater) {
      c.mood = "graze";
      c.timer = 2.5 + r() * 4;
    } else {
      c.mood = "idle";
      c.timer = 1 + r() * 3;
    }
  }

  /** Checks the ground just ahead: hops up a step, refuses a cliff, a wall
   * or (unless it swims) the water. Returns the speed that's safe. */
  private lookAhead(
    c: Creature,
    traits: SpeciesTraits,
    forwardX: number,
    forwardZ: number,
    speed: number,
  ): number {
    const reach = traits.body.width / 2 + 0.35;
    const x = Math.floor(c.x + forwardX * reach);
    const z = Math.floor(c.z + forwardZ * reach);
    if (x === Math.floor(c.x) && z === Math.floor(c.z)) return speed;
    const y = Math.floor(c.y + 0.05);
    const free = (from: number): boolean => {
      for (let h = 0; h < Math.ceil(traits.body.height); h++) {
        if (this.solid(x, from + h, z)) return false;
      }
      return true;
    };

    if (!free(y)) {
      const headroom = !this.solid(
        Math.floor(c.x),
        y + Math.ceil(traits.body.height),
        Math.floor(c.z),
      );
      if (free(y + 1) && headroom) {
        if (c.inWater) {
          c.climbing = 0.4;
          c.vy = 7;
        } else if (c.onGround) {
          c.vy = HOP_SPEED;
          c.onGround = false;
        }
        return speed;
      }
      this.turnBack(c);
      return 0;
    }
    if (!c.onGround) return speed; // mid-hop: carry on
    if (this.habitat.getBlock(x, y - 1, z) === BlockId.WATER) {
      if (traits.swims || c.mood === "follow") return speed;
      this.turnBack(c);
      return 0;
    }
    if (!this.solid(x, y - 1, z) && !this.solid(x, y - 2, z)) {
      this.turnBack(c);
      return 0;
    }
    return speed;
  }

  private turnBack(c: Creature): void {
    if (c.mood === "follow") return; // keeps watching the player from there
    c.heading = wrap(c.yaw + Math.PI + (this.rng() - 0.5) * 1.6);
  }

  /** A block was placed on top of an animal: it pops up out of it. */
  private unstick(c: Creature, body: Body): void {
    if (!aabbIntersectsSolid(aabbFromFeetPosition(c, body), this.solid)) return;
    for (let up = 1; up <= 4; up++) {
      const y = Math.floor(c.y) + up;
      if (!aabbIntersectsSolid(aabbFromFeetPosition({ x: c.x, y, z: c.z }, body), this.solid)) {
        c.y = y;
        c.vy = 0;
        return;
      }
    }
    c.leaving = true;
    c.presence = 0;
  }

  private waterSurface(c: Creature): number | null {
    const x = Math.floor(c.x);
    const z = Math.floor(c.z);
    let y = Math.floor(c.y);
    if (this.habitat.getBlock(x, y, z) !== BlockId.WATER) return null;
    while (y < CHUNK_HEIGHT && this.habitat.getBlock(x, y + 1, z) === BlockId.WATER) y++;
    return y + 0.88;
  }

  private animate(
    c: Creature,
    dt: number,
    travelled: number,
    near: boolean,
    toX: number,
    toZ: number,
    playerY: number,
  ): void {
    const traits = SPECIES[c.species];
    const pace = travelled / dt / traits.speed;
    c.phase = (c.phase + travelled * traits.cadence) % (Math.PI * 200);
    c.stride += (clamp(pace, 0, 1.3) - c.stride) * ease(9, dt);

    let pitch = 0;
    let turn = 0;
    if (c.mood === "graze" && c.happy <= 0) {
      pitch = -0.75;
    } else if (near || c.mood === "follow") {
      // Curious: it looks up at the player.
      turn = clamp(wrap(Math.atan2(-toX, -toZ) - c.yaw), -0.95, 0.95);
      const rise = playerY + 1.5 - (c.y + traits.body.height * 0.8);
      pitch = clamp(Math.atan2(rise, Math.hypot(toX, toZ)), -0.3, 0.5);
    }
    c.headPitch += (pitch - c.headPitch) * ease(5, dt);
    c.headYaw += (turn - c.headYaw) * ease(5, dt);
    const lying = c.mood === "rest" && !c.inWater;
    c.crouch += ((lying ? 1 : 0) - c.crouch) * ease(3.5, dt);
  }

  /** How much sky and lantern light reaches it. An estimate — a look
   * straight up, and the nearest glowing block — refreshed about once a
   * second, which is plenty for something this small. */
  private senseLight(c: Creature): void {
    const x = Math.floor(c.x);
    const y = Math.floor(c.y + 0.3);
    const z = Math.floor(c.z);
    let sky = 1;
    for (let up = y + 1; up < CHUNK_HEIGHT; up++) {
      const opacity = LIGHT_OPACITY[this.habitat.getBlock(x, up, z)] ?? 0;
      if (opacity >= 15) {
        sky = Math.min(sky, 0.35);
        break;
      }
      if (opacity > 0) sky = 0.8;
    }
    let glow = 0;
    for (let dy = -3; dy <= 4; dy++) {
      for (let dx = -6; dx <= 6; dx++) {
        for (let dz = -6; dz <= 6; dz++) {
          const emission = LIGHT_EMISSION[this.habitat.getBlock(x + dx, y + dy, z + dz)] ?? 0;
          if (emission === 0) continue;
          glow = Math.max(glow, emission - Math.abs(dx) - Math.abs(dy) - Math.abs(dz));
        }
      }
    }
    c.sky = sky;
    c.glow = glow / 15;
  }
}

/** Distance along a (unit) ray to an axis-aligned box, or null on a miss. */
export function rayBox(origin: Vec3, direction: Vec3, min: Vec3, max: Vec3): number | null {
  let enter = 0;
  let exit = Infinity;
  for (const axis of ["x", "y", "z"] as const) {
    const d = direction[axis];
    if (Math.abs(d) < 1e-9) {
      if (origin[axis] < min[axis] || origin[axis] > max[axis]) return null;
      continue;
    }
    const a = (min[axis] - origin[axis]) / d;
    const b = (max[axis] - origin[axis]) / d;
    enter = Math.max(enter, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
  }
  return enter <= exit ? enter : null;
}
