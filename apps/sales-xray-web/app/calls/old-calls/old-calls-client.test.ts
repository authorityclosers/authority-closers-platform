import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Find my old calls asks the phone for the recording of every connected lead call without one, made or answered.
const phone = vi.hoisted(() => ({
  asked: [] as Array<{
    calls: Array<{ eventId: string; number: string; seconds: number }>;
  }>,
}));
vi.mock("../../leads/native-phone", async (original) => ({
  ...(await original<typeof import("../../leads/native-phone")>()),
  inPhoneApp: () => true,
  callLogSyncNow: async () => null,
  findOldRecordings: async (ask: (typeof phone.asked)[number]) => {
    phone.asked.push(ask);
    return {
      access: "ok",
      scanned: 9,
      items: ask.calls.map(({ eventId }) => ({
        eventId,
        fit: "number",
        recording: {
          source: `media:${eventId}`,
          name: `${eventId}.m4a`,
          size: 1_000,
          durationMs: 60_000,
          ext: "m4a",
          mime: "audio/mp4",
          supported: true,
        },
      })),
      unmatched: [],
    };
  },
}));
vi.mock("../../leads/leads-client", async (original) => ({
  ...(await original<typeof import("../../leads/leads-client")>()),
  readLead: async (id: string) => ({ id, phone: "+12025550123" }),
}));

import { scanOldCalls } from "./old-calls-client";

const call = (event: string, lead: string, at: string) => ({
  event_id: event,
  lead_id: lead,
  lead_name: "Asha Fictional",
  at,
  seconds: 60,
  refused: false,
});
/** What the server answers for 21 Nov; every other day has nothing. */
let day: Record<string, unknown>;

beforeEach(() => {
  phone.asked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json({
        schema: "sales-xray-missing-recordings/1",
        calls: 0,
        tried: 0,
        latest_at: null,
        items: [],
        ...(String(url).endsWith("/missing/2026-11-21") ? day : {}),
      }),
    ),
  );
});
afterEach(() => vi.unstubAllGlobals());

const look = async () => {
  const seen = await scanOldCalls(undefined, new Date("2026-11-21T10:00:00Z"));
  if (!("scan" in seen)) throw new Error(seen.error);
  return seen.scan;
};

it("looks for the recordings of the calls answered as well as the ones made", async () => {
  day = {
    calls: 1,
    tried: 4,
    items: [call("made", "l1", "2026-11-21T06:00:00Z")],
    incoming: 1,
    incoming_items: [call("answered", "l2", "2026-11-21T07:00:00Z")],
  };
  const scan = await look();
  expect(phone.asked[0].calls.map((each) => each.eventId)).toEqual([
    "answered",
    "made",
  ]);
  expect(phone.asked[0].calls[0]).toMatchObject({
    number: "+12025550123",
    seconds: 60,
  });
  expect(scan.missing).toBe(2);
  expect(scan.calls.map((each) => each.eventId)).toEqual(["answered", "made"]);
});

it("works with an answer that lists only the calls made", async () => {
  day = {
    calls: 1,
    tried: 4,
    items: [call("made", "l1", "2026-11-21T06:00:00Z")],
  };
  expect((await look()).calls.map((each) => each.eventId)).toEqual(["made"]);
});
