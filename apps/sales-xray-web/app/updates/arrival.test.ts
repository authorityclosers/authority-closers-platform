import { beforeEach, expect, it } from "vitest";

import type { UpdateNote } from "../shell/updates-client";
import {
  arrivedSince,
  keepArrival,
  keepOffered,
  keepPlace,
  keepTaken,
  mayTake,
  newsLines,
  newsUntold,
  offerSoon,
  PLACE_KEPT_MS,
  takePlace,
  TELL_AGAIN_MS,
  toldLately,
  waitingSince,
  wasOffered,
} from "./arrival";
import { NEWS, type NewsEntry } from "./news";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const note = (key: string, minutes: number, more = {}): UpdateNote => ({
  key,
  version: 1,
  release_id: "r",
  date: "2026-12-24",
  title: `Title ${key}`,
  items: ["Item"],
  major: false,
  draft: false,
  seen: false,
  published_at: at(minutes),
  ...more,
});
beforeEach(() => localStorage.clear());

it("only remembers a phone seen for the first time", () => {
  expect(arrivedSince("one", NOW)).toBeNull();
  expect(arrivedSince("one", NOW + 5)).toBeNull();
  // The next version is new here, with the news since then.
  expect(arrivedSince("two", NOW + 9)).toEqual({
    at: NOW,
    news: NEWS[0].id,
  });
});

it("greets a phone that had the app before this pop-up existed", () => {
  localStorage.setItem("sx-activity-popped", "[]");
  expect(arrivedSince("one", NOW)?.at).toBeLessThan(NOW);
});

it("tells a version once", () => {
  arrivedSince("one", NOW);
  keepArrival("two", true, NOW + 10);
  expect(arrivedSince("two", NOW + 20)).toBeNull();
  expect(arrivedSince("three", NOW + 30)?.at).toBe(NOW + 10);
});

it("joins what a silent version brought to the next one", () => {
  arrivedSince("one", NOW);
  keepArrival("two", false, NOW + 60_000);
  expect(arrivedSince("three", NOW + 120_000)?.at).toBe(NOW);
});

it("joins the lines of several versions, three at most, each once", () => {
  const notes = [
    note("a", 1),
    note("b", 2, { major: true }),
    note("c", 3),
    note("d", 4),
    note("d2", 5, { title: "Title d" }),
    note("draft", 6, { draft: true }),
    note("old", -10),
  ];
  expect(newsLines([], notes, { at: NOW, news: null }, false)).toEqual([
    "Title b",
    "Title d",
    "Title c",
  ]);
  expect(
    newsLines([], [note("old", -10)], { at: NOW, news: null }, false),
  ).toEqual([]);
  expect(
    newsLines(
      [],
      [note("x", 1, { title: "Faster on Android" })],
      { at: NOW, news: null },
      true,
    ),
  ).toEqual([]);
});

it("leaves the bell's banner to news the pop-up didn't tell", () => {
  arrivedSince("one", NOW);
  expect(newsUntold(note("a", 1), "one")).toBe(true);
  // New pages are here: their pop-up says it.
  expect(newsUntold(note("a", 1), "two")).toBe(false);
  keepArrival("two", true, NOW + 5 * 60_000);
  expect(newsUntold(note("a", 1), "two")).toBe(false);
  expect(newsUntold(note("b", 9), "two")).toBe(true);
  expect(newsUntold(note("a", 1), null)).toBe(true);
  // The app hasn't said which pages these are: nothing is told twice.
  expect(newsUntold(note("a", 1), undefined)).toBe(false);
});

it("offers a waiting version once, soon when a return missed it", () => {
  arrivedSince("one", NOW);
  expect(waitingSince("v2", NOW)).toBe(NOW);
  expect(waitingSince("v2", NOW + 99)).toBe(NOW);
  offerSoon("v2");
  expect(waitingSince("v2", NOW + 99)).toBe(0);
  expect(waitingSince("v3", NOW + 100)).toBe(NOW + 100);
  expect(wasOffered("ready:v2")).toBe(false);
  keepOffered("ready:v2");
  expect(wasOffered("ready:v2")).toBe(true);
});

it("takes the same version by itself once, so nothing loops", () => {
  expect(mayTake("v2", NOW)).toBe(true);
  keepTaken("v2", NOW);
  expect(mayTake("v2", NOW + 60_000)).toBe(false);
  expect(mayTake("v3", NOW + 60_000)).toBe(true);
  expect(mayTake("v2", NOW + 7 * 3_600_000)).toBe(true);
});

it("opens the same screen again, once, and only a screen of the app", () => {
  keepPlace("/leads/a?tab=notes#x", NOW);
  expect(takePlace(NOW + 60_000)).toBe("/leads/a?tab=notes#x");
  expect(takePlace(NOW + 60_000)).toBeNull();
  keepPlace("/leads", NOW);
  expect(takePlace(NOW + PLACE_KEPT_MS + 1)).toBeNull();
  for (const path of [
    "//elsewhere.example",
    "/\\elsewhere",
    "https://x.example",
  ]) {
    keepPlace(path, NOW);
    expect(takePlace(NOW)).toBeNull();
  }
});

const entry = (id: string, date: string, more = {}): NewsEntry => ({
  id,
  date,
  title: `Entry ${id}`,
  line: "Something new.",
  ...more,
});

it("tells the entries that came since the last one, whatever their day", () => {
  const all = [
    entry("d", "2026-12-24"),
    entry("c", "2026-12-24"),
    entry("b", "2026-12-24"),
    entry("a", "2026-12-20"),
  ];
  const lines = (news: string | null, mine = all) =>
    newsLines(mine, [], { at: NOW, news }, false, all);
  expect(lines("b")).toEqual(["Entry d", "Entry c"]);
  expect(lines("d")).toEqual([]);
  // Only what this person's role has.
  expect(lines("b", [all[0], all[3]])).toEqual(["Entry d"]);
  // Never told: the entries of these days.
  expect(lines(null)).toEqual(["Entry d", "Entry c", "Entry b"]);
  // An older copy of the pages is back: it has nothing new to tell.
  expect(lines("newer")).toEqual([]);
});

it("tells two versions within minutes in one pop-up", () => {
  arrivedSince("one", NOW);
  expect(toldLately(NOW)).toBe(false);
  keepArrival("two", true, NOW + 1_000);
  expect(toldLately(NOW + 60_000)).toBe(true);
  expect(toldLately(NOW + 1_000 + TELL_AGAIN_MS)).toBe(false);
  // Still untold, so the later pop-up has it.
  expect(arrivedSince("three", NOW + 60_000)?.at).toBe(NOW + 1_000);
});

it("remembers what it offered also before it knew the version", () => {
  keepOffered("store:1.3.0");
  expect(wasOffered("store:1.3.0")).toBe(true);
  expect(waitingSince("v2", NOW)).toBe(NOW);
  expect(waitingSince("v2", NOW + 99)).toBe(NOW);
  expect(arrivedSince("one", NOW)).toBeNull();
  expect(wasOffered("store:1.3.0")).toBe(true);
});
