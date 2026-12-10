import { beforeEach, expect, it } from "vitest";

import type { CallReady } from "./ready-state";
import {
  forgetStrip,
  lastNoted,
  noteCalls,
  openedStrip,
  pickStrip,
  READY_LINE_MS,
  stripName,
  stripShare,
  type StripCall,
} from "./ready-strip";

const NOW = Date.parse("2026-10-03T12:00:00Z");
const MIN = 60_000;
const id = (n: number) => `00000000-0000-4000-8000-0000000009${50 + n}`;
const reading = (n: number, eta = 100): CallReady => ({
  id: id(n),
  state: "reading",
  etaSeconds: eta,
});
const ready = (n: number): CallReady => ({
  id: id(n),
  state: "ready",
  etaSeconds: null,
});
const call = (
  n: number,
  minutesAgo: number,
  report: CallReady | null,
  extra: Partial<StripCall> = {},
): StripCall => ({
  id: id(n),
  name: `Lead ${n}`,
  createdMs: NOW - minutesAgo * MIN,
  durationSeconds: 548,
  owner: null,
  report,
  ...extra,
});

beforeEach(() => forgetStrip());

it("is about the newest of your calls whose report is being made", () => {
  const calls = [
    call(0, 1, { id: id(0), state: "short", etaSeconds: null }),
    call(1, 3, reading(1, 100)),
    call(2, 9, reading(2, 30)),
  ];
  expect(pickStrip(calls, NOW)).toEqual({ call: calls[1], kind: "reading" });
  expect(stripName(calls[1])).toBe("Lead 1's report");
  expect(stripName({ name: null })).toBe("Your call's report");
});

it("never names a teammate's call, nor one with no report state", () => {
  expect(
    pickStrip(
      [
        call(0, 1, reading(0), { owner: "Rahul Example" }),
        call(1, 2, null),
        call(2, 3, { id: id(2), state: "none", etaSeconds: null }),
      ],
      NOW,
    ),
  ).toBeNull();
});

it("switches from being made to ready, and stays 10 minutes", () => {
  noteCalls([call(1, 30, reading(1))], NOW);
  expect(pickStrip([call(1, 30, reading(1))], NOW)?.kind).toBe("reading");
  // The next read: ready. The call is 30 min old, but this page saw it turn.
  const later = NOW + 2 * MIN;
  noteCalls([call(1, 30, ready(1))], later);
  expect(lastNoted()).toBe(later);
  expect(pickStrip([call(1, 30, ready(1))], later)).toEqual({
    call: call(1, 30, ready(1)),
    kind: "ready",
  });
  expect(
    pickStrip([call(1, 30, ready(1))], later + READY_LINE_MS - 1)?.kind,
  ).toBe("ready");
  expect(pickStrip([call(1, 30, ready(1))], later + READY_LINE_MS)).toBeNull();
});

it("shows a fresh ready call this page never saw being made, until opened", () => {
  const fresh = call(1, 4, ready(1));
  expect(pickStrip([fresh], NOW)?.kind).toBe("ready");
  // An older ready call is just a row.
  expect(pickStrip([call(2, 11, ready(2))], NOW)).toBeNull();
  // Open: it doesn't come back.
  openedStrip(fresh.id);
  expect(pickStrip([fresh], NOW)).toBeNull();
});

it("draws how far along the report is as a share", () => {
  // Uploaded 2 min ago, about 2 min left: half way.
  expect(stripShare(call(1, 2, reading(1, 120)), NOW)).toBeCloseTo(0.5);
  expect(stripShare(call(1, 2, { ...reading(1), etaSeconds: null }), NOW)).toBe(
    0,
  );
});
