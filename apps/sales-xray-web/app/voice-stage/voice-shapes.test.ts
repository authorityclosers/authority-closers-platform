import { describe, expect, it } from "vitest";

import type { WaveformEnvelope } from "../source-waveform";
import {
  fewerGrains,
  GRAIN,
  LEVELS,
  pageBox,
  pageStrokes,
  STRANDS,
  voiceGrains,
  voiceLevels,
  voiceMoments,
} from "./voice-shapes";

/** A made-up call: quiet, a loud passage at a third of it, quiet again. */
const call: WaveformEnvelope = {
  schema: "ac.sales-xray.waveform/1",
  kind: "rms_envelope",
  duration_ms: 60_000,
  points: Array.from({ length: 600 }, (_, index) => ({
    start_ms: index * 100,
    level: Math.abs(index - 200) < 30 ? 0.9 : 0.12,
  })),
};

describe("the call's loudness", () => {
  it("keeps the call's own shape: the loudest part stands highest", () => {
    const levels = voiceLevels(call);
    expect(levels).toHaveLength(LEVELS);
    const top = levels.indexOf(Math.max(...levels));
    expect(top / LEVELS).toBeGreaterThan(0.27);
    expect(top / LEVELS).toBeLessThan(0.4);
    expect(Math.max(...levels)).toBeCloseTo(1, 5);
    expect(Math.min(...levels)).toBeGreaterThan(0);
  });

  it("hums evenly while nothing is measured, and never claims a shape", () => {
    const levels = voiceLevels(null);
    expect(levels).toHaveLength(LEVELS);
    expect(Math.max(...levels) - Math.min(...levels)).toBeLessThan(0.2);
  });

  it("stays finite for a silent call", () => {
    const silent = {
      ...call,
      points: call.points.map((point) => ({ ...point, level: 0 })),
    };
    expect(voiceLevels(silent).every(Number.isFinite)).toBe(true);
  });
});

describe.each([
  [320, 220],
  [375, 300],
  [760, 380],
])("the pictures at %i x %i", (width, height) => {
  const levels = voiceLevels(call);

  it("draws every moment and the whole page inside the picture", () => {
    for (const { x, y, r } of voiceMoments(levels, width, height)) {
      expect(x - r).toBeGreaterThanOrEqual(0);
      expect(x + r).toBeLessThanOrEqual(width);
      expect(y - r).toBeGreaterThanOrEqual(0);
      expect(y + r).toBeLessThanOrEqual(height);
    }
    const box = pageBox(width, height);
    for (const stroke of pageStrokes(width, height))
      for (let step = 0; step <= 12; step += 1) {
        const [x, y] = stroke.at(step / 12, 0.5);
        expect(x).toBeGreaterThanOrEqual(box.x - 2);
        expect(x).toBeLessThanOrEqual(box.x + box.w + 2);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(height);
      }
  });

  it("gives every grain a place in all three pictures", () => {
    const grains = voiceGrains(levels, width, height, 1_800);
    expect(grains).toHaveLength(1_800 * GRAIN);
    expect(grains.every(Number.isFinite)).toBe(true);
    for (let at = 0; at < grains.length; at += GRAIN) {
      expect(grains[at]).toBeGreaterThanOrEqual(0);
      expect(grains[at]).toBeLessThanOrEqual(width);
      expect(Math.abs(grains[at + 2])).toBeLessThanOrEqual(1.4);
      expect(grains[at + 10]).toBeGreaterThanOrEqual(0);
      expect(grains[at + 10]).toBeLessThanOrEqual(1);
    }
  });
});

it("draws the same call the same way every time", () => {
  const levels = voiceLevels(call);
  expect(voiceGrains(levels, 375, 300, 900)).toEqual(
    voiceGrains(levels, 375, 300, 900),
  );
});

it("draws whole threads, never half of one, on a phone that is slow", () => {
  const count = 7_600;
  const each = Math.floor((count * 0.8) / STRANDS);
  expect(fewerGrains(count, 1)).toBe(count);
  for (const share of [0.7, 0.49, 0.34]) {
    const drawn = fewerGrains(count, share);
    expect(drawn % each).toBe(0);
    expect(drawn / each).toBeGreaterThanOrEqual(3);
    expect(drawn).toBeLessThan(count);
  }
});
