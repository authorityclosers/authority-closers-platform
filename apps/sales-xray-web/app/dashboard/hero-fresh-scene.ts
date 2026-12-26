/** The new people in 3D: the same slabs of glass (hero-closest-scene.ts). */
import { buildPeople } from "./hero-closest-scene";
import { freshOf, freshPerson } from "./hero-fresh-rule";
import type { HeroBuild } from "./hero-types";

export const build: HeroBuild = (stage, data, theme) =>
  buildPeople(
    stage,
    freshOf(data.near).map((row) => freshPerson(row, new Date(data.now))),
    theme,
  );
