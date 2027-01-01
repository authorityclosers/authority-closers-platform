import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { StageView } from "./journey/journey-client";
import { LeadPageFrame, lightRow } from "./lead-page-frame";
import { LeadCard, LogThis } from "./lead-sheet";
import type { Desk, LeadDetail } from "./leads-client";
import { MessageSetup } from "./message-context";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// What the corner notices said, for the taps that only answer with one.
const told = vi.hoisted(
  () =>
    [] as {
      title: string;
      action?: { label: string; run?: () => void };
    }[],
);
vi.mock("../notice-center", async (original) => ({
  ...(await original<typeof import("../notice-center")>()),
  notify: (notice: (typeof told)[number]) => void told.push(notice),
}));

vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));

// The lead page's states (P5, spec §5): a closed lead, a viewer, no phone;
// and the row lit for a second back on the list (spec §3).
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) =>
    window.setTimeout(() => run(0), 0),
  );
  vi.stubGlobal("fetch", () => new Promise(() => undefined));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const stage = (key: string, label: string, kind: string): StageView =>
  ({
    key,
    label,
    kind,
    kindWords: "",
    milestone: "",
    meaning: "",
    archived: false,
    origin: "stock",
    leads: 0,
  }) as StageView;

const STAGES = [
  stage("new", "New Lead", "new"),
  stage("follow", "Follow-up", "follow_up"),
  stage("keen", "Interested", "interested"),
  stage("won", "Won", "won"),
  stage("lost", "Lost", "lost"),
];

const move = (step: string, label: string, kind: string, group: string) => ({
  step,
  label,
  kind,
  group,
  action: group === "active" ? "move" : "close",
  needs: [],
  asks: [],
  reasons: [],
});

const base: LeadDetail = {
  lead: {
    lead_id: "44444444-4444-4444-8444-444444444444",
    revision: 1,
    name: "Shrikant Fictional Patil",
    company: null,
    city: "Pune",
    language: null,
    interest: "Sales training",
    phone_last4: "3210",
    stage: "follow_up",
    stage_label: "Follow-up",
    source: "manual",
    source_label: "Added by hand",
    owner_person_id: null,
    owner_name: null,
    why: "",
    why_kind: "open",
    next_action_at: null,
    created_at: "2026-11-01T04:00:00Z",
    attempts: 0,
    calls: 0,
    last_result: null,
    last_result_label: null,
    test_data: true,
  },
  phone: "+919876543210",
  email: null,
  owner_reason: null,
  next_action_note: null,
  fields: [],
  source_fields: [],
  events: [],
  can_edit: true,
  can_assign: false,
  reps: [],
  call_mode: "phone",
  moves: [
    move("keen", "Interested", "interested", "active"),
    move("lost", "Lost", "lost", "lost"),
  ],
} as unknown as LeadDetail;

async function show(detail: LeadDetail) {
  await act(async () =>
    root.render(
      <LeadCard
        detail={detail}
        stages={STAGES}
        me={null}
        onChanged={() => undefined}
        outcome={null}
      />,
    ),
  );
}

const buttons = () => [...host.querySelectorAll<HTMLButtonElement>("button")];
const named = (text: string) =>
  [...host.querySelectorAll<HTMLElement>("a, button")].find(
    (item) => item.textContent?.trim() === text,
  );
// The band says the number under its words (Leads part 06).
const band = (text: string) =>
  [...host.querySelectorAll<HTMLElement>("a[data-sx-call]")].find((item) =>
    item.textContent?.trim().startsWith(text),
  );

it("calls an open lead by first name, the stage a strip it can move along", async () => {
  await show(base);
  expect(band("Call Shrikant")).toBeTruthy();
  const strip = host.querySelector('ol[aria-label="Stage"]');
  expect(strip?.querySelector('[aria-current="step"]')?.textContent).toBe(
    "Follow-up",
  );
  // Lost is never a step: it is under Change and in More.
  expect(strip?.textContent).not.toContain("Lost");
  expect(
    strip?.querySelector('button[aria-label="Move to Interested"]'),
  ).not.toBeNull();
});

// Shivam's review, 17 Nov 2026: the stage on top, a tap from changing it;
// The owner's review, 17 Nov 2026: More keeps its old options too ("junk
// mark ... caamgalam vaattatam").
it("puts the lead's stage on top with Change, and keeps Move stage and Close as lost in More", async () => {
  await show(base);
  const change = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Change stage: Follow-up"]',
  );
  expect(change).not.toBeNull();
  // The stage row comes before the strip, in the page's head.
  const strip = host.querySelector('ol[aria-label="Stage"]')!;
  expect(
    change!.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(change!.closest("section")?.textContent).toContain("StageFollow-up");
  // The sliding strip is reached by keyboard (axe scrollable-region-focusable).
  expect(strip.getAttribute("tabindex")).toBe("0");
  const more = buttons().find(
    (button) =>
      button.getAttribute("aria-label") === `More for ${base.lead.name}`,
  )!;
  await act(async () => more.click());
  const sheet = [...document.querySelectorAll("dialog")].find(
    (dialog) => dialog.open,
  );
  const items = [...(sheet?.querySelectorAll("li") ?? [])].map((item) =>
    item.textContent?.trim(),
  );
  expect(items).toContain("Move stage");
  expect(items).toContain("Close as lost / junk");
  expect(items).toContain("Ask Dipak about Shrikant");
});

it("says when Meta made a Meta lead at the top, not the source twice", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-17T06:00:00Z"));
  await show({
    ...base,
    lead: {
      ...base.lead,
      source: "meta",
      source_label: "Meta · Wise Fictional",
      received_at: "2026-11-16T05:12:00Z",
      created_at: "2026-11-16T05:12:09Z",
    },
  } as LeadDetail);
  const line = host.querySelector("[data-meta-time]");
  // 05:12 UTC is 10:42 in India.
  expect(line?.textContent).toMatch(/^Meta ad · 16 Nov, \d{1,2}:12 (am|pm)$/);
  // The phone head (live bench, 12 Dec 2026) keeps the Meta time in its fact
  // row under the name, with the place line beside it, and says the source once.
  const head = host.querySelector("[data-lead-head]");
  expect(line?.closest("[data-lead-head]")).toBe(head);
  expect(head?.querySelector("h2")?.textContent).toBe(base.lead.name);
  expect(head?.textContent).toContain("Pune · Inbound");
  expect(
    head?.textContent?.split("Wise Fictional").length ?? 0,
  ).toBeLessThanOrEqual(2);
});

it("shows a closed lead's state on top, no follow-up, and Call again", async () => {
  await show({
    ...base,
    lead: { ...base.lead, stage: "won", stage_label: "Won", group: "won" },
  });
  expect(host.querySelector('ol[aria-label="Stage"]')).toBeNull();
  expect(host.textContent).toContain("Won");
  expect(host.textContent).not.toContain("Follow-up ·");
  expect(band("Call again")).toBeTruthy();
});

it("gives a viewer no Note, Follow-up or stage taps, and More only Ask Dipak and Copy link", async () => {
  await show({ ...base, can_edit: false, moves: [] });
  const row = host.querySelector('[data-sx-equal="lead actions"]');
  const words = [...(row?.children ?? [])].map((item) => item.textContent);
  expect(words).toEqual(["WhatsApp", "More"]);
  expect(host.querySelector('ol[aria-label="Stage"] button')).toBeNull();
  const more = buttons().find(
    (button) =>
      button.getAttribute("aria-label") === `More for ${base.lead.name}`,
  )!;
  await act(async () => more.click());
  const sheet = [...document.querySelectorAll("dialog")].find(
    (dialog) => dialog.open,
  );
  expect(
    [...(sheet?.querySelectorAll("li") ?? [])].map((item) =>
      item.textContent?.trim(),
    ),
  ).toEqual(["Ask Dipak about Shrikant", "Copy link"]);
});

it("answers Upload recording on a lead with no call: log the call first", async () => {
  const log = vi.fn();
  const open = async (detail: LeadDetail) => {
    await act(async () =>
      root.render(
        <LeadCard
          detail={detail}
          stages={STAGES}
          me={{ person_id: "p1" } as unknown as Desk["me"]}
          onChanged={() => undefined}
          outcome={<LogThis hint={null} onOpen={log} />}
        />,
      ),
    );
    await act(async () =>
      buttons()
        .find(
          (button) =>
            button.getAttribute("aria-label") === `More for ${base.lead.name}`,
        )!
        .click(),
    );
    return [...document.querySelectorAll("dialog button")].find(
      (button) => button.textContent?.trim() === "Upload recording",
    ) as HTMLButtonElement;
  };
  const item = await open(base);
  expect(item.getAttribute("aria-disabled")).toBe("true");
  await act(async () => item.click());
  expect(told.at(-1)?.title).toBe("Recording: log its call first");
  const action = told.at(-1)?.action;
  expect(action?.label).toBe("Log a call");
  vi.useFakeTimers();
  await act(async () => {
    action?.run?.();
    vi.runAllTimers();
  });
  vi.useRealTimers();
  expect(log).toHaveBeenCalledOnce();
  // With a call on the lead it goes to the recording's place, as before.
  told.length = 0;
  const ready = await open({
    ...base,
    lead: { ...base.lead, calls: 1 },
  });
  expect(ready.hasAttribute("aria-disabled")).toBe(false);
  await act(async () => ready.click());
  expect(told).toEqual([]);
});

it("puts Add a number in the Call's place when there is no number", async () => {
  await show({ ...base, phone: null });
  expect(named("Add a number")).toBeTruthy();
  expect(named("Call Shrikant")).toBeUndefined();
  const whatsapp = buttons().find((button) =>
    button.textContent?.includes("WhatsApp"),
  );
  expect(whatsapp?.getAttribute("aria-disabled")).toBe("true");
});

it("keeps everything under the page out of reach, its top bars too, never the tab bar", async () => {
  const shell = document.createElement("div");
  shell.setAttribute("data-shell-content", "");
  const bar = document.createElement("header");
  bar.append(document.createElement("button"));
  const main = document.createElement("main");
  main.id = "main-content";
  shell.append(bar, main);
  const tabs = document.createElement("nav");
  document.body.append(shell, tabs);
  const frame = (open: boolean) => (
    <LeadPageFrame open={open} label="Shrikant" onClose={() => undefined}>
      <p>The lead</p>
    </LeadPageFrame>
  );
  await act(async () => root.render(frame(true)));
  expect(shell.hasAttribute("inert")).toBe(true);
  expect(tabs.hasAttribute("inert")).toBe(false);
  // Not drawn while covered, so its moves aren't counted as the page jumping
  // (QA robot aeb37673); drawn again as the page goes.
  expect(shell.style.visibility).toBe("hidden");
  await act(async () => root.render(frame(false)));
  expect(shell.hasAttribute("inert")).toBe(false);
  expect(shell.style.visibility).toBe("");
  shell.remove();
  tabs.remove();
});

it("lights the lead's row for a second back on the list, a positioned row only", () => {
  vi.useFakeTimers();
  const list = document.createElement("ul");
  const row = document.createElement("li");
  row.setAttribute("data-lead-row", "");
  row.style.position = "relative";
  const open = document.createElement("button");
  row.append(open);
  list.append(row);
  document.body.append(list);
  const before = row.classList.length;
  lightRow(open);
  expect(row.classList.length).toBe(before + 1);
  vi.advanceTimersByTime(1000);
  expect(row.classList.length).toBe(before);
  // A tap that focused nothing: the lead's row, found by its key.
  row.setAttribute("data-row-key", "lead-7");
  expect(lightRow(document.body, "lead-7")).toBe(row);
  expect(row.classList.length).toBe(before + 1);
  vi.advanceTimersByTime(1000);
  expect(lightRow(document.body, "another-lead")).toBeNull();
  expect(row.classList.length).toBe(before);
  // A row that isn't positioned would light its whole list: not lit.
  row.style.position = "static";
  lightRow(open);
  expect(row.classList.length).toBe(before);
  list.remove();
});

// v1.93 (round-2 board 3, option C): Give to a colleague in sight, in the row,
// only where the server says this seller may; a late follow-up in one short line.
it("puts Give lead in the row only where the seller may give it", async () => {
  const words = () =>
    [
      ...(host.querySelector('[data-sx-equal="lead actions"]')?.children ?? []),
    ].map((item) => item.textContent);
  await show(base);
  expect(words()).toEqual(["WhatsApp", "Note", "Follow-up", "More"]);
  await show({
    ...base,
    can_give: true,
    reps: [
      {
        person_id: "55555555-5555-4555-8555-555555555555",
        name: "Rohan Fictional",
        open_leads: 3,
        available: true,
      },
    ],
  } as unknown as LeadDetail);
  expect(words()).toEqual([
    "WhatsApp",
    "Note",
    "Follow-up",
    "Give lead",
    "More",
  ]);
  expect(
    host
      .querySelector('[data-sx-equal="lead actions"]')
      ?.hasAttribute("data-five"),
  ).toBe(true);
});

it("says a late follow-up as Late · its time", async () => {
  await show({
    ...base,
    lead: {
      ...base.lead,
      next_action_at: new Date(Date.now() - 26 * 3600e3).toISOString(),
    },
  });
  const late = host.querySelector("[data-late]");
  expect(late?.textContent).toMatch(/^Late · /);
  expect(late?.textContent).not.toContain("was due");
});

// PR #662 review (v1.94): on a phone the lead scrolls the window, so the list
// under it takes no height while the lead is open (a long list left a blank
// stretch past a short lead), and its scroll comes back on close.
it("takes the list out of the page's height on a phone and gives its scroll back", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width: 599.98px"),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  const shell = document.createElement("div");
  shell.setAttribute("data-shell-content", "");
  const list = document.createElement("div");
  shell.append(list);
  document.body.append(shell);
  list.scrollTop = 640;
  const frame = (open: boolean) => (
    <LeadPageFrame open={open} label="Shrikant" onClose={() => undefined}>
      <p>Lead</p>
    </LeadPageFrame>
  );
  await act(async () => root.render(frame(true)));
  expect(shell.style.height).toBe("0px");
  expect(shell.style.overflow).toBe("hidden");
  expect(shell.style.visibility).toBe("hidden");
  list.scrollTop = 0;
  await act(async () => root.render(frame(false)));
  expect(shell.style.height).toBe("");
  expect(shell.style.overflow).toBe("");
  expect(shell.style.visibility).toBe("");
  expect(list.scrollTop).toBe(640);
  shell.remove();
});

it("keeps the live response countdown and overdue time in the lead header", async () => {
  vi.useFakeTimers();
  const now = new Date("2026-12-04T06:00:00Z");
  vi.setSystemTime(now);
  const detail = {
    ...base,
    lead: {
      ...base.lead,
      sla: {
        started_at: now.toISOString(),
        computed_at: now.toISOString(),
        elapsed_minutes: 2,
        target_minutes: 5,
        paused: false,
      },
    },
  };
  await show(detail);
  const header = host.querySelector(
    'section[aria-label="Shrikant Fictional Patil"]',
  );
  expect(header?.textContent).toContain("Call in 3m");
  await act(async () => vi.advanceTimersByTime(4 * 60_000));
  expect(header?.textContent).toContain("Late to call · overdue 1m");
  await show({ ...detail, lead: { ...detail.lead, sla: null } });
  expect(header?.textContent).not.toContain("Late to call");
});

// The ready message on top: sorry for a time that passed, never to someone who
// only sent their enquiry again (that alone makes the lead due at once).
it.each([
  ["a time set with them has passed", "stage", "Sorry, I missed our time."],
  ["they only asked again", "repeat", "Thanks for your enquiry."],
])("opens WhatsApp with the right words when %s", async (_, kind, words) => {
  const due = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const event = (of: string, at: string) => ({
    kind: of,
    at,
    actor_name: null,
  });
  const detail = {
    ...base,
    lead: { ...base.lead, why_kind: "due", next_action_at: due },
    events: [
      event(kind, kind === "repeat" ? due : "2026-11-02T04:00:00Z"),
      event("captured", "2026-11-01T04:00:00Z"),
    ],
  } as unknown as LeadDetail;
  await act(async () =>
    root.render(
      <MessageSetup.Provider
        value={{
          templates: [
            {
              key: "intro",
              label: "Introduction",
              text: "Thanks for your enquiry.",
            },
            {
              key: "missed_follow_up",
              label: "Sorry I'm late",
              text: "Sorry, I missed our time.",
            },
          ],
          myName: "Ravi",
          org: "Example Co",
        }}
      >
        <LeadCard
          detail={detail}
          stages={STAGES}
          me={null}
          onChanged={() => undefined}
          outcome={null}
        />
      </MessageSetup.Provider>,
    ),
  );
  const whatsapp = buttons().find((button) =>
    button.textContent?.includes("WhatsApp"),
  )!;
  await act(async () => whatsapp.click());
  const message = [...document.querySelectorAll("label")].find((label) =>
    label.textContent?.startsWith("Your message"),
  );
  expect(message?.querySelector("textarea")?.value).toBe(words);
  // Both stay in the list, one tap away.
  expect(
    document.querySelectorAll('[aria-label="Ready messages"] button'),
  ).toHaveLength(2);
});

// 23 Dec 2026: the first screen answers who, what they want, what now.
const talkedTo = {
  ...base,
  next_action_note: "Send the price list to Shrikant Fictional Patil",
  lead: {
    ...base.lead,
    calls: 1,
    attempts: 1,
    connected_calls: 1,
    last_activity_at: "2026-11-16T06:00:00Z",
    next_action_at: "2026-11-16T09:00:00Z",
    owner_name: "Asha Fictional",
  },
  events: [
    {
      kind: "result",
      at: "2026-11-16T06:05:00Z",
      connected: true,
      stage_label: "Follow-up",
      note: "Asked for the price list",
      actor_name: "Asha Fictional",
    },
    {
      kind: "call",
      at: "2026-11-16T06:00:00Z",
      connected: true,
      via: "phone",
      duration_seconds: 240,
      actor_name: "Asha Fictional",
    },
  ],
} as unknown as LeadDetail;

it("says what they want, what was promised and how the last call went, in the head", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-17T06:00:00Z"));
  await show(talkedTo);
  const head = host.querySelector("[data-lead-head]")!;
  const wants = head.querySelector("[data-lead-wants]")!;
  expect(wants.querySelector("strong")?.textContent).toBe("Sales training");
  const late = head.querySelector("[data-late]")!;
  expect(late.textContent).toContain("Late");
  expect(late.textContent).toContain("Send the price list");
  // The lead's own name is not said again on its own page.
  expect(late.textContent).not.toContain("Shrikant");
  expect(head.textContent).toContain("Talked 4 min · Asked for the price list");
  // In reading order: the want, the promise, the last call, the stage.
  const order = [
    wants,
    late,
    head.querySelector('[data-sx-feature="outreach_line"]')!,
    head.querySelector('ol[aria-label="Stage"]')!,
  ];
  for (const [index, item] of order.entries())
    if (index)
      expect(
        order[index - 1].compareDocumentPosition(item) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
});

it("folds the details away on a phone and opens them to edit a row", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  await show(talkedTo);
  const fold = (name: string) =>
    host.querySelector<HTMLButtonElement>(
      `section[aria-label="${name}"] > h3 > button`,
    )!;
  expect(fold("Conversation").getAttribute("aria-expanded")).toBe("true");
  expect(fold("Details").getAttribute("aria-expanded")).toBe("false");
  expect(fold("People").getAttribute("aria-expanded")).toBe("false");
  // Everything the page had is still on it, inside its group.
  const details = host.querySelector('section[aria-label="Details"]')!;
  expect(details.textContent).toContain("Copy link");
  expect(details.querySelector('section[aria-label="Timeline"]')).toBeTruthy();
  expect(
    host.querySelector('section[aria-label="People"] [aria-label="Owner"]'),
  ).toBeTruthy();
  const pencil = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Edit Phone"]',
  )!;
  await act(async () => pencil.click());
  expect(fold("Details").getAttribute("aria-expanded")).toBe("true");
  const field = details.querySelector<HTMLInputElement>("input")!;
  expect(field.value).toContain("9876543210");
  expect(document.activeElement).toBe(field);
  vi.unstubAllGlobals();
});

it("opens the whole path from the slim one", async () => {
  await show(base);
  const track = host.querySelector<HTMLButtonElement>(
    '[data-sx-feature="lead_stage_path"]',
  )!;
  expect(track.getAttribute("aria-label")).toBe("Step 2 of 4: show the path");
  await act(async () => track.click());
  expect(track.getAttribute("aria-expanded")).toBe("true");
  expect(
    host.querySelector('ol[aria-label="Stage"]')?.parentElement?.dataset.open,
  ).toBe("");
});

it("says real lead or test in the lead's own menu, only when that is offered", async () => {
  const slot = document.createElement("div");
  document.body.append(slot);
  const press = vi.fn();
  const open = async (
    testLead: { words: string; press: () => void } | null,
  ) => {
    await act(async () =>
      root.render(
        <LeadCard
          detail={base}
          stages={STAGES}
          me={null}
          onChanged={() => undefined}
          outcome={null}
          menuSlot={slot}
          testLead={testLead}
        />,
      ),
    );
    await act(async () => slot.querySelector("button")!.click());
    return [...document.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("This is a real lead"),
    );
  };
  expect(await open(null)).toBeUndefined();
  const button = await open({ words: "This is a real lead", press });
  await act(async () => button!.click());
  await act(async () => new Promise((done) => setTimeout(done, 20)));
  expect(press).toHaveBeenCalledTimes(1);
  slot.remove();
});

const stageRow = () =>
  host
    .querySelector('button[aria-label^="Change stage"]')
    ?.parentElement?.textContent?.replace("Change", "");

it("says a letter nobody answered under its stage, never as interest", async () => {
  const sent = {
    ...base.lead,
    stage: "interested",
    stage_label: "Proposal sent",
  };
  await show({ ...base, lead: { ...sent, no_reply: true } } as LeadDetail);
  expect(stageRow()).toBe("StageProposal sentContacted, no reply yet");
  // Once they answer, the stage alone, as before.
  await show({ ...base, lead: sent } as LeadDetail);
  expect(stageRow()).toBe("StageProposal sent");
});

it("names the list outside Sales, and offers Sales when they ask to buy", async () => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", (url: string) => {
    asked.push(String(url));
    return String(url).startsWith("/v1/lead-desk/lists/leads/")
      ? Promise.resolve(Response.json({ asks_to_buy: true, why: null }))
      : new Promise(() => undefined);
  });
  const list = {
    key: "creators",
    name: "Partners",
    purpose: "partners",
    word: "creator",
  };
  await show({
    ...base,
    can_assign: true,
    lead: { ...base.lead, list },
  } as LeadDetail);
  await act(async () => undefined);
  expect(stageRow()).toBe("PartnersFollow-up");
  expect(host.textContent).toContain("Asks to buy");
  // Offered, never done by itself.
  expect(named("Move to Sales")).toBeTruthy();
  expect(asked.some((url) => url.includes("/lists/move"))).toBe(false);
  // A lead in Sales is never asked about.
  asked.length = 0;
  await show(base);
  expect(asked.some((url) => url.includes("/lists/"))).toBe(false);
  expect(host.textContent).not.toContain("Asks to buy");
});
