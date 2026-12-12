import { afterEach, expect, it } from "vitest";

import type { ProfileDetails } from "../settings/profile-details-client";
import { CHARACTERS_PATH, characterFor, type Character } from "./characters";
import {
  FACE_LATER_MS,
  forgetFaceLater,
  putFaceOff,
  readFaceLater,
  reportsFaces,
  shouldAskForFace,
} from "./choose-face";

// Choose your face, once (owner, 11 Dec 2026): asked only of someone with no
// photo and no chosen character; "Later" waits 7 days on this device.
const FACES: Character[] = ["face-crew", "face-long"].map((key) => ({
  key,
  label: key,
  url: `${CHARACTERS_PATH}/${key}?v=0123abcd`,
  kind: "person",
}));
const PERSON = "0000000a-0000-4000-8000-000000000000";
const NOW = Date.UTC(2026, 11, 11, 12);

const details = (over: Partial<ProfileDetails> = {}): ProfileDetails => ({
  handle: null,
  title: null,
  team: null,
  revision: 0,
  avatarUrl: null,
  ownPhoto: false,
  character: null,
  defaultCharacter: "panda",
  completion: null,
  ...over,
});

afterEach(() => window.localStorage.clear());

it("asks someone with no photo and no chosen character", () => {
  expect(
    shouldAskForFace({
      details: details(),
      faces: FACES,
      laterUntil: null,
      now: NOW,
    }),
  ).toBe(true);
});

it("never asks anyone with a real photo or any chosen character", () => {
  const photo = `/v1/people/${PERSON}/photo?v=0123abcd`;
  for (const over of [
    { avatarUrl: photo }, // an upload, Google's or Pulse's
    { avatarUrl: photo, ownPhoto: true, character: "fox" }, // an animal, picked
    { avatarUrl: photo, ownPhoto: true, character: "face-long" },
  ])
    expect(
      shouldAskForFace({
        details: details(over),
        faces: FACES,
        laterUntil: null,
        now: NOW,
      }),
    ).toBe(false);
});

it("asks nothing before the profile is read or while no faces have shipped", () => {
  expect(
    shouldAskForFace({
      details: null,
      faces: FACES,
      laterUntil: null,
      now: NOW,
    }),
  ).toBe(false);
  expect(
    shouldAskForFace({
      details: details(),
      faces: [],
      laterUntil: null,
      now: NOW,
    }),
  ).toBe(false);
});

it("waits 7 days on this device after Later, then asks again", () => {
  const until = putFaceOff(PERSON, NOW);
  expect(until).toBe(NOW + FACE_LATER_MS);
  expect(readFaceLater(PERSON)).toBe(until);
  // Another person on the same device is not put off.
  expect(readFaceLater("ffffffff-0000-4000-8000-000000000000")).toBeNull();
  const ask = (now: number) =>
    shouldAskForFace({
      details: details(),
      faces: FACES,
      laterUntil: until,
      now,
    });
  expect(ask(NOW + 6 * 24 * 3600 * 1000)).toBe(false);
  expect(ask(NOW + FACE_LATER_MS)).toBe(true);
  forgetFaceLater(PERSON);
  expect(readFaceLater(PERSON)).toBeNull();
});

it("only trusts a profile that reports photos and characters", () => {
  expect(
    reportsFaces({
      avatar_url: null,
      character: null,
      default_character: "fox",
    }),
  ).toBe(true);
  // An older server: no fields, so never an ask to someone who has a photo.
  expect(reportsFaces({ name: "Anjali" })).toBe(false);
  expect(reportsFaces(null)).toBe(false);
});

it("gives nobody a default face, faces or not", () => {
  // The animals out (owner, 12 Dec 2026): initials until the person picks.
  expect(characterFor(PERSON, FACES)).toBeNull();
});
