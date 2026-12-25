// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Outreach, "what the owner sent" (v1.95): made-up people and leads only.
const nav = vi.hoisted(() => ({
  search: "",
  replace: vi.fn(),
  push: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/outreach",
  useRouter: () => ({ replace: nav.replace, push: nav.push }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));
const api = vi.hoisted(() => ({ read: vi.fn(), senders: vi.fn() }));
vi.mock("./outreach-client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readOutreach: api.read,
  readSenders: api.senders,
}));
vi.mock("../leads/leads-client", async (original) => ({
  ...(await original<typeof import("../leads/leads-client")>()),
  readTeam: () =>
    Promise.resolve({
      reps: [{ person_id: "p2", name: "Rohan Fictional" }],
    }),
}));

import type { OutreachPage, TouchView } from "./outreach-client";
import { heroWords, OutreachView, periodOf, queryFrom } from "./outreach-view";
import { channelCounts, teamDay, whatWords, whenWords } from "./outreach-words";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const touch = (over: Partial<TouchView> = {}): TouchView => ({
  touch_id: "t1",
  lead_id: "l1",
  channel: "whatsapp",
  content_kind: "text",
  initiated: "outreach",
  sender_type: "person",
  by_name: "Anjali Fictional",
  person_id: "p1",
  sender_id: null,
  sender_label: null,
  automation: null,
  via: "cloud",
  provider: "meta_cloud",
  summary: "Sent the price list",
  template_name: null,
  attachment: null,
  status: "delivered",
  status_at: null,
  sent_at: "2026-11-21T05:30:00Z",
  counted: true,
  verdict: "ok",
  after_block: false,
  override_by_name: null,
  override_reason: null,
  replied_at: null,
  event_id: null,
  ...over,
});
const page = (over: Partial<OutreachPage> = {}): OutreachPage => ({
  filter: {
    view: "leads",
    by: null,
    channel: null,
    date_from: "2026-11-16",
    date_to: "2026-11-22",
    replied: "any",
    over: false,
    locked_to_self: false,
  },
  hero: {
    touches: 14,
    leads: 6,
    replied: 2,
    past_limit: 1,
    leads_added: null,
    period: "Last 7 days",
    words: "14 touches · 6 leads · 2 replied",
    sentence: "1 was sent past a limit.",
  },
  leads: [
    {
      lead_id: "l1",
      name: "Asha Fictional",
      added_by_person_id: "p1",
      added_by_name: "Anjali Fictional",
      added_at: "2026-11-20T05:00:00Z",
      touches: 2,
      last_touch_at: "2026-11-21T05:30:00Z",
      replied: true,
      received: [
        touch(),
        touch({
          touch_id: "t2",
          verdict: "warn",
          summary: "Followed up on the quote",
          replied_at: "2026-11-21T07:00:00Z",
        }),
      ],
    },
  ],
  touches: [],
  next_cursor: null,
  ...over,
});

let host: HTMLDivElement;
let root: Root;
/** The four figures: their name, number and whether they are the filter. */
const figures = () =>
  [
    ...host.querySelectorAll<HTMLButtonElement>('[aria-label="Show"] > button'),
  ].map((figure) => [
    figure.querySelector("span")?.textContent,
    figure.querySelector("strong")?.textContent,
    figure.getAttribute("aria-pressed"),
  ]);
const tap = (words: string) =>
  act(async () => {
    [...host.querySelectorAll("button")]
      .find((button) => button.textContent?.startsWith(words))!
      .click();
  });
const settle = () =>
  act(async () => {
    for (let n = 0; n < 6; n++) await Promise.resolve();
  });
beforeEach(() => {
  nav.search = "";
  nav.replace.mockReset();
  nav.push.mockReset();
  api.read.mockReset();
  api.senders.mockReset();
  api.senders.mockResolvedValue([]);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.history.replaceState(null, "");
});

it("reads the filter from the address and names the period pill", () => {
  const now = Date.parse("2026-11-22T06:00:00Z");
  const query = queryFrom(
    new URLSearchParams("view=touches&by=person:me&over=true&replied=no_reply"),
  );
  expect(query).toMatchObject({
    view: "touches",
    by: "person:me",
    over: true,
    replied: "no_reply",
  });
  expect(periodOf({}, now)).toBe("week");
  expect(periodOf({ from: teamDay(now), to: teamDay(now) }, now)).toBe("today");
  expect(periodOf({ from: teamDay(now, 29) }, now)).toBe("month");
  expect(periodOf({ from: "2026-10-01", to: "2026-10-05" }, now)).toBeNull();
});

it("says what was sent and when, in plain words", () => {
  const now = Date.parse("2026-11-22T06:00:00Z");
  expect(whenWords("2026-11-22T05:32:00Z", now)).toBe("Today 11:02\u00a0am");
  expect(whenWords("2026-11-21T12:40:00Z", now)).toBe("Yesterday 6:10\u00a0pm");
  expect(whatWords(touch({ summary: null, template_name: "price_list" }))).toBe(
    "Template: price_list",
  );
  expect(
    whatWords(touch({ summary: null, attachment: { name: "Quote.pdf" } })),
  ).toBe("Quote.pdf");
});

it("shows the period's figures and each lead with what it received", async () => {
  api.read.mockResolvedValue(page());
  await act(async () => root.render(<OutreachView />));
  await settle();
  expect(api.read).toHaveBeenCalledWith(
    expect.objectContaining({ view: "leads", by: null }),
    expect.anything(),
  );
  // Calls are counted here too, so the words say both.
  expect(host.querySelector("h2")?.textContent).toBe(
    "14 calls and messages · 6 leads · 2 replied",
  );
  expect(figures()).toEqual([
    ["Reached", "6", "true"],
    ["Replied", "2", "false"],
    ["No reply", "4", "false"],
    ["Past a limit", "1", "false"],
  ]);
  const lead = host.querySelector("details")!;
  expect(lead.textContent).toContain("Asha Fictional");
  expect(lead.textContent).toContain("Added by Anjali Fictional");
  // The seller's own photo stands before their name.
  expect(lead.querySelector('img[src="/v1/people/p1/photo"]')).not.toBeNull();
  expect(
    lead.querySelector('ol[aria-label="What Asha received"]')?.children,
  ).toHaveLength(2);
  expect(lead.textContent).toContain("Sent the price list");
  expect(lead.textContent).toContain("Past a limit");
  expect(lead.querySelector('a[href="/leads?lead=l1"]')).not.toBeNull();
  // The By choices: everyone, me, the team.
  const by = host.querySelector<HTMLSelectElement>('select[aria-label="By"]')!;
  expect([...by.options].map((option) => option.textContent)).toEqual([
    "Everyone",
    "Me",
    "Rohan Fictional",
  ]);
});

it("puts the filters in the address", async () => {
  api.read.mockResolvedValue(page());
  await act(async () => root.render(<OutreachView />));
  await settle();
  const today = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Today",
  )!;
  await act(async () => today.click());
  expect(nav.replace.mock.calls[0][0]).toMatch(
    /^\/outreach\?from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/,
  );
  const byMessage = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "By message",
  )!;
  await act(async () => byMessage.click());
  // The second tap keeps the first, even before the address has moved.
  expect(nav.replace.mock.calls[1][0]).toMatch(
    /^\/outreach\?view=touches&from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/,
  );
});

it("lists each message on By message, with a way to its lead", async () => {
  nav.search = "view=touches";
  api.read.mockResolvedValue(
    page({
      filter: { ...page().filter, view: "touches" },
      leads: [],
      touches: [
        touch({
          channel: "email",
          summary: "Sent the brochure",
          lead_name: "Asha Fictional",
        }),
      ],
    }),
  );
  await act(async () => root.render(<OutreachView />));
  await settle();
  expect(host.textContent).toContain("Sent the brochure");
  // The whole row opens the lead and says who received it.
  const row = host.querySelector<HTMLAnchorElement>(
    'a[href="/leads?lead=l1"]',
  )!;
  expect(row.textContent).toContain("Sent the brochure");
  expect(row.textContent).toContain("To Asha Fictional · by Anjali Fictional");
  expect(host.textContent).not.toContain("Open lead");
});

it("filters by a tap on a figure, and gives every lead back by a second", async () => {
  api.read.mockResolvedValue(page());
  await act(async () => root.render(<OutreachView />));
  await settle();
  await tap("Replied");
  expect(nav.replace.mock.calls[0][0]).toBe("/outreach?replied=replied");
  // The tapped figure answers at once.
  expect(figures()[1]).toEqual(["Replied", "2", "true"]);
  // It counts calls and messages, so it lists those.
  await tap("Past a limit");
  expect(nav.replace.mock.calls[1][0]).toBe("/outreach?view=touches&over=true");
  await tap("Past a limit");
  expect(nav.replace.mock.calls[2][0]).toBe("/outreach");
});

it("says No reply only of a lead that was sent something", async () => {
  const [lead] = page().leads;
  const quiet = { ...lead, replied: false };
  api.read.mockResolvedValue(
    page({
      leads: [
        { ...quiet, lead_id: "l2", name: "Ravi Sample" },
        {
          ...quiet,
          lead_id: "l3",
          name: "Meera Sample",
          touches: 0,
          last_touch_at: null,
          received: [],
        },
      ],
    }),
  );
  await act(async () => root.render(<OutreachView />));
  await settle();
  const [sent, added] = host.querySelectorAll("summary");
  expect(sent.textContent).toContain("No reply");
  expect(added.textContent).toContain("Not yet");
  expect(added.textContent).not.toContain("No reply");
});

it("opens the leads a figure counts, also from By message", async () => {
  nav.search = "view=touches";
  api.read.mockResolvedValue(page());
  await act(async () => root.render(<OutreachView />));
  await settle();
  await tap("No reply");
  expect(nav.replace.mock.calls[0][0]).toBe("/outreach?replied=no_reply");
});

it("comes back from a lead to its row", async () => {
  const [lead] = page().leads;
  api.read.mockResolvedValue(
    page({ leads: [lead, { ...lead, lead_id: "l2", name: "Ravi Sample" }] }),
  );
  const seen: (string | undefined)[] = [];
  const shown = vi
    .spyOn(HTMLElement.prototype, "scrollIntoView")
    .mockImplementation(function (this: HTMLElement) {
      seen.push(this.dataset.leftRow);
    });
  const open = async () => {
    await act(async () => root.render(<OutreachView />));
    await settle();
  };
  await open();
  expect(seen).toEqual([]);
  await act(async () =>
    host.querySelector<HTMLAnchorElement>('a[href="/leads?lead=l2"]')!.click(),
  );
  await act(async () => root.unmount());
  root = createRoot(host);
  await open();
  expect(seen).toEqual(["l2"]);
  shown.mockRestore();
});

it("keeps the period's figures while one of them is the filter", async () => {
  nav.search = "replied=replied";
  // The list answers for the filter; the figures are read without it.
  api.read.mockImplementation((query: { replied?: string; limit?: number }) =>
    Promise.resolve(
      query.limit === 1
        ? page()
        : page({
            filter: { ...page().filter, replied: "replied" },
            hero: { ...page().hero, touches: 3, leads: 2, replied: 2 },
          }),
    ),
  );
  await act(async () => root.render(<OutreachView />));
  await settle();
  expect(figures()).toEqual([
    ["Reached", "6", "false"],
    ["Replied", "2", "true"],
    ["No reply", "4", "false"],
    ["Past a limit", "1", "false"],
  ]);
  await tap("Replied");
  expect(nav.replace.mock.calls[0][0]).toBe("/outreach");
});

it("opens the lead so that its Back returns here", async () => {
  api.read.mockResolvedValue(page());
  await act(async () => root.render(<OutreachView />));
  await settle();
  const handed: unknown[] = [];
  const listen = (event: Event) => handed.push((event as CustomEvent).detail);
  window.addEventListener("sx:lead-added", listen);
  const link = host.querySelector<HTMLAnchorElement>(
    'a[href="/leads?lead=l1"]',
  )!;
  await act(async () => link.click());
  window.removeEventListener("sx:lead-added", listen);
  expect(nav.push).toHaveBeenCalledWith("/leads");
  expect(handed).toEqual([
    expect.objectContaining({ leadId: "l1", back: true }),
  ]);
});

it("offers one next step when nothing matches", async () => {
  nav.search = "replied=replied";
  api.read.mockResolvedValue(page({ leads: [] }));
  await act(async () => root.render(<OutreachView />));
  await settle();
  expect(host.textContent).toContain("Nothing matches");
  await tap("Clear filters");
  expect(nav.replace.mock.calls[0][0]).toBe("/outreach");
});

it("says how a call went, and how often a lead was reached on each channel", () => {
  const call = (over: Partial<TouchView>) =>
    touch({ channel: "call", summary: null, ...over });
  expect(whatWords(call({ call: { outcome: "not_connected" } }))).toBe(
    "Did not pick",
  );
  expect(
    whatWords(call({ call: { outcome: "connected", duration_seconds: 86 } })),
  ).toBe("Talked 1 min 26 sec");
  expect(
    channelCounts({ touches: 3, received: [touch(), call({}), call({})] }),
  ).toEqual([
    { channel: "call", count: 2 },
    { channel: "whatsapp", count: 1 },
  ]);
  // Fewer lines than the count: only the total is true.
  expect(channelCounts({ touches: 30, received: [touch()] })).toBeNull();
});

it("locks a seller's By to themselves", async () => {
  api.read.mockResolvedValue(
    page({
      filter: { ...page().filter, by: "person:me", locked_to_self: true },
    }),
  );
  await act(async () => root.render(<OutreachView />));
  await settle();
  expect(host.querySelector('select[aria-label="By"]')).toBeNull();
  expect(host.textContent).toContain("By: You");
  expect(api.senders).not.toHaveBeenCalled();
});

it("says plainly when nothing was sent", async () => {
  api.read.mockResolvedValue(page({ leads: [] }));
  await act(async () => root.render(<OutreachView />));
  await settle();
  expect(host.textContent).toContain("Nothing sent in this period");
});

it("counts one of each in the singular, and gives a call no Sent chip", async () => {
  expect(heroWords({ ...page().hero, touches: 1, leads: 1, replied: 0 })).toBe(
    "1 call or message · 1 lead · 0 replied",
  );
  nav.search = "view=touches";
  api.read.mockResolvedValue(
    page({
      filter: { ...page().filter, view: "touches" },
      leads: [],
      touches: [
        touch({
          channel: "call",
          content_kind: "call",
          summary: "Call, 4 min",
          status: "sent",
          lead_name: "Asha Fictional",
        }),
      ],
    }),
  );
  await act(async () => root.render(<OutreachView />));
  await settle();
  expect(host.textContent).toContain("Call, 4 min");
  expect(host.textContent).not.toContain("Sent");
});
