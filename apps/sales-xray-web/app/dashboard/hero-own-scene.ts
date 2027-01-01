/** One's own week, or the first three steps, in 3D (hero-stairs-scene.ts). */
import { ownStairs } from "./hero-own-math";
import { buildStairs } from "./hero-stairs-scene";
import type { HeroBuild } from "./hero-types";

export const build: HeroBuild = (stage, data, theme) =>
  buildStairs(stage, data.own ? ownStairs(data.own) : null, theme);
