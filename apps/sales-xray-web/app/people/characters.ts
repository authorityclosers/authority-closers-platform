"use client";

/**
 * The faces a person picks for themself (owner, 11 Dec 2026: "each person
 * picks once"; 12 Dec 2026: the animals out everywhere, production included).
 * Never chosen from a name (a name says nothing about how someone looks), and
 * never given as a default: until a person picks, their avatar shows their
 * initials. Only faces are kept from the server's list, so an older server's
 * animals never show either. Read once a page; until the list is read the
 * avatars keep their initials.
 */

import { useEffect, useSyncExternalStore } from "react";
import { afterFirstPaint } from "../shell/after-first-paint";
import { useFrameReads } from "../shell/frame-reads";

export const CHARACTERS_PATH = "/v1/people/characters";

export type CharacterKind = "person";

export type Character = Readonly<{
  key: string;
  label: string;
  url: string;
  /** A face a person picks for themself (the only kind kept). */
  kind?: CharacterKind;
}>;

const NONE: readonly Character[] = [];
// A failed read is tried again after a minute, not on every avatar.
const RETRY_MS = 60_000;

let list: readonly Character[] | null = null;
let reading: Promise<readonly Character[]> | null = null;
let failedAt = -Infinity;
const listeners = new Set<() => void>();

function parse(value: unknown): readonly Character[] {
  const items = (value as { characters?: unknown } | null)?.characters;
  if (!Array.isArray(items)) return NONE;
  return items
    .filter(
      (item): item is Character =>
        typeof item?.key === "string" &&
        typeof item?.label === "string" &&
        typeof item?.url === "string" &&
        item.url.startsWith(`${CHARACTERS_PATH}/`) &&
        (item as { kind?: unknown }).kind === "person",
    )
    .map(({ key, label, url }) => ({ key, label, url, kind: "person" }));
}

/** The characters, read from the API once a page. */
export function readCharacters(): Promise<readonly Character[]> {
  if (list) return Promise.resolve(list);
  if (Date.now() - failedAt < RETRY_MS) return Promise.resolve(NONE);
  reading ??= fetch(CHARACTERS_PATH, {
    credentials: "same-origin",
    headers: { accept: "application/json" },
  })
    .then(async (response) => {
      if (!response.ok) throw new Error(`characters ${response.status}`);
      list = parse(await response.json());
      for (const listener of listeners) listener();
      return list;
    })
    .catch(() => {
      failedAt = Date.now();
      return NONE;
    })
    .finally(() => {
      reading = null;
    });
  return reading;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The characters once read (none before then); `wanted` false reads nothing.
 *  Inside the app's frame (your avatar there) the read waits for the page's
 *  first paint; a page's own avatars read at once. */
export function useCharacters(wanted = true): readonly Character[] {
  const later = useFrameReads();
  const shown = useSyncExternalStore(
    subscribe,
    () => list ?? NONE,
    () => NONE,
  );
  useEffect(() => {
    if (!wanted) return;
    if (!later) {
      void readCharacters();
      return;
    }
    return afterFirstPaint(() => void readCharacters());
  }, [wanted, later]);
  return shown;
}

/** The faces a person can pick for themself. */
export function peopleFaces(
  characters: readonly Character[],
): readonly Character[] {
  return characters.filter((item) => item.kind === "person");
}

/**
 * Someone's default character: none since the animals retired (12 Dec 2026),
 * so every avatar without a photo shows initials. A face is only ever the
 * person's own pick, which arrives as their photo.
 */
export const characterFor: (
  personId: string,
  characters: readonly Character[],
) => Character | null = () => null;

/** For tests: forget what was read. */
export function resetCharactersForTests() {
  list = null;
  reading = null;
  failedAt = -Infinity;
}
