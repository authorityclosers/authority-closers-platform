/** The first five steps in 3D (hero-stairs-scene.ts). */
import { pathOf, pathStairs } from "./hero-path-math";
import { buildStairs } from "./hero-stairs-scene";
import type { HeroBuild } from "./hero-types";

export const build: HeroBuild = (stage, data, theme) =>
  buildStairs(stage, data.company && pathStairs(pathOf(data.company)), theme);
