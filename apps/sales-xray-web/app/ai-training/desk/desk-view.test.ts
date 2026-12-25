import { afterAll, expect, it } from "vitest";
import type { Group } from "three";

import { standingAt } from "../../welcome/model/moves";
import { ModelScene } from "../../welcome/model/scene";
import { TRADES, type World } from "../../welcome/model/trades";
import type { Point } from "../../welcome/model/view";
import { pointsOf } from "./desk-stage";
import {
  cellIn,
  customerIn,
  DESK,
  EDGE,
  extentOf,
  frameFor,
  LAMP,
  LAMP_SIZE,
  onDesk,
  spotIn,
  standsBack,
} from "./desk-view";

const worlds: World[] = [...TRADES, "neutral"];
/** The box the desk has on each screen, as training.module.css gives it: a
 *  question with three rows on a phone, the left column on a computer. */
const BOXES = [
  ["390 x 844", 390, 437],
  ["390 x 664", 390, 262],
  ["360 x 640", 360, 262],
  ["1440 x 900", 900, 680],
] as const;

const points = new Map<World, Point[]>();
const scenes: ModelScene[] = [];
for (const world of worlds) {
  const scene = new ModelScene(world, "light");
  const { share, by } = standsBack(world);
  const object = scene.stepBack(share, by) as Group;
  scene.stand(standingAt("chosen", false));
  points.set(world, [...pointsOf(object)]);
  scenes.push(scene);
}
afterAll(() => scenes.forEach((scene) => scene.dispose()));

for (const world of worlds)
  for (const [name, width, height] of BOXES)
    it(`${world} is whole at ${name}`, () => {
      const all = points.get(world)!;
      expect(all.length).toBeGreaterThan(100);
      for (const look of ["wide", "desk", "far"] as const) {
        const framing = frameFor(extentOf(all), width, height, look);
        // The outermost spots, asked once: a question for each of the many
        // points takes seconds on a busy machine.
        const edge: Record<"left" | "right" | "top" | "bottom", number> = {
          left: width,
          right: 0,
          top: height,
          bottom: 0,
        };
        const inside = (point: Point) => {
          const { x, y } = spotIn(framing, point);
          edge.left = Math.min(edge.left, x);
          edge.right = Math.max(edge.right, x);
          edge.top = Math.min(edge.top, y);
          edge.bottom = Math.max(edge.bottom, y);
          if (Number.isNaN(x + y)) edge.left = Number.NaN;
        };
        for (const point of all) inside(point);
        // The desk's own corners and its lamp.
        const half = DESK.width / 2 + 0.17;
        const front = DESK.depth / 2 + 0.23;
        for (const side of [-half, half])
          for (const y of [0, DESK.height + 0.2])
            inside(onDesk([side, y, front]));
        inside(onDesk([LAMP[0], LAMP[1] + LAMP_SIZE, LAMP[2]]));
        expect(edge.top).toBeGreaterThanOrEqual(EDGE - 0.5);
        expect(edge.bottom).toBeLessThanOrEqual(height - EDGE + 0.5);
        expect(edge.left).toBeGreaterThanOrEqual(EDGE);
        expect(edge.right).toBeLessThanOrEqual(width - EDGE);
        const customer = customerIn(framing);
        expect(customer.x).toBeGreaterThan(40);
        expect(customer.x).toBeLessThan(width - 40);
      }
    });

it("has four places beside each other, large enough to read on a phone", () => {
  const all = points.get("property")!;
  const framing = frameFor(extentOf(all), 390, 437, "desk");
  const cells = Array.from({ length: 8 }, (_, index) => cellIn(framing, index));
  for (const cell of cells) expect(cell.width).toBeGreaterThan(48);
  expect(cells[1].x - cells[0].x).toBeGreaterThan(cells[0].width);
  expect(cells[4].y).toBeGreaterThan(cells[0].y + 20);
});
