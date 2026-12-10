import { describe, expect, it } from "vitest";

import {
  pollDelay,
  POLL_FIRST_MS,
  POLL_MAX_MS,
  readCallReady,
  readyChip,
  readyInShort,
  readyInWords,
  soonestReading,
} from "./ready-state";

const ID = "00000000-0000-4000-8000-000000000501";

describe("a call row's report state (after-call spec, 11 Dec 2026)", () => {
  it("reads each state of the contract", () => {
    expect(readCallReady({ id: ID, state: "ready", eta_s: null })).toEqual({
      id: ID,
      state: "ready",
      etaSeconds: null,
    });
    expect(readCallReady({ id: ID, state: "reading", eta_s: 95 })).toEqual({
      id: ID,
      state: "reading",
      etaSeconds: 95,
    });
    expect(readCallReady({ id: ID, state: "short", eta_s: null })?.state).toBe(
      "short",
    );
    expect(readCallReady({ id: null, state: "no_recording" })).toEqual({
      id: null,
      state: "no_recording",
      etaSeconds: null,
    });
    expect(readCallReady({ id: ID, state: "none", eta_s: null })?.state).toBe(
      "none",
    );
  });

  it("refuses anything outside the contract", () => {
    for (const bad of [
      null,
      "ready",
      [],
      { id: ID, state: "done" },
      { id: "not-an-id", state: "ready" },
      // Only a call with no recording has no id.
      { id: null, state: "ready" },
      { id: ID, state: "reading", eta_s: -1 },
      { id: ID, state: "reading", eta_s: 1.5 },
      { id: ID, state: "ready", eta_s: null, extra: true },
    ])
      expect(readCallReady(bad)).toBeNull();
  });

  it("keeps the estimate only while the report is being made", () => {
    expect(
      readCallReady({ id: ID, state: "ready", eta_s: 30 })?.etaSeconds,
    ).toBeNull();
  });

  it("says when it will be ready, rounded up, and Almost ready under a minute", () => {
    expect(readyInShort(59)).toBe("Almost ready");
    expect(readyInShort(60)).toBe("Ready in ~1 min");
    expect(readyInShort(61)).toBe("Ready in ~2 min");
    expect(readyInShort(120)).toBe("Ready in ~2 min");
    expect(readyInShort(121)).toBe("Ready in ~3 min");
    expect(readyInShort(121, true)).toBe("Ready ~3 min");
    expect(readyInWords(100)).toBe("Ready in about 2 min");
    expect(readyInWords(15)).toBe("Almost ready");
  });

  it("gives each state its chip, and nothing new for a call not analysed", () => {
    const chip = (value: unknown) => readyChip(readCallReady(value));
    expect(chip({ id: ID, state: "ready" })).toEqual({
      word: "Open report",
      label: "Open report",
      tone: "open",
    });
    expect(chip({ id: ID, state: "reading", eta_s: 100 })).toEqual({
      word: "Ready in ~2 min",
      label: "Report: ready in about 2 min",
      tone: "wait",
    });
    expect(chip({ id: ID, state: "short" })?.word).toBe("Short call");
    expect(chip({ id: null, state: "no_recording" })?.word).toBe(
      "No recording",
    );
    expect(chip({ id: ID, state: "none" })).toBeNull();
    expect(readyChip(null)).toBeNull();
    expect(readyChip(undefined)).toBeNull();
  });
});

describe("reading again while a report is made", () => {
  it("waits for the estimate, never under 15 s, then backs off to 2 min", () => {
    expect(pollDelay(0, 100)).toBe(100_000);
    expect(pollDelay(0, 5)).toBe(POLL_FIRST_MS);
    expect(pollDelay(0, null)).toBe(POLL_FIRST_MS);
    // Still being made past its estimate (the server says 15 s): backing off.
    expect(pollDelay(1, 15)).toBe(30_000);
    expect(pollDelay(2, 15)).toBe(60_000);
    expect(pollDelay(3, 15)).toBe(POLL_MAX_MS);
    expect(pollDelay(9, 15)).toBe(POLL_MAX_MS);
    // A long estimate never waits past 2 min.
    expect(pollDelay(0, 900)).toBe(POLL_MAX_MS);
  });

  it("knows the soonest report being made, and when none is", () => {
    const reading = (eta: number | null) =>
      readCallReady({ id: ID, state: "reading", eta_s: eta });
    expect(soonestReading([])).toBeUndefined();
    expect(
      soonestReading([readCallReady({ id: ID, state: "ready" }), null]),
    ).toBeUndefined();
    expect(soonestReading([reading(200), reading(40), null])).toBe(40);
    expect(soonestReading([reading(null)])).toBeNull();
    expect(soonestReading([reading(null), reading(70)])).toBe(70);
  });
});
