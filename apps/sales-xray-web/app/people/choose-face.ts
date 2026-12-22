/**
 * Choose your face, once (owner, 11 Dec 2026: faces should fit the person, and
 * "each person picks once"). No gender is stored or guessed: a person without
 * a photo and without a chosen character is asked once, on Home, to pick one
 * of the illustrated people. The pick is saved as their photo through the
 * existing choose-character path, so nothing else changes. Home comes first
 * (22 Dec 2026): the first time it opens here the ask waits a day. "Later"
 * puts it off on this device for 7 days; a photo or a chosen character ends it.
 */

import type { ProfileDetails } from "../settings/profile-details-client";
import type { Character } from "./characters";

export const FACE_LATER_KEY = "sales-xray:choose-face-later";
export const FACE_LATER_MS = 7 * 24 * 60 * 60 * 1000;
/** How long after Home first opens here before it asks. */
export const FACE_FIRST_MS = 20 * 60 * 60 * 1000;
const FACE_LATER_EVENT = "sales-xray:choose-face-later";

/** Whether to ask this person now. */
export function shouldAskForFace({
  details,
  faces,
  laterUntil,
  now,
}: {
  /** Null until the profile is read, or when the server is too old to say. */
  details: ProfileDetails | null;
  /** The illustrated people the server offers (none: nothing to ask). */
  faces: readonly Character[];
  /** When this device's "Later" runs out (ms), if it was tapped. */
  laterUntil: number | null;
  now: number;
}): boolean {
  if (!details || !faces.length) return false;
  // A real photo (upload, Google's or Pulse's) or any chosen character: never.
  if (details.avatarUrl !== null || details.character !== null) return false;
  return laterUntil === null || now >= laterUntil;
}

const keyFor = (personId: string) => `${FACE_LATER_KEY}:${personId}`;

/** This device's "Later" for this person, if it was tapped. */
export function readFaceLater(personId: string): number | null {
  try {
    const value = Number(window.localStorage.getItem(keyFor(personId)));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Put the ask off on this device: 7 days, or as long as it is told. */
export function putFaceOff(
  personId: string,
  now = Date.now(),
  wait = FACE_LATER_MS,
): number {
  const until = now + wait;
  try {
    window.localStorage.setItem(keyFor(personId), String(until));
  } catch {
    // Private mode: nothing kept; the sheet stays closed until the page reloads.
  }
  window.dispatchEvent(new Event(FACE_LATER_EVENT));
  return until;
}

/** Home opened here for the first time: the ask waits for another day. */
export function letHomeComeFirst(personId: string, now = Date.now()) {
  if (readFaceLater(personId) === null)
    putFaceOff(personId, now, FACE_FIRST_MS);
}

/**
 * Whether the ask waits for this person now: until its time comes, and before
 * Home has opened here at all.
 */
export function isFacePutOff(personId: string, now = Date.now()): boolean {
  const until = readFaceLater(personId);
  return until === null || now < until;
}

/** For useSyncExternalStore: another tab's or this page's "Later". */
export function subscribeFaceLater(listener: () => void) {
  window.addEventListener(FACE_LATER_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(FACE_LATER_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}

/** A face was chosen: nothing left to put off. */
export function forgetFaceLater(personId: string) {
  try {
    window.localStorage.removeItem(keyFor(personId));
  } catch {
    // Nothing kept, nothing to forget.
  }
}

/**
 * Whether the profile read comes from a server that reports photos and
 * characters (older ones lack the fields, and must never trigger the ask).
 */
export function reportsFaces(profile: unknown): boolean {
  return (
    typeof profile === "object" &&
    profile !== null &&
    "avatar_url" in profile &&
    "character" in profile &&
    "default_character" in profile
  );
}
