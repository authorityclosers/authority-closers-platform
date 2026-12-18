import { expect, it } from "vitest";

import { namesAndroid } from "./in-app";
import { updatesForIPhone, type UpdateNote } from "./shell/updates-client";

const note = (key: string, title: string, items: string[]): UpdateNote => ({
  key,
  version: 1,
  release_id: "r",
  date: "2026-12-18",
  title,
  items,
  major: false,
  draft: false,
  seen: false,
  published_at: null,
});

it("knows the words the iPhone app leaves out", () => {
  for (const text of [
    "Update from Google Play",
    "Android: calls upload sooner",
    "Open the Play Store",
    "The new APK is ready",
  ])
    expect(namesAndroid(text)).toBe(true);
  for (const text of ["Play the recording", "Google Gemini", "Calls in Leads"])
    expect(namesAndroid(text)).toBe(false);
});

it("leaves Android lines out of What's new in the iPhone app, and counts what shows", () => {
  const { notes, unseen_count } = updatesForIPhone({
    notes: [
      note("a", "Home", ["Faster Home", "The Android app logs calls sooner"]),
      note("b", "Phone app", ["Update from Google Play"]),
      note("c", "Android app 1.0.180", ["Fixes"]),
      { ...note("d", "Reports", ["Clearer charts"]), seen: true },
    ],
    unseen_count: 3,
  });
  expect(notes.map((entry) => [entry.key, entry.items])).toEqual([
    ["a", ["Faster Home"]],
    ["d", ["Clearer charts"]],
  ]);
  expect(unseen_count).toBe(1);
});
