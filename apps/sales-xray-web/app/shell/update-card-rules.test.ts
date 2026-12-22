import { expect, it, vi } from "vitest";
import type { UpdateNote, UpdateNotification } from "./updates-client";
import {
  EVENT_BANNER_MAX_AGE_MS,
  LEAD_BANNER_MAX_AGE_MS,
  eligibleEvents,
  eligibleUpdate,
} from "./update-card-rules";

const note: UpdateNote = {
  key: "fictional-note",
  version: 1,
  release_id: "fictional-release",
  date: "2026-10-09",
  title: "Fictional update",
  items: ["Updates follow your account"],
  major: true,
  draft: false,
  seen: false,
  published_at: null,
};
const event: UpdateNotification = {
  id: "fictional-event",
  kind: "analysis_paused",
  title: "Fictional analysis paused",
  body: "Check your saved call",
  href: "/analysis/calls",
  urgent: true,
  created_at: "2026-10-09T00:00:00Z",
  read: false,
};

it("selects the first unseen major note in API order and only unread urgent events", () => {
  expect(
    eligibleUpdate([
      { ...note, major: false },
      { ...note, seen: true },
      note,
      { ...note, key: "second" },
    ]),
  ).toBe(note);
  expect(
    eligibleUpdate([
      { ...note, major: false },
      { ...note, seen: true },
    ]),
  ).toBeUndefined();
  expect(
    eligibleEvents(
      [
        event,
        { ...event, read: true },
        { ...event, urgent: false },
        { ...event, kind: "updates" },
      ],
      Date.parse("2026-10-09T01:00:00Z"),
    ),
  ).toEqual([event]);
});
it("pops only lines from the last day; older unread ones wait in the bell (tester report 206)", () => {
  const made = Date.parse(event.created_at);
  expect(eligibleEvents([event], made + 60_000)).toEqual([event]);
  expect(eligibleEvents([event], made + EVENT_BANNER_MAX_AGE_MS)).toEqual([
    event,
  ]);
  // Two weeks on and still unread: no banner at the next app open.
  expect(eligibleEvents([event], made + 14 * EVENT_BANNER_MAX_AGE_MS)).toEqual(
    [],
  );
  // A time the app can't read never hides a line.
  const odd = { ...event, created_at: "not a time" };
  expect(eligibleEvents([odd], made + 14 * EVENT_BANNER_MAX_AGE_MS)).toEqual([
    odd,
  ]);
});
it.each(["lead_new", "lead_assigned"] as const)(
  "drops a lead in as new for half an hour; an older one waits in the bell (%s)",
  (kind) => {
    const made = Date.parse(event.created_at);
    const lead: UpdateNotification = {
      ...event,
      kind,
      title: "Fictional Lead is your lead now",
    };
    expect(eligibleEvents([lead], made + 60_000)).toEqual([lead]);
    expect(eligibleEvents([lead], made + LEAD_BANNER_MAX_AGE_MS)).toEqual([
      lead,
    ]);
    // The app opened after lunch: a lead from the morning is not new.
    expect(eligibleEvents([lead], made + LEAD_BANNER_MAX_AGE_MS + 1)).toEqual(
      [],
    );
    // Other news of the same hour still shows.
    expect(eligibleEvents([lead, event], made + 60 * 60_000)).toEqual([event]);
  },
);
it.each([
  ["lead_new", "Asha Fictional needs an owner"],
  ["lead_assigned", "Call this lead now"],
  ["lead_assigned", "Lead waiting for a first call"],
  ["lead_assigned", "Response target passed"],
] as const)(
  "still shows a lead that waits for someone, all day (%s: %s)",
  (kind, title) => {
    const made = Date.parse(event.created_at);
    const waits: UpdateNotification = { ...event, kind, title };
    expect(eligibleEvents([waits], made + 35 * 60_000)).toEqual([waits]);
    expect(eligibleEvents([waits], made + EVENT_BANNER_MAX_AGE_MS + 1)).toEqual(
      [],
    );
    // The lead itself is new for half an hour, as before.
    const came = { ...waits, title: "New lead: Asha Fictional" };
    expect(eligibleEvents([came], made + 35 * 60_000)).toEqual([]);
  },
);
it("allows one update card across reloads of the module in a browser session", async () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  vi.resetModules();
  const first = await import("./update-card-rules");
  expect(first.claimUpdateCard(storage)).toBe(true);
  expect(first.claimUpdateCard(storage)).toBe(false);
  vi.resetModules();
  expect((await import("./update-card-rules")).claimUpdateCard(storage)).toBe(
    false,
  );
});
it("prevents repeat cards in memory when browser storage throws", async () => {
  vi.resetModules();
  const rules = await import("./update-card-rules");
  const storage = {
    getItem: () => {
      throw new Error("storage disabled");
    },
    setItem: () => {
      throw new Error("storage disabled");
    },
  };
  expect(rules.claimUpdateCard(storage)).toBe(true);
  expect(rules.claimUpdateCard(null)).toBe(false);
});
