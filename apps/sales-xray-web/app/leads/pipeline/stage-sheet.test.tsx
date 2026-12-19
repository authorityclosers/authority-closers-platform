// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("../../notice-center", () => ({
  notify: (notice: Record<string, unknown>) => notices.push(notice),
}));
vi.mock("../../telemetry", () => ({
  track: () => undefined,
  waitBand: () => "unknown",
}));
vi.mock("../lead-moves", async (original) => ({
  ...(await original<typeof import("../lead-moves")>()),
  noteLeadMoved: vi.fn(),
}));

const paymentsHere = vi.hoisted(() => ({ value: true }));
vi.mock("../payments-here", async (original) => ({
  ...(await original<typeof import("../payments-here")>()),
  usePaymentsHere: () => paymentsHere.value,
}));

import { resetBackCloseForTests } from "../../ui/back-close";
import { noteLeadMoved } from "../lead-moves";

import { amountOf } from "./blocks";
import type { MoveOption } from "./pipeline-client";
import { StageSheet, missing, moveInput, type Draft } from "./stage-sheet";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const option = (
  step: string,
  label: string,
  group: MoveOption["group"],
  needs: MoveOption["needs"],
  extra: Partial<MoveOption> = {},
): MoveOption => ({
  step,
  label,
  kind: step,
  group,
  action: group === "active" ? "move" : "close",
  needs,
  asks: group === "active" ? ["note"] : ["confirm", "note"],
  reasons: [],
  ...extra,
});

// Where a New lead may go in the sales team's nine stages.
const FROM_NEW: MoveOption[] = [
  option("not_connected", "Not Connected", "active", ["nc_reason"]),
  option("interested", "Interested (In Follow-Up)", "active", ["next_action"]),
  option("discussion_incomplete", "Discussion Incomplete", "active", [
    "next_action",
  ]),
  option("meeting_scheduled", "Meeting / Demo Scheduled", "active", [
    "meeting",
  ]),
  option("lost", "Closed / Lost", "lost", ["reason"], {
    reasons: [
      { key: "price", label: "Price or budget" },
      { key: "other", label: "Other" },
    ],
  }),
  option("junk", "Junk Lead", "junk", ["reason"], {
    reasons: [{ key: "fake", label: "Fake enquiry" }],
  }),
];
const LEAD = {
  lead_id: "00000000-0000-4000-9000-000000000001",
  revision: 3,
  name: "Asha Fictional",
  stage_label: "New Lead",
};
const BLANK: Draft = {
  when: null,
  custom: "",
  reason: null,
  reasonNote: "",
  ncReason: null,
  note: "",
  meeting: { pick: null, custom: "", mode: null, link: "", location: "" },
  amount: "",
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const buttons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button"));
const press = (text: string) =>
  act(() =>
    buttons()
      .find((button) => button.textContent?.trim() === text)
      ?.click(),
  );

it("lists only the moves the stage list allows, open stages first", () => {
  act(() =>
    root.render(
      <StageSheet
        open
        lead={LEAD}
        moves={FROM_NEW}
        onClose={() => {}}
        onMoved={() => {}}
      />,
    ),
  );
  const labels = Array.from(document.querySelectorAll("section li button")).map(
    (node) => node.querySelector("span")?.textContent,
  );
  expect(labels).toEqual([
    "Not Connected",
    "Interested (In Follow-Up)",
    "Discussion Incomplete",
    "Meeting / Demo Scheduled",
    "Closed / Lost",
    "Junk Lead",
  ]);
  expect(document.body.textContent).not.toContain("Closed / Won");
});

it("asks only what the move needs, and names what it does", () => {
  act(() =>
    root.render(
      <StageSheet
        open
        lead={LEAD}
        moves={FROM_NEW}
        initial="lost"
        onClose={() => {}}
        onMoved={() => {}}
      />,
    ),
  );
  const text = document.body.textContent ?? "";
  expect(text).toContain("Why was it lost?");
  expect(text).not.toContain("When is the meeting?");
  expect(text).not.toContain("Next follow-up");
  const close = buttons().find(
    (button) => button.textContent === "Close as Lost",
  );
  expect(close?.disabled).toBe(true);
  press("Price or budget");
  expect(close?.disabled).toBe(false);
});

it("sends the move with only what was asked", async () => {
  const sent: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({
        url,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(JSON.stringify({ lead: { lead_id: LEAD.lead_id } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  const moved = vi.fn();
  act(() =>
    root.render(
      <StageSheet
        open
        lead={LEAD}
        moves={FROM_NEW}
        initial="junk"
        onClose={() => {}}
        onMoved={moved}
      />,
    ),
  );
  press("Fake enquiry");
  await act(async () => {
    buttons()
      .find((button) => button.textContent === "Mark as Junk")
      ?.click();
  });
  const move = sent.find((item) => item.url.endsWith("/stage"));
  expect(move?.body).toMatchObject({
    expectedRevision: 3,
    step: "junk",
    reason: "fake",
    via: "sheet",
  });
  expect(move?.body).not.toHaveProperty("nextActionAt");
  expect(moved).toHaveBeenCalled();
  // Where it went in the title, whose lead under it (Redmi QA G4).
  expect(notices.at(-1)).toMatchObject({
    title: expect.stringMatching(/^Moved to /),
    message: "Asha Fictional",
  });
  // The lists leave the moved lead behind at once (owner, 30 Oct 2026).
  expect(noteLeadMoved).toHaveBeenCalledWith(
    expect.objectContaining({ lead_id: LEAD.lead_id }),
  );
});

it("knows what a move still lacks", () => {
  const meeting = FROM_NEW[3];
  expect(missing(meeting, BLANK)).toEqual(["meeting"]);
  const booked: Draft = {
    ...BLANK,
    meeting: {
      pick: "tomorrow_11",
      custom: "",
      mode: "zoom",
      link: "",
      location: "",
    },
  };
  expect(missing(meeting, booked)).toEqual([]);
  expect(moveInput(meeting, booked).meeting?.mode).toBe("zoom");
  const lost = FROM_NEW[4];
  expect(missing(lost, { ...BLANK, reason: "other" })).toEqual(["reason_note"]);
  expect(
    missing(lost, { ...BLANK, reason: "other", reasonNote: "Moved away" }),
  ).toEqual([]);
});

it("keeps the stages in view, a check on the one picked and its questions under it", () => {
  act(() =>
    root.render(
      <StageSheet
        open
        lead={LEAD}
        moves={FROM_NEW}
        onClose={() => {}}
        onMoved={() => {}}
      />,
    ),
  );
  const row = (label: string) =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>("section li button"),
    ).find((button) => button.querySelector("span")?.textContent === label)!;
  // Every stage has its own mark (owner, live bench, 12 Dec 2026).
  expect(
    document.querySelectorAll("section li button [data-stage-mark]"),
  ).toHaveLength(6);
  act(() => row("Closed / Lost").click());
  expect(row("Closed / Lost").getAttribute("aria-pressed")).toBe("true");
  expect(row("Not Connected").getAttribute("aria-pressed")).toBe("false");
  expect(document.body.textContent).toContain("Why was it lost?");
  // Picked again, it folds away.
  act(() => row("Closed / Lost").click());
  expect(document.body.textContent).not.toContain("Why was it lost?");
});

it("asks why an open lead is still open, and never requires it", () => {
  const open = option("open_leads", "Open Leads", "active", [], {
    asks: ["reason", "note"],
    reasons: [
      { key: "discussion_incomplete", label: "Discussion Incomplete" },
      { key: "call_later", label: "Call Later" },
    ],
  });
  act(() =>
    root.render(
      <StageSheet
        open
        lead={LEAD}
        moves={[open]}
        initial="open_leads"
        onClose={() => {}}
        onMoved={() => {}}
      />,
    ),
  );
  const text = document.body.textContent ?? "";
  expect(text).toContain("Why is it still open?");
  expect(text).not.toContain("Why was it lost?");
  expect(text).toContain("Call Later");
  const save = document.querySelector<HTMLButtonElement>(
    'button[data-group="active"]:not([aria-pressed])',
  )!;
  expect(save.disabled).toBe(false);
  expect(missing(open, BLANK)).toEqual([]);
});

it("asks a Won deal's amount and sends it in whole rupees", async () => {
  // Revenue targets (owner meeting, 28 Oct 2026): every move to Won needs it.
  const won = option("won", "Closed / Won", "won", ["amount"]);
  expect(missing(won, BLANK)).toEqual(["amount"]);
  expect(missing(won, { ...BLANK, amount: "60,000" })).toEqual([]);
  expect(moveInput(won, { ...BLANK, amount: "₹1.5 L" }).amount).toBe(150000);
  expect([
    amountOf("₹60,000"),
    amountOf("2 lakh"),
    amountOf("1cr"),
    amountOf("45k"),
    amountOf("abc"),
    amountOf("0"),
  ]).toEqual([60000, 200000, 10000000, 45000, null, null]);

  const sent: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({
        url,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(JSON.stringify({ lead: { lead_id: LEAD.lead_id } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  act(() =>
    root.render(
      <StageSheet
        open
        lead={LEAD}
        moves={[won]}
        initial="won"
        onClose={() => {}}
        onMoved={() => {}}
      />,
    ),
  );
  expect(document.body.textContent).toContain("Deal amount");
  const save = document.querySelector<HTMLButtonElement>(
    'button[data-group="won"]:not([aria-pressed])',
  )!;
  expect(save.disabled).toBe(true);
  const input = document.querySelector<HTMLInputElement>(
    'input[inputmode="decimal"]',
  )!;
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "1.5 L");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(document.body.textContent).toContain("₹1,50,000");
  expect(save.disabled).toBe(false);
  await act(async () => save.click());
  const move = sent.find((item) => item.url.endsWith("/stage"));
  expect(move?.body).toMatchObject({ step: "won", amount: 150000 });
});

// Payments show on the website only (19 Dec 2026, payments-here.ts).
it.each([
  ["the website", true],
  ["the phone apps", false],
])("on %s, Won says what it should about payments", async (_, here) => {
  paymentsHere.value = here;
  try {
    const won = option("won", "Closed / Won", "won", ["amount"]);
    // Its own lead: the sheet keeps a lead's draft from one opening to the next.
    const lead = {
      ...LEAD,
      lead_id: LEAD.lead_id.replace(/1$/, here ? "8" : "9"),
    };
    const sheet = (won_locked: boolean) => (
      <StageSheet
        open
        lead={lead}
        moves={[won]}
        payments={{ received_minor: 19900, count: 1, waiting: 0, won_locked }}
        onClose={() => {}}
        onMoved={() => {}}
      />
    );
    const pick = () =>
      document.querySelector<HTMLButtonElement>("button[aria-pressed]")!;
    act(() => root.render(sheet(true)));
    act(() => pick().click());
    const words = document.body.textContent ?? "";
    if (here) expect(words).toContain("Needs a confirmed payment");
    else {
      expect(words).toContain("Won is locked on this lead");
      expect(words).not.toMatch(/payment|paid|₹199/i);
    }
    act(() => pick().click());
    act(() => root.render(sheet(false)));
    act(() => pick().click());
    const amount = document.querySelector<HTMLInputElement>(
      'input[inputmode="decimal"]',
    )!;
    expect(amount.value).toBe(here ? "199" : "");
  } finally {
    paymentsHere.value = true;
  }
});

// The robot, 9 Nov 2026 (karan at 360, 5395d517, 42e464f2, 676122ea): what
// was typed in "Move to Open Leads" was gone after Back, Forward and a
// refresh. It is kept for the lead and shows when the same move opens again.
const OPEN_LEADS = option("open_leads", "Open Leads", "active", [], {
  asks: ["reason", "note"],
  reasons: [{ key: "call_later", label: "Call Later" }],
});
const WORDS = "QA draft 1 — Rahul ko kal call karna hai";
const KEPT = `sx-draft:move:${LEAD.lead_id}`;
const noteBox = () => document.querySelector<HTMLTextAreaElement>("textarea");
const typeNote = (text: string) =>
  act(() => {
    const box = noteBox()!;
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
const settleSheet = () => act(async () => Promise.resolve());
function sheetAt(open: boolean, closed: () => void) {
  act(() =>
    root.render(
      <StageSheet
        open={open}
        lead={LEAD}
        moves={[OPEN_LEADS]}
        initial="open_leads"
        onClose={closed}
        onMoved={() => {}}
      />,
    ),
  );
}

it("keeps what was typed through Back and a refresh, and drops it on X", async () => {
  localStorage.clear();
  resetBackCloseForTests();
  window.history.replaceState(null, "", "/leads?view=all&lead=one");
  const closed = vi.fn();
  // As on the lead page: there closed, then opened from its step.
  sheetAt(false, closed);
  sheetAt(true, closed);
  await settleSheet();
  await typeNote(WORDS);
  expect(localStorage.getItem(KEPT)).toContain(WORDS);

  // Back closes it and keeps the words; the step opens it with them.
  await act(async () => window.history.back());
  await settleSheet();
  expect(closed).toHaveBeenCalledTimes(1);
  sheetAt(false, closed);
  sheetAt(true, closed);
  expect(noteBox()?.value).toBe(WORDS);

  // A refresh: the page starts again and the same move shows them.
  act(() => root.unmount());
  root = createRoot(container);
  sheetAt(true, closed);
  expect(noteBox()?.value).toBe(WORDS);

  // X is a cancel: the words go, and the move opens empty.
  await settleSheet();
  act(() =>
    document
      .querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
      .click(),
  );
  expect(localStorage.getItem(KEPT)).toBeNull();
  sheetAt(false, closed);
  sheetAt(true, closed);
  expect(noteBox()?.value).toBe("");
});

it("drops what was kept once the move is made", async () => {
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ lead: { lead_id: LEAD.lead_id } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ),
  );
  const closed = vi.fn();
  sheetAt(false, closed);
  sheetAt(true, closed);
  await typeNote(WORDS);
  expect(localStorage.getItem(KEPT)).toContain(WORDS);
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(
        'button[data-group="active"]:not([aria-pressed])',
      )!
      .click(),
  );
  expect(closed).toHaveBeenCalled();
  expect(localStorage.getItem(KEPT)).toBeNull();
});
