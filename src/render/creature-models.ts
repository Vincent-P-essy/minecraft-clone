import type { CreatureSpecies } from "../game/creatures";

/** The animals, as lists of boxes. One unit is a sixteenth of a block —
 * the same pixel the block textures are drawn with — and every model
 * faces -Z, standing on y = 0. Each box hangs from one joint; the vertex
 * shader (creature-renderer.ts) turns the joints. */

export const Joint = {
  BODY: 0,
  HEAD: 1,
  LEG: 2,
  TAIL: 3,
  EAR: 4,
  WING: 5,
} as const;
export type Joint = (typeof Joint)[keyof typeof Joint];

export type Point = readonly [number, number, number];

export interface ModelBox {
  readonly joint: Joint;
  readonly min: Point;
  readonly size: Point;
  /** sRGB, 0xrrggbb. */
  readonly color: number;
  /** What the joint turns around. */
  readonly pivot: Point;
  /** Where in the stride this leg is (radians), or which side a wing or
   * an ear is on (-1 or 1). */
  readonly offset: number;
  /** 0 = lit like everything else, 1 = shines by itself. */
  readonly glow: number;
  /** Turns white in snow country. */
  readonly coat: boolean;
}

export interface CreatureModel {
  readonly boxes: readonly ModelBox[];
  /** Leg length in pixels: how far the body sinks when it lies down. */
  readonly legs: number;
  /** Side-to-side roll of the walk (birds), and bounce (hoppers). */
  readonly waddle: number;
  readonly bounce: number;
}

const EYE = 0x1b1720;
const SHINE = 0xffffff;

/** Collects boxes; `mirror` adds the same box on the other side. */
class Sculptor {
  readonly boxes: ModelBox[] = [];
  private headPivot: Point = [0, 0, 0];

  /** Sets the neck the head's boxes turn around. */
  neck(pivot: Point): void {
    this.headPivot = pivot;
  }

  box(
    joint: Joint,
    min: Point,
    size: Point,
    color: number,
    extra: { pivot?: Point; offset?: number; glow?: number; coat?: boolean } = {},
  ): void {
    this.boxes.push({
      joint,
      min,
      size,
      color,
      pivot: extra.pivot ?? (joint === Joint.HEAD ? this.headPivot : [0, 0, 0]),
      offset: extra.offset ?? 0,
      glow: extra.glow ?? 0,
      coat: extra.coat ?? false,
    });
  }

  body(min: Point, size: Point, color: number, coat = false): void {
    this.box(Joint.BODY, min, size, color, { coat });
  }

  head(min: Point, size: Point, color: number, coat = false): void {
    this.box(Joint.HEAD, min, size, color, { coat });
  }

  /** The same head box left and right. */
  headPair(min: Point, size: Point, color: number, coat = false): void {
    this.head(min, size, color, coat);
    this.head([-min[0] - size[0], min[1], min[2]], size, color, coat);
  }

  /** Big, dark, with a catch-light: most of what makes a face kind. */
  eyes(x: number, y: number, z: number, height = 2): void {
    this.headPair([x, y, z], [1, height, 1.6], EYE);
    this.headPair([x + 0.1, y + height - 0.9, z - 0.1], [0.55, 0.7, 1], SHINE);
  }

  /** Four legs of a walker: diagonal pairs move together. Hoppers move
   * both front legs, then both back ones. */
  legs(
    x: number,
    front: number,
    back: number,
    height: number,
    width: number,
    color: number,
    foot: number,
    options: { hop?: boolean; coat?: boolean } = {},
  ): void {
    for (const [side, z, phase] of [
      [1, front, 0],
      [-1, front, options.hop ? 0.5 : Math.PI],
      [1, back, Math.PI],
      [-1, back, options.hop ? Math.PI + 0.5 : 0],
    ] as const) {
      const left = side * x - width / 2;
      const extra = { pivot: [side * x, height, z] as Point, offset: phase };
      const near = z - width / 2;
      this.box(Joint.LEG, [left, 1, near], [width, height - 0.5, width], color, {
        ...extra,
        coat: options.coat ?? false,
      });
      this.box(Joint.LEG, [left - 0.1, 0, near - 0.3], [width + 0.2, 1, width + 0.4], foot, extra);
    }
  }

  /** A bird's two legs with webbed feet. */
  birdLegs(x: number, height: number, color: number): void {
    for (const side of [1, -1]) {
      const extra = { pivot: [side * x, height, 0] as Point, offset: side > 0 ? 0 : Math.PI };
      this.box(Joint.LEG, [side * x - 0.5, 0.6, -0.5], [1, height, 1], color, extra);
      this.box(Joint.LEG, [side * x - 1.2, 0, -2.4], [2.4, 0.7, 3.2], color, extra);
    }
  }

  wings(x: number, top: number, min: number, depth: number, length: number, color: number): void {
    for (const side of [1, -1]) {
      this.box(Joint.WING, [side > 0 ? x : -x - 1, top - length, min], [1, length, depth], color, {
        pivot: [side * x, top, 0],
        offset: side,
      });
    }
  }

  ears(
    x: number,
    y: number,
    z: number,
    size: Point,
    color: number,
    inner: number,
    coat = false,
  ): void {
    for (const side of [1, -1]) {
      const left = side * x - size[0] / 2;
      const extra = { pivot: this.headPivot, offset: side };
      this.box(Joint.EAR, [left, y, z], size, color, { ...extra, coat });
      this.box(
        Joint.EAR,
        [left + size[0] * 0.22, y + 0.4, z - 0.12],
        [size[0] * 0.56, size[1] - 1.1, 0.3],
        inner,
        extra,
      );
    }
  }
}

function sculpt(
  legs: number,
  waddle: number,
  bounce: number,
  build: (s: Sculptor) => void,
): CreatureModel {
  const s = new Sculptor();
  build(s);
  return { boxes: s.boxes, legs, waddle, bounce };
}

export const CREATURE_MODELS: Readonly<Record<CreatureSpecies, CreatureModel>> = {
  rabbit: sculpt(2, 0, 2.6, (s) => {
    const fur = 0xb08d68;
    const cream = 0xefe3cf;
    s.body([-2.5, 1.6, -2.5], [5, 4.6, 7.5], fur, true);
    s.body([-2, 1.2, -2.8], [4, 2.6, 5], cream);
    s.legs(1.7, -1.6, 3, 2.4, 1.7, fur, cream, { hop: true, coat: true });
    s.box(Joint.TAIL, [-1.3, 3.6, 4.8], [2.6, 2.6, 2.2], cream, { pivot: [0, 4.5, 5] });
    s.neck([0, 5.5, -2]);
    s.head([-2.5, 4.6, -6.2], [5, 4.6, 4.6], fur, true);
    s.head([-1.5, 4.8, -6.8], [3, 2, 1], cream);
    s.head([-0.5, 6.3, -7.1], [1, 0.7, 0.6], 0xd98a8a);
    s.eyes(1.7, 6.3, -6.4);
    s.ears(1.2, 9, -3.6, [1.6, 5.2, 0.9], fur, 0xe3a9a0, true);
  }),

  deer: sculpt(9, 0, 0.8, (s) => {
    const coat = 0xb9753f;
    const cream = 0xf1dfc3;
    s.body([-3.5, 9, -6], [7, 6.5, 12.5], coat);
    s.body([-3, 8.6, -5.6], [6, 2, 11.5], cream);
    for (const [x, z] of [
      [1, -3.4],
      [-2, -1.5],
      [1.4, 0.6],
      [-1, 2.6],
      [1, 4.4],
    ] as const) {
      s.body([x, 15.05, z], [1, 0.6, 1], cream);
      s.body([3.05, 12.4 - Math.abs(x) * 0.6, z], [0.6, 1, 1], cream);
      s.body([-3.65, 12.8 - Math.abs(x) * 0.6, z], [0.6, 1, 1], cream);
    }
    s.legs(2.3, -4.4, 4.9, 9.4, 1.9, coat, 0x4b3426);
    s.box(Joint.TAIL, [-1, 11.6, 6], [2, 3.4, 1.4], cream, { pivot: [0, 14.6, 6.4] });
    s.neck([0, 14, -5]);
    s.head([-1.7, 13, -7.4], [3.4, 6.5, 3.4], coat);
    s.head([-1.2, 13, -7.7], [2.4, 4.8, 0.8], cream);
    s.head([-2.6, 18, -10], [5.2, 4.8, 5.4], coat);
    s.head([-1.6, 18.1, -12.4], [3.2, 2.6, 2.8], cream);
    s.head([-0.8, 19.7, -12.8], [1.6, 1.1, 0.8], 0x35262a);
    s.eyes(1.8, 20, -10.2);
    s.ears(3.6, 21, -6.6, [3, 2.6, 1], coat, 0xe8bfa6);
    s.headPair([1, 22.6, -7.2], [0.9, 3.6, 0.9], 0x8a6a4b);
    s.headPair([1.8, 24.6, -7.2], [2, 0.9, 0.9], 0x8a6a4b);
    s.headPair([3, 25.2, -7.2], [0.9, 2, 0.9], 0x8a6a4b);
  }),

  fox: sculpt(4, 0, 1, (s) => {
    const coat = 0xe07b32;
    const cream = 0xfaf0e0;
    const sock = 0x4a2f2a;
    s.body([-2.7, 4, -4.5], [5.4, 5, 9.6], coat, true);
    s.body([-2.2, 3.6, -4.8], [4.4, 3, 6], cream);
    s.legs(1.7, -3.3, 3.9, 4.4, 1.7, sock, sock);
    const tail = { pivot: [0, 7.5, 5] as Point };
    s.box(Joint.TAIL, [-1.5, 5.8, 4.8], [3, 3, 3], coat, { ...tail, coat: true });
    s.box(Joint.TAIL, [-2.1, 5.4, 7.4], [4.2, 4.2, 4.6], coat, { ...tail, coat: true });
    s.box(Joint.TAIL, [-1.6, 5.8, 11.8], [3.2, 3.2, 2.4], cream, tail);
    s.neck([0, 8, -4.2]);
    s.head([-3.3, 6.6, -8.8], [6.6, 5.4, 5], coat, true);
    s.headPair([1.4, 6.5, -9.1], [2, 2.2, 2], cream);
    s.head([-1.3, 6.6, -11.4], [2.6, 2.2, 2.8], cream);
    s.head([-0.7, 8, -11.8], [1.4, 1, 0.8], EYE);
    s.eyes(1.9, 8.8, -9.1);
    s.ears(2.2, 11.8, -6.8, [2.2, 3.2, 1.1], coat, 0x4a2f2a, true);
  }),

  duck: sculpt(2, 0.16, 0.5, (s) => {
    const feather = 0xf6efe0;
    const orange = 0xf0a035;
    s.body([-2.4, 1.8, -3], [4.8, 4, 6.8], feather);
    s.body([-1.8, 3.6, 3.2], [3.6, 2, 2], 0xe2d8c2);
    s.birdLegs(1.2, 2, orange);
    s.wings(2.3, 5.6, -1.8, 5, 3, 0x8fb7b0);
    s.neck([0, 5.5, -2]);
    s.head([-1.4, 5, -3.6], [2.8, 2.4, 2.8], feather);
    s.head([-2, 6.6, -4.6], [4, 3.8, 4], 0x3f8c7a);
    s.head([-1.5, 6.4, -4.3], [3, 0.6, 3.4], 0xffffff);
    s.head([-1.4, 7, -6.8], [2.8, 1.1, 2.6], orange);
    s.eyes(1.2, 8, -4.8, 1.5);
  }),

  tortoise: sculpt(1.8, 0, 0, (s) => {
    const shell = 0x7a6a3c;
    const plate = 0x9d8a4d;
    const skin = 0x9dab6b;
    s.body([-5, 1.8, -5], [10, 2, 10.6], 0xcdb87a);
    s.body([-4.5, 3.6, -4.5], [9, 2.4, 9.6], shell);
    s.body([-3.3, 5.8, -3.3], [6.6, 1.8, 7.2], shell);
    s.body([-1.4, 7.1, -1.6], [2.8, 0.9, 3.6], plate);
    for (const x of [-3.7, 1.5]) {
      for (const z of [-3.4, 1.2]) s.body([x, 5.5, z], [2.2, 0.8, 3], plate);
    }
    s.legs(3.8, -3.6, 3.9, 2.4, 2.4, skin, 0x84925a);
    s.box(Joint.TAIL, [-0.6, 2, 5.2], [1.2, 1.2, 1.8], skin, { pivot: [0, 2.6, 5.2] });
    s.neck([0, 3.4, -5]);
    s.head([-1.2, 2.8, -6.4], [2.4, 2, 2.4], skin);
    s.head([-2, 3, -9.4], [4, 3.6, 3.8], skin);
    s.eyes(1.2, 4.4, -9.6, 1.5);
  }),

  penguin: sculpt(1, 0.2, 0.4, (s) => {
    const slate = 0x36465f;
    const belly = 0xf7f4ec;
    const amber = 0xf2a63a;
    s.body([-3.2, 0.9, -2.4], [6.4, 8.4, 5.4], slate);
    s.body([-2.5, 1.1, -2.9], [5, 7.4, 1], belly);
    s.birdLegs(1.6, 1, amber);
    s.box(Joint.TAIL, [-1.2, 0.8, 2.8], [2.4, 1.4, 1.6], slate, { pivot: [0, 1.6, 2.8] });
    s.wings(3.1, 8.6, -1.4, 3.2, 5.6, slate);
    s.neck([0, 9, 0]);
    s.head([-3, 9, -2.8], [6, 5, 5.4], slate);
    s.head([-2.3, 9.2, -3.1], [4.6, 3.6, 0.8], belly);
    s.headPair([2.4, 9.6, -2.2], [0.8, 2, 2], amber);
    s.head([-0.9, 10.2, -4.9], [1.8, 1.1, 2.2], amber);
    s.eyes(1.2, 10.9, -3.4, 1.6);
  }),

  ibex: sculpt(6, 0, 0.8, (s) => {
    const wool = 0xd9cfbf;
    const dark = 0x8d7d6c;
    const horn = 0x5d5147;
    s.body([-3.7, 6, -5.5], [7.4, 7, 11.6], wool);
    s.body([-1.2, 12.7, -5.2], [2.4, 0.8, 10.8], dark);
    s.legs(2.4, -4, 4.5, 6.4, 2.1, wool, 0x4a4038);
    s.box(Joint.TAIL, [-0.9, 10.6, 5.8], [1.8, 2.4, 1.6], dark, { pivot: [0, 12.6, 6] });
    s.neck([0, 11.5, -4.8]);
    s.head([-2, 10.4, -7], [4, 4.6, 3.4], wool);
    s.head([-2.6, 13, -10], [5.2, 5, 5.4], wool);
    s.head([-1.8, 13, -11.6], [3.6, 2.8, 2], 0xf0e8db);
    s.head([-0.8, 14.7, -12], [1.6, 0.9, 0.8], 0x6b5550);
    s.head([-0.9, 10.8, -10.4], [1.8, 2.6, 1.6], dark);
    s.eyes(1.8, 15, -10.2);
    s.ears(3.5, 15.4, -6.8, [2.4, 1.6, 1], wool, 0xd9a99a);
    // Horns that sweep up and back in three steps.
    s.headPair([0.7, 17.8, -8.4], [1.7, 3, 1.7], horn);
    s.headPair([0.8, 20, -7.4], [1.5, 2, 2.6], horn);
    s.headPair([0.9, 20.8, -5.4], [1.3, 1.5, 3], horn);
  }),

  /** The world's own: a round little lantern-bearer that comes out when
   * the fireflies do. */
  lumi: sculpt(1.4, 0.06, 2.4, (s) => {
    const fur = 0x8fd3d9;
    const pale = 0xe4fbf5;
    const light = 0xffe59a;
    // All head: the whole of it turns to look at you.
    s.neck([0, 2.4, 0]);
    s.head([-3.4, 1.2, -3], [6.8, 6.4, 6.4], fur);
    s.head([-2.7, 7.4, -2.4], [5.4, 0.9, 5.2], fur);
    s.head([-2.3, 1.6, -3.4], [4.6, 3.2, 1], pale);
    s.legs(1.7, -1.4, 1.8, 1.8, 1.8, 0x6bb3bf, 0x6bb3bf, { hop: true });
    s.box(Joint.TAIL, [-1, 2.8, 3.2], [2, 2, 3], fur, { pivot: [0, 3.8, 3.2] });
    s.box(Joint.TAIL, [-1.4, 2.6, 5.8], [2.8, 2.8, 2.4], light, { pivot: [0, 3.8, 3.2], glow: 1 });
    s.eyes(1.1, 4.8, -3.5, 2.2);
    s.head([-0.6, 4.3, -3.6], [1.2, 0.7, 0.8], 0x4d8f9b);
    s.headPair([2.1, 3.9, -3.2], [1.2, 0.9, 0.5], 0xf3a7b0);
    for (const side of [1, -1]) {
      const extra = { pivot: [side * 1.8, 7.6, 0] as Point, offset: side };
      s.box(Joint.EAR, [side * 1.8 - 0.4, 7.6, -0.4], [0.8, 3, 0.8], 0x6bb3bf, extra);
      s.box(Joint.EAR, [side * 1.8 - 1, 10.4, -1], [2, 2, 2], light, { ...extra, glow: 1 });
    }
  }),
};
