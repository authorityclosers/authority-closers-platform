"use client";

/**
 * "14 new people": who came and nobody has called yet, on the same arc of cards
 * as those closest to buying (hero-closest.tsx). With the company's very first
 * lead it is that one person (owner, 26 Dec 2026).
 */
import { peoplePicture, type ClosestWords } from "./hero-closest";
import { hasNumber } from "./hero-closest-rule";
import { freshOf, freshPerson } from "./hero-fresh-rule";
import type { HeroData } from "./hero-types";

const COUNT = new Intl.NumberFormat("en-IN");

export function freshWords(data: HeroData, people: number): ClosestWords {
  if (data.company?.leads === 1)
    return {
      head: "Your first lead",
      more: freshOf(data.near, 1).every(hasNumber)
        ? "Waits for a call"
        : "Needs a phone number",
    };
  const all = Math.max(people, data.waiting);
  return {
    head: all === 1 ? "1 new person" : `${COUNT.format(all)} new people`,
    more: all === 1 ? "Waits for a first call" : "Wait for a first call",
  };
}

export const freshPicture = peoplePicture({
  key: "fresh",
  title: "New people",
  label: "People nobody has called yet",
  rows: (data, most) => freshOf(data.near, most),
  person: freshPerson,
  words: freshWords,
  scene: () => import("./hero-fresh-scene"),
});
