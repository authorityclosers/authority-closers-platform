/** The month's stairs in 3D (hero-stairs-scene.ts): by its days or its sales. */
import { monthStairs } from "./hero-month-math";
import { buildStairs } from "./hero-stairs-scene";
import type { HeroBuild } from "./hero-types";

export const build: HeroBuild = (stage, data, theme) =>
  buildStairs(stage, monthStairs(data), theme);
