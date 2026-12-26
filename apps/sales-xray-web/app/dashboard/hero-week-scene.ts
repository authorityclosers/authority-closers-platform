/** The week's seven days in 3D (hero-stairs-scene.ts). */
import { buildStairs } from "./hero-stairs-scene";
import type { HeroBuild } from "./hero-types";
import { weekStairs } from "./hero-week-math";

export const build: HeroBuild = (stage, data, theme) =>
  buildStairs(stage, weekStairs(data.company?.week ?? []), theme);
