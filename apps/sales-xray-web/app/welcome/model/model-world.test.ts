import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { PerspectiveCamera, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { buildPlants } from "./grounds";
import { Kit } from "./kit";
import { fitLetters } from "./lettering";
import { LONGEST_MS, Moves, PARTS, standingAt } from "./moves";
import {
  buildExtras,
  buildFlag,
  buildNameBoard,
  buildObject,
  buildOutline,
  buildPlate,
  buildStone,
} from "./objects";
import {
  STAGES,
  TRADES,
  WORLDS,
  overlayPicture,
  stillPicture,
  tilePicture,
} from "./trades";
import {
  CAMERA,
  FRAME,
  NAME_BOARDS,
  PRICE_BOARD,
  STONES,
  boardCorners,
  eye,
  fovFor,
  layOn,
  project,
  stoneOf,
  stoneSpots,
} from "./view";

const count = (build: (kit: Kit) => void) => {
  const kit = new Kit("dark");
  build(kit);
  return kit.pour().map(({ finish, geometry }) => {
    const size = geometry.getAttribute("position").count / 3;
    geometry.computeBoundingBox();
    return { finish, size, box: geometry.boundingBox! };
  });
};
const sum = (list: { size: number }[]) =>
  list.reduce((all, { size }) => all + size, 0);

describe("the trades", () => {
  it.each(WORLDS)("%s is light enough for a phone", (world) => {
    const everything = [
      count((kit) => buildPlants(kit, world)),
      count((kit) => buildObject(kit, world)),
      count((kit) => buildNameBoard(kit, world)),
      count((kit) => buildExtras(kit, world)),
      count(buildPlate),
      count(buildFlag),
      ...STONES.map(() => count(buildStone)),
    ];
    expect(sum(everything.flat())).toBeLessThan(30_000);
    expect(everything.flat().length).toBeLessThan(40);
  });

  it.each(WORLDS)("%s stays inside the picture", (world) => {
    const pieces = [
      ...count((kit) => buildObject(kit, world)),
      ...count((kit) => buildExtras(kit, world)),
      ...count(buildOutline),
    ];
    for (const { box } of pieces)
      for (const x of [box.min.x, box.max.x])
        for (const y of [box.min.y, box.max.y])
          for (const z of [box.min.z, box.max.z]) {
            const [left, top] = project([x, y, z], FRAME.width, FRAME.height);
            expect(left).toBeGreaterThan(0);
            expect(left).toBeLessThan(FRAME.width);
            // A corner of the box round a round thing may stand out a little.
            expect(top).toBeGreaterThan(-12);
            expect(top).toBeLessThan(FRAME.height);
          }
  });

  it("builds the same thing every time", () => {
    const one = count((kit) => buildObject(kit, "property"));
    const two = count((kit) => buildObject(kit, "property"));
    expect(one.map(({ size }) => size)).toEqual(two.map(({ size }) => size));
  });
});

describe("the camera's sums", () => {
  it.each([
    [360, 310],
    [390, 260],
    [320, 420],
  ])("agree with three.js in a %i x %i box", (width, height) => {
    const camera = new PerspectiveCamera(
      fovFor(width, height),
      width / height,
      1,
      90,
    );
    camera.position.set(...eye());
    camera.lookAt(new Vector3(...CAMERA.target));
    camera.updateMatrixWorld();
    for (const point of [
      [0, 0, 0],
      [3.2, 0.7, 3.28],
      [-1.5, 5.9, -1.3],
    ] as const) {
      const at = new Vector3(...point).project(camera);
      const [left, top] = project(point, width, height);
      expect(left).toBeCloseTo(((at.x + 1) / 2) * width, 3);
      expect(top).toBeCloseTo(((1 - at.y) / 2) * height, 3);
    }
  });

  it("lay words on a board to within a pixel", () => {
    for (const board of [PRICE_BOARD, ...Object.values(NAME_BOARDS)]) {
      const [a, b, c, d, e, f] = layOn(board, 200, 50)
        .slice(7, -1)
        .split(" ")
        .map(Number);
      const flat = [
        [0, 0],
        [200, 0],
        [200, 50],
        [0, 50],
      ];
      boardCorners(board).forEach((corner, i) => {
        const [left, top] = project(corner, FRAME.width, FRAME.height);
        const [x, y] = flat[i];
        expect(Math.abs(a * x + c * y + e - left)).toBeLessThan(1);
        expect(Math.abs(b * x + d * y + f - top)).toBeLessThan(1);
      });
    }
  });

  it("puts six stones in the picture and shares them among fewer steps", () => {
    const spots = stoneSpots(FRAME.width, FRAME.height);
    expect(spots).toHaveLength(6);
    expect([0, 1, 2, 3].map((i) => stoneOf(i, 4))).toEqual([0, 2, 3, 5]);
    expect([0, 1, 2, 3, 4, 5].map((i) => stoneOf(i, 6))).toEqual([
      0, 1, 2, 3, 4, 5,
    ]);
    expect(stoneOf(9, 6)).toBe(5);
    expect(stoneOf(0, 1)).toBe(0);
  });
});

describe("the moves", () => {
  it("grow the model step by step and take nothing away", () => {
    let before = standingAt("chosen", true);
    for (const stage of STAGES.slice(2)) {
      const now = standingAt(stage, true);
      for (const part of PARTS)
        expect(now[part]).toBeGreaterThanOrEqual(before[part]);
      before = now;
    }
    expect(standingAt("ready", false).plate).toBe(0);
  });

  it("happen once and then stand still", () => {
    const moves = new Moves(standingAt("price", true));
    expect(moves.moving(1_000)).toBe(false);
    expect(moves.go(standingAt("path", true), 1_000)).toBe(true);
    expect(moves.at(1_000).path).toBe(0);
    expect(moves.at(1_200).path).toBeGreaterThan(0.5);
    expect(moves.moving(1_000 + LONGEST_MS - 1)).toBe(true);
    expect(moves.moving(1_000 + LONGEST_MS)).toBe(false);
    expect(moves.at(1_000 + LONGEST_MS)).toEqual(standingAt("path", true));
    // The same answer again moves nothing.
    expect(moves.go(standingAt("path", true), 2_000)).toBe(false);
  });

  it("go on from where the parts are when an answer comes in between", () => {
    const moves = new Moves(standingAt("chosen", true));
    moves.go(standingAt("price", true), 0);
    const half = moves.at(90).plate;
    moves.go(standingAt("chosen", true), 90);
    expect(moves.at(90).plate).toBeCloseTo(half, 6);
    expect(moves.at(90 + LONGEST_MS).plate).toBe(0);
  });
});

describe("words on the boards", () => {
  const measure = (line: string, size: number) => line.length * size * 0.6;

  it("fit whole, and a long name takes two lines", () => {
    expect(fitLetters("₹45 lakh", 640, 224, measure).lines).toEqual([
      "₹45 lakh",
    ]);
    const long = fitLetters(
      "Shree Example Property Developers and Sons",
      620,
      124,
      measure,
    );
    expect(long.lines).toHaveLength(2);
    expect(long.lines.join(" ")).toBe(
      "Shree Example Property Developers and Sons",
    );
    for (const line of long.lines)
      expect(measure(line, long.size)).toBeLessThanOrEqual(620);
  });
});

describe("the pictures", () => {
  const file = (address: string) =>
    join(process.cwd(), "public", address.split("?")[0]);
  const size = (address: string) => statSync(file(address)).size;

  it("are all there", () => {
    for (const theme of ["dark", "light"] as const)
      for (const world of WORLDS)
        for (const stage of STAGES)
          expect(existsSync(file(stillPicture(world, stage, theme)))).toBe(
            true,
          );
  });

  it.each(["dark", "light"] as const)(
    "stay under the limit in one %s sign-up",
    (theme) => {
      const tiles = TRADES.map(tilePicture).reduce((n, a) => n + size(a), 0);
      const pieces =
        size(overlayPicture("plate", theme)) +
        size(overlayPicture("flag", theme));
      const empty = size(stillPicture("neutral", "nothing", theme));
      const both = WORLDS.map(
        (world) =>
          size(stillPicture(world, "chosen", theme)) +
          size(stillPicture(world, "ready", theme)),
      );
      // Somebody who also looks at two other trades first.
      const looked = 2 * Math.max(...both);
      expect(tiles + pieces + empty + Math.max(...both) + looked).toBeLessThan(
        500 * 1024,
      );
    },
  );
});
