import { afterEach, expect, it, vi } from "vitest";
import {
  parseUpdates,
  parseNotifications,
  parseSeen,
  parseRead,
  readUpdates,
  readNotifications,
  markUpdatesSeen,
  markNotificationsRead,
  isRelativeUpdateHref,
  serverNow,
} from "./updates-client";

const note = {
  key: "seed-fictional",
  version: 1,
  release_id: "fictional-release",
  date: "2026-10-05",
  title: "Fictional update",
  items: ["Updates follow your account"],
  major: true,
  draft: false,
  seen: false,
  published_at: "2026-10-05T12:00:00Z",
};
const release = {
  id: "updates:fictional-release",
  kind: "updates",
  count: 1,
  title: "1 new update",
  href: null,
  urgent: false,
  created_at: "2026-10-05T12:00:00Z",
  read: false,
};
const event = {
  id: "fictional-event",
  kind: "report_ready",
  title: "Report ready",
  body: "Your fictional report is ready",
  href: "/analysis/calls/fictional",
  urgent: true,
  created_at: "2026-10-05T12:00:00Z",
  read: false,
};
afterEach(() => vi.unstubAllGlobals());

it("accepts the API note, release and event shapes without inventing state", () => {
  expect(parseUpdates({ updates: [note], unseen_count: 1 }).notes).toEqual([
    note,
  ]);
  expect(
    parseUpdates({
      updates: [{ ...note, draft: true, published_at: null }],
      unseen_count: 1,
    }).notes[0].draft,
  ).toBe(true);
  expect(
    parseNotifications({ notifications: [release, event], unread_count: 2 })
      .notifications,
  ).toEqual([release, event]);
});
it.each([
  null,
  [],
  {},
  { updates: null, unseen_count: 0 },
  { updates: [note], unseen_count: "1" },
  { updates: [note], unseen_count: -1 },
])("rejects malformed update lists: %j", (value) => {
  expect(() => parseUpdates(value)).toThrow();
});
it.each([
  { key: null },
  { version: 0 },
  { date: "yesterday" },
  { items: [] },
  { items: [1] },
  { major: "true" },
  { draft: null },
  { seen: "false" },
  { published_at: "yesterday" },
])("rejects malformed note fields: %j", (patch) => {
  expect(() =>
    parseUpdates({ updates: [{ ...note, ...patch }], unseen_count: 1 }),
  ).toThrow();
});
it.each([
  null,
  {},
  { notifications: {}, unread_count: 0 },
  { notifications: [], unread_count: 0.5 },
  { notifications: [{ ...release, count: "1" }], unread_count: 1 },
  { notifications: [{ ...event, body: null }], unread_count: 1 },
  { notifications: [{ ...event, href: null }], unread_count: 1 },
  { notifications: [{ ...event, href: 1 }], unread_count: 1 },
])("rejects malformed notification responses: %j", (value) => {
  expect(() => parseNotifications(value)).toThrow();
});
it.each([
  "https://example.test",
  "//example.test/path",
  "/\\example.test",
  "/path\n",
  "javascript:alert(1)",
  "relative/path",
  "/\t/example.test",
  "/\u0000/example.test",
])(
  "keeps unsafe destinations visible without a navigation link: %s",
  (href) => {
    expect(isRelativeUpdateHref(href)).toBe(false);
    expect(
      parseNotifications({
        notifications: [release, { ...event, href }],
        unread_count: 2,
      }),
    ).toEqual({
      notifications: [release, { ...event, href: null }],
      unread_count: 2,
    });
  },
);
it.each(["/", "/analysis/calls/fictional", "/my report?label=hello world"])(
  "preserves safe relative paths, including spaces: %s",
  (href) => {
    expect(isRelativeUpdateHref(href)).toBe(true);
    expect(
      parseNotifications({
        notifications: [{ ...event, href }],
        unread_count: 1,
      }).notifications[0].href,
    ).toBe(href);
  },
);
it.each([
  null,
  [],
  {},
  { unseen_count: -1 },
  { unseen_count: "0" },
  { unseen_count: Number.NaN },
])("rejects malformed seen receipts: %j", (value) =>
  expect(() => parseSeen(value)).toThrow(),
);
it.each([
  null,
  [],
  {},
  { unread_count: -1 },
  { unread_count: "0" },
  { unread_count: Infinity },
])("rejects malformed read receipts: %j", (value) =>
  expect(() => parseRead(value)).toThrow(),
);
it("uses exactly the four same-origin endpoints and validates each receipt", async () => {
  const fetcher = vi
    .fn()
    .mockImplementation((path: string) =>
      Promise.resolve(
        Response.json(
          path === "/v1/updates"
            ? { updates: [note], unseen_count: 1 }
            : path === "/v1/notifications"
              ? { notifications: [release], unread_count: 1 }
              : path === "/v1/updates/seen"
                ? { unseen_count: 0 }
                : { unread_count: 0 },
        ),
      ),
    );
  vi.stubGlobal("fetch", fetcher);
  await readUpdates();
  await readNotifications();
  await markUpdatesSeen([note.key]);
  await markNotificationsRead([event.id]);
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
    "/v1/updates",
    "/v1/notifications",
    "/v1/updates/seen",
    "/v1/notifications/read",
  ]);
  for (const [, init] of fetcher.mock.calls)
    expect(init).toMatchObject({
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    });
  expect(fetcher.mock.calls[2][1]).toMatchObject({
    method: "POST",
    body: JSON.stringify({ keys: [note.key] }),
  });
  expect(fetcher.mock.calls[3][1]).toMatchObject({
    method: "POST",
    body: JSON.stringify({ ids: [event.id] }),
  });
  fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(readUpdates()).rejects.toThrow("updates_request_failed:401");
  fetcher.mockResolvedValueOnce(Response.json({ unseen_count: "0" }));
  await expect(markUpdatesSeen([note.key])).rejects.toThrow(
    "invalid_seen_response",
  );
});

it("tells the time by the server's last answer, whatever the device's clock says", async () => {
  const answered = async (date: string | null) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { notifications: [], unread_count: 0 },
          date ? { headers: { date } } : undefined,
        ),
      ),
    );
    await readNotifications();
    return Math.round((Date.now() - serverNow()) / 60_000);
  };
  const minutes = (off: number) =>
    new Date(Date.now() + off * 60_000).toUTCString();
  // This device is two hours ahead of the server, then two behind it.
  expect(await answered(minutes(-120))).toBe(120);
  expect(await answered(minutes(120))).toBe(-120);
  // The same time, but for the seconds the answer took.
  expect(await answered(new Date(Date.now() - 5_000).toUTCString())).toBe(0);
  // An answer without a time: the device's own clock.
  expect(await answered(minutes(-120))).toBe(120);
  expect(await answered(null)).toBe(0);
});

// v0.93: "Fixed: <your report>" shows; a kind this app does not know is left out.
it("shows a solved report and leaves out a kind it does not know", async () => {
  const { parseNotifications } = await import("./updates-client");
  const base = {
    title: "Fixed: The switch needs an icon",
    body: "Thanks for telling us; it's in the latest update.",
    href: "/",
    urgent: false,
    created_at: "2026-10-26T04:30:00Z",
    read: false,
  };
  const parsed = parseNotifications({
    notifications: [
      { ...base, id: "a", kind: "bug_solved" },
      { ...base, id: "b", kind: "something_new" },
    ],
    unread_count: 2,
  });
  expect(parsed.notifications.map((item) => item.id)).toEqual(["a"]);
});

// 27 Oct 2026: "a lead is assigned" is one of the bell's lines (and pops when urgent).
it("shows a lead given to you", async () => {
  const { parseNotifications } = await import("./updates-client");
  const parsed = parseNotifications({
    notifications: [
      {
        id: "c",
        kind: "lead_assigned",
        title: "Neha Fictional is your lead now",
        body: "New from your website form.",
        href: "/leads",
        urgent: true,
        created_at: "2026-10-27T04:30:00Z",
        read: false,
      },
    ],
    unread_count: 1,
  });
  expect(parsed.notifications).toEqual([
    expect.objectContaining({ id: "c", kind: "lead_assigned" }),
  ]);
});

// Dipak's ask, 18 Dec 2026: the team hears the founder answered.
it("keeps a Founders Brain line with both its lines", () => {
  const brain = {
    ...event,
    id: "fictional-brain",
    kind: "founders_brain",
    title: "Founders Brain updated",
    body: "Dipak answered 3 questions\nExplain the price · Discounts and objections",
    href: "/ask-dipak?view=brain",
    urgent: false,
  };
  expect(
    parseNotifications({ notifications: [brain], unread_count: 1 })
      .notifications,
  ).toEqual([brain]);
});

it("keeps WhatsApp's answer about a message", () => {
  const answer = {
    ...event,
    id: "fictional-template",
    kind: "whatsapp_template",
    title: "WhatsApp refused “Offer”",
    body: "Open it to see why and send it again.",
    href: "/settings/apps/whatsapp/templates",
    urgent: false,
  };
  expect(
    parseNotifications({ notifications: [answer], unread_count: 1 })
      .notifications,
  ).toEqual([answer]);
});

it("keeps a payment's line, with what was bought", () => {
  const paid = {
    ...event,
    id: "fictional-payment",
    kind: "payment",
    title: "₹1,500 received",
    body: "Fictional Esha · Two lamps",
    href: "/leads#lead=0d5f3c1e-1111-4222-8333-444455556666&paid=1",
    urgent: true,
  };
  expect(
    parseNotifications({ notifications: [paid], unread_count: 1 })
      .notifications,
  ).toEqual([paid]);
});
