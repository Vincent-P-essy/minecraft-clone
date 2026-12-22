import { describe, expect, it } from "vitest";
import { BlockId } from "../world/blocks";
import { mulberry32 } from "../world/rng";
import { Biome } from "../world/terrain";
import {
  type Creature,
  CREATURE_SPECIES,
  type CreatureContext,
  type CreatureHabitat,
  Creatures,
  NIGHT_GUESTS,
  rayBox,
  residentsOf,
  SPECIES,
} from "./creatures";

const GROUND = 60;

/** Flat grass at y = 60, with whatever a test puts on it. */
function meadow(
  overrides: (x: number, y: number, z: number) => BlockId | undefined = () => undefined,
  biome: Biome = Biome.PLAINS,
  loaded: (x: number, z: number) => boolean = () => true,
): CreatureHabitat {
  return {
    getBlock: (x, y, z) => overrides(x, y, z) ?? (y <= GROUND ? BlockId.GRASS : BlockId.AIR),
    isLoaded: loaded,
    land: () => ({ height: GROUND, biome, snowy: false }),
  };
}

const far: CreatureContext = {
  player: { x: 0, y: GROUND + 1, z: 0 },
  yaw: 0,
  night: 0,
  range: 40,
};

function run(
  creatures: Creatures,
  seconds: number,
  context: CreatureContext,
  each?: () => void,
): void {
  for (let t = 0; t < seconds * 60; t++) {
    creatures.update(1 / 60, context);
    each?.();
  }
}

/** A population keeper that never adds anyone: only staged animals. */
const staged = (habitat: CreatureHabitat, seed = 1): Creatures =>
  new Creatures(habitat, mulberry32(seed), 0);

function walkEast(c: Creature): void {
  c.mood = "walk";
  c.timer = 1000;
  c.heading = -Math.PI / 2;
  c.yaw = -Math.PI / 2;
}

describe("residentsOf", () => {
  it("gives every biome someone to meet by day", () => {
    for (const biome of Object.values(Biome)) {
      expect(residentsOf(biome, 0).length).toBeGreaterThan(0);
    }
  });

  it("gives every species a home, and keeps the night ones for the night", () => {
    const everywhere = new Set(Object.values(Biome).flatMap((b) => [...residentsOf(b, 1)]));
    expect([...everywhere].sort()).toEqual([...CREATURE_SPECIES].sort());
    for (const biome of Object.values(Biome)) {
      for (const species of residentsOf(biome, 0)) expect(SPECIES[species].active).toBe("day");
    }
  });
});

describe("the population", () => {
  it("fills up around the player and never exceeds its capacity", () => {
    const creatures = new Creatures(meadow(), mulberry32(3), 12);
    let most = 0;
    run(creatures, 30, far, () => {
      most = Math.max(most, creatures.list.length);
    });
    expect(creatures.list.length).toBeGreaterThanOrEqual(6);
    expect(most).toBeLessThanOrEqual(12);
  });

  it("welcomes night visitors after dark, beside the sleepers", () => {
    const creatures = new Creatures(meadow(), mulberry32(3), 12);
    run(creatures, 30, far);
    run(creatures, 40, { ...far, night: 1 });
    expect(creatures.list.some((c) => c.species === "lumi")).toBe(true);
    expect(creatures.list.length).toBeLessThanOrEqual(12 + NIGHT_GUESTS);
  });

  it("doesn't appear next to the player", () => {
    const creatures = new Creatures(meadow(), mulberry32(4), 12);
    const seen = new Set<number>();
    run(creatures, 20, far, () => {
      for (const c of creatures.list) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        expect(Math.hypot(c.x, c.z)).toBeGreaterThan(9);
      }
    });
    expect(seen.size).toBeGreaterThan(0);
  });

  it("leaves when the player has moved on", () => {
    const creatures = staged(meadow());
    creatures.add("deer", 5, GROUND + 1, 5);
    run(creatures, 1, far);
    expect(creatures.list).toHaveLength(1);
    run(creatures, 2, { ...far, player: { x: 500, y: GROUND + 1, z: 0 } });
    expect(creatures.list).toHaveLength(0);
  });

  it("sends the night animals home at dawn", () => {
    const creatures = staged(meadow());
    creatures.add("lumi", 8, GROUND + 1, 8);
    run(creatures, 2, { ...far, night: 1 });
    expect(creatures.list).toHaveLength(1);
    run(creatures, 2, far);
    expect(creatures.list).toHaveLength(0);
  });

  it("only appears on natural ground, never on something built", () => {
    const floor = (_x: number, y: number): BlockId | undefined =>
      y === GROUND ? BlockId.PLANKS : undefined;
    expect(staged(meadow()).floorAt("rabbit", 3, 3)).toBe(GROUND + 1);
    expect(staged(meadow(floor)).floorAt("rabbit", 3, 3)).toBeNull();
  });

  it("puts ducks on water and keeps rabbits off it", () => {
    const pond = (_x: number, y: number): BlockId | undefined =>
      y > GROUND - 3 && y <= GROUND ? BlockId.WATER : undefined;
    expect(staged(meadow(pond)).floorAt("duck", 0, 0)).not.toBeNull();
    expect(staged(meadow(pond)).floorAt("rabbit", 0, 0)).toBeNull();
  });
});

describe("getting around", () => {
  it("every species stands on the ground and stays there", () => {
    for (const species of CREATURE_SPECIES) {
      const creatures = staged(meadow());
      const c = creatures.add(species, 10.5, GROUND + 1, 10.5);
      run(creatures, 20, { ...far, night: 1 });
      expect(c.y).toBeCloseTo(GROUND + 1, 1);
    }
  });

  it("every species climbs a one-block step", () => {
    const step = (x: number, y: number): BlockId | undefined =>
      x >= 14 && y === GROUND + 1 ? BlockId.GRASS : undefined;
    for (const species of CREATURE_SPECIES) {
      const creatures = staged(meadow(step));
      const c = creatures.add(species, 11.5, GROUND + 1, 10.5);
      walkEast(c);
      run(creatures, 12, { ...far, night: 1 });
      expect(c.x, species).toBeGreaterThan(14.5);
      expect(c.y, species).toBeGreaterThan(GROUND + 1.9);
    }
  });

  it("turns back at a wall, a cliff and (unless it swims) the water", () => {
    const wall = (x: number, y: number): BlockId | undefined =>
      x >= 14 && y > GROUND && y < GROUND + 4 ? BlockId.STONE : undefined;
    const cliff = (x: number, y: number): BlockId | undefined =>
      x >= 14 && y > GROUND - 10 ? BlockId.AIR : undefined;
    const lake = (x: number, y: number): BlockId | undefined =>
      x >= 14 && y > GROUND - 5 && y <= GROUND ? BlockId.WATER : undefined;
    for (const obstacle of [wall, cliff, lake]) {
      const creatures = staged(meadow(obstacle));
      const c = creatures.add("deer", 11.5, GROUND + 1, 10.5);
      walkEast(c);
      let furthest = 0;
      run(creatures, 15, far, () => {
        furthest = Math.max(furthest, c.x);
      });
      expect(furthest).toBeLessThan(14);
      expect(c.y).toBeCloseTo(GROUND + 1, 1);
    }
    const creatures = staged(meadow(lake));
    const duck = creatures.add("duck", 12.5, GROUND + 1, 10.5);
    walkEast(duck);
    run(creatures, 6, far);
    expect(duck.x).toBeGreaterThan(14.5);
    expect(duck.inWater).toBe(true);
    expect(duck.y).toBeGreaterThan(GROUND);
  });

  it("climbs back out of the water", () => {
    const lake = (x: number, y: number): BlockId | undefined =>
      x < 14 && y > GROUND - 5 && y <= GROUND ? BlockId.WATER : undefined;
    for (const species of ["duck", "deer", "tortoise"] as const) {
      const creatures = staged(meadow(lake));
      const c = creatures.add(species, 12.5, GROUND, 10.5);
      walkEast(c);
      run(creatures, 12, far);
      expect(c.x, species).toBeGreaterThan(14);
      expect(c.inWater, species).toBe(false);
    }
  });

  it("stops at the edge of the generated world", () => {
    const creatures = staged(meadow(undefined, Biome.PLAINS, (x) => x < 14));
    const c = creatures.add("fox", 11.5, GROUND + 1, 10.5);
    walkEast(c);
    run(creatures, 10, far);
    expect(c.x).toBeLessThan(14);
    expect(creatures.list).toHaveLength(1);
  });

  it("pops out of a block placed on top of it", () => {
    let placed = false;
    const creatures = staged(
      meadow((x, y, z) =>
        placed && x === 10 && y === GROUND + 1 && z === 10 ? BlockId.STONE : undefined,
      ),
    );
    const c = creatures.add("tortoise", 10.5, GROUND + 1, 10.5);
    c.timer = 100;
    run(creatures, 1, far);
    placed = true;
    run(creatures, 0.5, far);
    expect(c.y).toBeCloseTo(GROUND + 2, 1);
  });
});

describe("petting", () => {
  it("makes an animal happy, once at a time, and it follows for a while", () => {
    const creatures = staged(meadow());
    const c = creatures.add("rabbit", 3.5, GROUND + 1, 0.5);
    run(creatures, 1, far);
    expect(creatures.pet(c)).toBe(true);
    expect(creatures.pet(c)).toBe(false);
    expect(c.happy).toBeGreaterThan(0);
    const away: CreatureContext = { ...far, player: { x: 15, y: GROUND + 1, z: 0 } };
    run(creatures, 12, away);
    expect(Math.hypot(c.x - 15, c.z)).toBeLessThan(4);
    expect(creatures.pet(c)).toBe(true);
    run(creatures, 45, away);
    expect(c.mood).not.toBe("follow");
  });

  it("steps out from under the player's feet", () => {
    const creatures = staged(meadow());
    const c = creatures.add("fox", 0.2, GROUND + 1, 0.1);
    c.timer = 100;
    run(creatures, 3, far);
    expect(Math.hypot(c.x, c.z)).toBeGreaterThan(0.8);
  });
});

describe("picking", () => {
  it("finds the nearest animal along the ray, within reach", () => {
    const creatures = staged(meadow());
    const near = creatures.add("deer", 0, 0, -2);
    creatures.add("deer", 0, 0, -4);
    const eye = { x: 0, y: 1, z: 0 };
    expect(creatures.pick(eye, { x: 0, y: 0, z: -1 }, 5)).toBe(near);
    expect(creatures.pick(eye, { x: 0, y: 0, z: -1 }, 1)).toBeNull();
    expect(creatures.pick(eye, { x: 0, y: 0, z: 1 }, 5)).toBeNull();
  });

  it("measures the distance to a box, and misses beside it", () => {
    const min = { x: -1, y: -1, z: -3 };
    const max = { x: 1, y: 1, z: -2 };
    const o = { x: 0, y: 0, z: 0 };
    expect(rayBox(o, { x: 0, y: 0, z: -1 }, min, max)).toBeCloseTo(2);
    expect(rayBox(o, { x: 1, y: 0, z: 0 }, min, max)).toBeNull();
    expect(rayBox({ x: 0, y: 0, z: -2.5 }, { x: 0, y: 0, z: -1 }, min, max)).toBe(0);
  });
});
