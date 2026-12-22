import { describe, expect, it } from "vitest";
import { CREATURE_SPECIES, SPECIES } from "../game/creatures";
import { CREATURE_MODELS, Joint } from "./creature-models";
import { buildCreatureGeometry } from "./creature-renderer";

describe("creature models", () => {
  it.each(CREATURE_SPECIES)("%s stands on the ground and fits its body", (species) => {
    const { boxes, legs } = CREATURE_MODELS[species];
    const { width, height } = SPECIES[species].body;
    expect(Math.min(...boxes.map((b) => b.min[1]))).toBeCloseTo(0, 1);
    for (const box of boxes) for (const s of box.size) expect(s).toBeGreaterThan(0);
    // The torso's width is what collides; ears, horns and tails may stick out.
    const torso = boxes.filter((b) => b.joint === Joint.BODY || b.joint === Joint.LEG);
    const reach = Math.max(...torso.map((b) => Math.max(-b.min[0], b.min[0] + b.size[0])));
    expect((reach * 2) / 16).toBeLessThan(width + 0.1);
    expect(legs / 16).toBeLessThan(height);
  });

  it.each(CREATURE_SPECIES)("%s has a face, and legs that share the stride", (species) => {
    const { boxes } = CREATURE_MODELS[species];
    expect(boxes.some((b) => b.joint === Joint.HEAD)).toBe(true);
    const phases = new Set(boxes.filter((b) => b.joint === Joint.LEG).map((b) => b.offset));
    expect(phases.size).toBeGreaterThanOrEqual(2);
  });

  it("builds one closed geometry per model", () => {
    for (const species of CREATURE_SPECIES) {
      const model = CREATURE_MODELS[species];
      const geometry = buildCreatureGeometry(model);
      expect(geometry.getAttribute("position").count).toBe(model.boxes.length * 24);
      expect(geometry.getIndex()?.count).toBe(model.boxes.length * 36);
    }
  });
});
