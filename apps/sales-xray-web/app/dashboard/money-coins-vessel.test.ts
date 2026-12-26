import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  FALL_S,
  FLOOR,
  RATE,
  RIGHT_MOST,
  SOLID,
  STAY_MOST,
  fallsFor,
  parting,
  pilesFor,
  readFall,
  slipOf,
  stand,
} from "./money-coins-vessel";

const FILES = resolve(__dirname, "../../public/home-fx/coins-v1");
const recording = (name: string) => {
  const file = readFileSync(resolve(FILES, `${name}.bin`));
  return readFall(
    file.buffer.slice(
      file.byteOffset,
      file.byteOffset + file.byteLength,
    ) as ArrayBuffer,
  );
};
const from = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, i) => first + i);

describe("how many coins the two amounts are", () => {
  it.each([
    [100_000, 240_000],
    [240_000, 100_000],
    [500_000, 500_000],
    [120_000, 100_000],
    [4_000_000, 2_500_000],
    [90_000, 170_000],
  ])("lets them lie as %i to %i", (slipping, coming) => {
    const { stay, right } = pilesFor(slipping, coming);
    // Whole coins: within one of the true share.
    const share = slipping / (slipping + coming);
    expect(Math.abs(stay - (stay + right) * share)).toBeLessThanOrEqual(1);
  });

  it("never shows the smaller sum as the bigger pile", () => {
    for (const total of [8_000, 90_000, 400_000, 6e6, 9e8])
      for (let part = 1; part < 100; part += 1) {
        const [slipping, coming] = [
          (total * part) / 100,
          (total * (100 - part)) / 100,
        ];
        const { stay, right } = pilesFor(slipping, coming);
        if (slipping >= coming) expect(stay).toBeGreaterThanOrEqual(right);
        else expect(stay).toBeLessThanOrEqual(right);
      }
  });

  it("gives a bigger sum more coins", () => {
    const small = pilesFor(5_000, 5_000);
    const big = pilesFor(50_000_000, 50_000_000);
    expect(big.stay + big.right).toBeGreaterThan(small.stay + small.right);
    expect(pilesFor(9_000_000, 0).stay).toBeGreaterThan(
      pilesFor(9_000, 0).stay,
    );
  });

  it("leaves a side with nothing empty, and one with anything never", () => {
    expect(pilesFor(70_000, 0)).toMatchObject({ right: 0 });
    expect(pilesFor(70_000, 0).stay).toBeGreaterThan(5);
    expect(pilesFor(0, 325_000)).toMatchObject({ left: 0, stay: 0, go: 0 });
    expect(pilesFor(0, 325_000).right).toBeGreaterThan(8);
    expect(pilesFor(0, 0)).toMatchObject({ left: 0, right: 0 });
    expect(pilesFor(1, 900_000_000).left).toBeGreaterThanOrEqual(4);
    expect(pilesFor(900_000_000, 1).right).toBeGreaterThanOrEqual(3);
  });

  it("asks only for piles that were recorded and drawn", () => {
    const sums = [0, 1, 4_000, 70_000, 1e5, 9e5, 5e6, 8e7, 3e9];
    for (const slipping of sums)
      for (const coming of sums) {
        const piles = pilesFor(slipping, coming);
        const { left, right, stay, slip, go } = piles;
        expect(stay + slip + go).toBe(left);
        expect(stay).toBeLessThanOrEqual(STAY_MOST);
        if (go) expect(go).toBeLessThanOrEqual(recording("through").coins);
        expect(right).toBeLessThanOrEqual(RIGHT_MOST);
        for (const name of Object.values(fallsFor(piles)))
          if (name)
            expect(existsSync(resolve(FILES, `${name}.bin`))).toBe(true);
        for (const still of [
          stay ? `left-${stay}` : "left-none",
          right ? `right-${right}` : "right-none",
        ])
          for (const theme of ["dark", "light"])
            expect(
              existsSync(resolve(FILES, `${still}-${theme}.webp`)),
              `${still}-${theme}`,
            ).toBe(true);
      }
  });

  it("has the two boxes that stand before the first coin", () => {
    for (const name of ["left-open", "right-open"])
      for (const theme of ["dark", "light"])
        expect(existsSync(resolve(FILES, `${name}-${theme}.webp`))).toBe(true);
  });
});

describe("the recorded falls", () => {
  const piles = [
    ...from(2, STAY_MOST).map((n) => [`left-${n}`, n, slipOf(n)] as const),
    ...from(3, RIGHT_MOST).map((n) => [`right-${n}`, n, 0] as const),
  ];

  it.each(piles)(
    "%s ends lying, under the words, in its half",
    (name, n, slip) => {
      const fall = recording(name);
      expect(fall.coins).toBe(n + slip);
      const at = new Float32Array(fall.coins * 7);
      stand(fall, FALL_S, at);
      for (let i = 0; i < fall.coins; i += 1) {
        const [x, y, , a, b, c, w] = at.subarray(i * 7) as unknown as number[];
        if (i >= n) {
          // It slid off the ledge and burned: far under the box.
          expect(y).toBeLessThan(-1);
          continue;
        }
        // Its face looks up (or down): it lies, it does not stand on its edge.
        const face = Math.abs(2 * (b! * c! - w! * a!));
        expect(face).toBeGreaterThan(0.75);
        expect(y).toBeGreaterThan(FLOOR);
        expect(y).toBeLessThan(SOLID);
        const middle = parting(y!);
        if (name.startsWith("left")) expect(x).toBeLessThan(middle);
        else expect(x).toBeGreaterThan(middle);
      }
    },
  );

  it.each(piles)("%s stands still from 2.2 seconds on", (name) => {
    const fall = recording(name);
    const [a, b] = [0, 1].map(() => new Float32Array(fall.coins * 7));
    stand(fall, FALL_S, b!);
    for (let at = 2.2; at < FALL_S; at += 1 / RATE) {
      stand(fall, at, a!);
      a!.forEach((value, i) =>
        expect(Math.abs(value - b![i]!)).toBeLessThan(0.012),
      );
    }
  });

  it("starts with an empty box", () => {
    for (const [name] of piles) {
      const fall = recording(name);
      const at = new Float32Array(fall.coins * 7);
      stand(fall, 0, at);
      for (let i = 0; i < fall.coins; i += 1) expect(at[i * 7 + 1]).toBe(-9);
    }
  });

  it("is not read from something else", () => {
    expect(() => readFall(new TextEncoder().encode("<html>").buffer)).toThrow();
    expect(() => readFall(new ArrayBuffer(0))).toThrow();
  });
});
