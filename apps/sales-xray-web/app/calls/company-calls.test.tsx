// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  WorkspaceAccessContext,
  type WorkspaceAccessValue,
} from "../workspace-access";
import { HEALTH, HEALTH_PATH } from "../capture-setup/company-health";
import { handOverAnswer, handOverLead } from "../leads/lead-handoff";
import { CompanyCalls } from "./company-calls";
import { answerLater, answeredCallFor } from "../leads/pending-answer";

const go = vi.hoisted(() => vi.fn());
vi.mock("./call-rows", () => ({ useGo: () => go }));
vi.mock("../leads/lead-handoff", () => ({
  handOverAnswer: vi.fn(),
  handOverLead: vi.fn(),
}));
const ctx = {
  tenantId: "org",
  personId: "seller",
  sessionId: "session",
  role: "member",
};
const first = {
  id: "a",
  name: "lead a",
  company: "Group",
  stage: "Interested",
  leadId: "lead",
  at: "2027-01-01T04:30:00Z",
  seconds: 60,
  direction: "outgoing",
  outcome: "connected",
  ask: true,
  attach: true,
};
const calls = [
  first,
  { ...first, id: "b", seconds: 24, ask: false, direction: "incoming" },
  {
    ...first,
    id: "c",
    leadId: "other",
    seconds: 0,
    ask: false,
    outcome: "unanswered",
    direction: "missed",
  },
];
let host: HTMLElement;
let root: Root;
let state: string;
let waiting: boolean;
let reassigned: boolean;
let tenant: string;
let fail: boolean;
let current: typeof calls;
const get = vi.fn(async (path: string, init: RequestInit) => {
  if (fail) throw Error();
  const data = { tenantId: tenant, personId: ctx.personId };
  if (path === HEALTH_PATH)
    return Response.json({
      ...data,
      people: [{ name: "quiet seller", state: "silent", personId: "other" }],
    });
  if (path.endsWith("waiting-calls/ref/second")) {
    waiting = false;
    return Response.json({ ok: true });
  }
  if (path.endsWith("waiting-calls"))
    return Response.json({
      ...data,
      groups: waiting
        ? [
            {
              ref: "ref",
              calls: [first],
              leads: reassigned
                ? []
                : [
                    { name: "Lead A", id: "first" },
                    { name: "Lead B", id: "second" },
                  ],
            },
          ]
        : [],
    });
  const enabled =
    (init.headers as Record<string, string>)["X-Call-History"] === "on";
  return Response.json({
    ...data,
    calls: enabled ? current : [],
    due: 2,
    team: false,
  });
});
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
    "SalesXrayApp/1 SalesXrayCompany/1",
  );
  state = "on";
  reassigned = false;
  tenant = "org";
  fail = false;
  waiting = false;
  current = calls;
  vi.stubGlobal("SXPhone", {
    callLogHealth: () => ({
      v: 1,
      state,
      sim: "single",
      sims: [],
      lastCheckedAt: null,
      lastLoggedAt: null,
      waiting: 0,
    }),
  });
  vi.stubGlobal("fetch", get);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
async function show(role = "member", tenantId = "org", week = false) {
  const value: WorkspaceAccessValue = {
    status: "ready",
    authenticated: true,
    retry: vi.fn(),
    context: { ...ctx, role, tenantId },
    workspaces: [
      {
        kind: "organisation",
        role: "member",
        tenant_id: tenantId,
        name: "Team",
        sales_xray_enabled: true,
      },
    ],
  };
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider value={value}>
        <CompanyCalls week={week} />
      </WorkspaceAccessContext.Provider>,
    ),
  );
}
function tap(text: string) {
  const button = Array.from(host.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === text,
  );
  expect(button).toBeDefined();
  return act(async () => button?.click());
}
it("keeps what was put off with Later in one line, and opens its question", async () => {
  const account = "org:seller";
  answerLater(
    account,
    { leadId: "first", startedMs: 1, appCallId: "a" },
    "Amber Kite",
  );
  await show();
  const line = host.querySelector<HTMLButtonElement>(
    '[data-sx-feature="home_answer_later"]',
  )!;
  expect(line.textContent).toBe("Amber Kite: how did it go?");
  await act(async () => line.click());
  expect(handOverAnswer).toHaveBeenCalledWith("first");
  expect(go).toHaveBeenCalledWith("/leads");
  await act(async () => answeredCallFor(account, "first"));
  expect(
    host.querySelector('[data-sx-feature="home_answer_later"]'),
  ).toBeNull();
});
it("says each thing once, and the day in one short word", async () => {
  current = [
    {
      ...first,
      stage: "Not connected",
      outcome: "unanswered",
      ask: false,
      at: "2027-01-01T04:30:00Z",
      seconds: 0,
    },
  ];
  await show("member", "org", true);
  const row = host.querySelector("article")!;
  expect(row.textContent!.match(/No answer/g)).toHaveLength(1);
  expect(row.querySelector("time")?.textContent).toMatch(/^Fri 10:00\sam$/);
});
it("counts a manual connection without inventing talk time", async () => {
  current = [{ ...first, seconds: 0, ask: false }];
  await show();
  expect(host.textContent).not.toMatch(/Talk time|0 sec/);
  expect([...host.querySelectorAll("dd")].map((n) => n.textContent)).toEqual([
    "1",
    "1",
    "2",
  ]);
});
it("puts a compact measured length before direction and skips unknown lengths", async () => {
  current = [
    { ...first, seconds: 253 },
    { ...first, id: "b", seconds: 0 },
  ];
  await show();
  expect(
    host.querySelector("article time[datetime='PT253S']")?.parentElement
      ?.textContent,
  ).toBe("4:13Outgoing");
  expect(host.querySelectorAll("article time[datetime^=PT]")).toHaveLength(1);
  expect(host.querySelector("dl")?.textContent).toContain("4 min 13 sec");
});
it("counts unique leads, keeps real seconds and opens the matching outcome", async () => {
  await show();
  expect([...host.querySelectorAll("dd")].map((n) => n.textContent)).toEqual([
    "3",
    "1",
    "1 min 24 sec",
    "2",
  ]);
  for (const label of [
    "Today’s calls",
    "Group",
    "Interested",
    "Incoming",
    "Outgoing",
    "Missed call",
    "How did it go?",
    "Add a recording",
    "Coaching",
    "Reports",
  ])
    expect(host.textContent).toContain(label);
  expect(host.textContent).not.toMatch(/folder|auto.*upload/i);
  expect(host.querySelector('input[type="file"]')).toBeNull();
  await tap("How did it go?");
  expect(handOverAnswer).toHaveBeenCalledWith(first.leadId, first.at);
  expect(go).toHaveBeenCalledWith("/leads");
});
it("binds choices to the account and sends exactly the selected lead", async () => {
  waiting = true;
  await show();
  expect(host.textContent).toContain("Which lead was this?");
  expect(get.mock.calls.some(([, init]) => init.method === "POST")).toBe(false);
  await tap("Lead B");
  expect(get).toHaveBeenCalledWith(
    "/v1/lead-desk/waiting-calls/ref/second",
    expect.objectContaining({
      method: "POST",
      headers: { "X-Lead-Desk-Sender": "seller:org" },
    }),
  );
  expect(host.textContent).not.toContain("Which lead was this?");
});
it("keeps manager silence separate from administration", async () => {
  await show("manager");
  expect(host.textContent).toContain("Quiet Seller");
  expect(host.querySelector('[href="/settings/team"]')).toBeNull();
  await show("admin");
  expect(host.querySelector('[href="/settings/team"]')).not.toBeNull();
});
it("drops the last company's calls immediately and rejects stale responses", async () => {
  await show();
  expect(host.querySelectorAll("article")).toHaveLength(3);
  await show("member", "other");
  expect(host.querySelectorAll("article")).toHaveLength(0);
  expect(host.textContent).toContain("Try again");
});
it("off never reads waiting calls and hides phone rows before and after consent", async () => {
  state = "off";
  waiting = true;
  await show();
  expect(
    get.mock.calls.every(
      ([url, init]) =>
        !url.endsWith("waiting-calls") &&
        (init.headers as Record<string, string>)["X-Call-History"] === "off",
    ),
  ).toBe(true);
  expect(host.textContent).toContain("Log calls by hand");
  state = "on";
  await act(async () => {
    window.dispatchEvent(new Event(HEALTH));
  });
  expect(host.querySelectorAll("article")).toHaveLength(3);
  state = "off";
  await act(async () => {
    window.dispatchEvent(new Event(HEALTH));
  });
  expect(host.querySelectorAll("article")).toHaveLength(0);
  expect(host.textContent).not.toContain("Which lead");
});
it("keeps offline and empty distinct and requests the week on Calls", async () => {
  fail = true;
  current = [];
  await show("member", "org", true);
  expect(host.textContent).not.toContain("No calls yet");
  fail = false;
  await tap("Try again");
  expect(host.textContent).toContain("No calls yet");
  expect(host.textContent).toContain("This week’s calls");
  expect(
    get.mock.calls.some(
      ([, init]) =>
        (init.headers as Record<string, string>)["X-Call-Period"] === "week",
    ),
  ).toBe(true);
});

it("never opens a folder or starts automatic uploads in the company app", async () => {
  const postMessage = vi.fn();
  vi.stubGlobal("SXPhone", { postMessage, addEventListener: vi.fn() });
  const phone = await import("../leads/native-phone");
  expect(await phone.pickRecordingsFolder()).toBeNull();
  await expect(phone.autoCaptureSetup(true, false)).rejects.toThrow(
    "unknown_method",
  );
  expect(postMessage).not.toHaveBeenCalled();
});
it.each(["paused_signed_out", "paused_other_company"])(
  "withholds all company reads and competing actions while %s",
  async (value) => {
    state = value;
    await show("admin");
    expect(get).not.toHaveBeenCalled();
    expect(host.querySelectorAll("button")).toHaveLength(1);
    expect(host.querySelector("nav")).toBeNull();
  },
);
it("opens the lead at the selected call time and omits missed durations", async () => {
  await show();
  const rows = host.querySelectorAll("article");
  await act(async () => rows[1].querySelector("button")?.click());
  expect(handOverLead).toHaveBeenCalledWith(
    first.leadId,
    false,
    first.at,
    true,
  );
  expect(rows[2].textContent).not.toContain("0 sec");
});
it("clears previously visible results on a stale account response", async () => {
  await show();
  expect(host.querySelectorAll("article")).toHaveLength(3);
  tenant = "other";
  await act(async () => {
    window.dispatchEvent(new Event(HEALTH));
  });
  expect(host.querySelector("article")).toBeNull();
});
it("updates health before refreshing the feed on a stop event", async () => {
  await show();
  state = "off";
  get.mockClear();
  await act(async () => {
    window.dispatchEvent(new Event(HEALTH));
  });
  expect(get.mock.calls.some(([url]) => url.endsWith("waiting-calls"))).toBe(
    false,
  );
});
it("offers one immediate check after a delayed check", async () => {
  await show();
  await act(async () => {
    window.dispatchEvent(
      new CustomEvent(HEALTH, { detail: { reason: "battery" } }),
    );
  });
  expect(host.textContent).toContain("Battery limits may delay calls");
  expect(host.textContent).toContain("Check now");
});

it("keeps a waiting call visible without names when both leads have moved", async () => {
  waiting = true;
  reassigned = true;
  current = [];
  await show();
  expect(host.textContent).toContain(
    "This call is waiting for a matching lead",
  );
  expect(host.textContent).not.toContain("Lead A");
  expect(get.mock.calls.every(([, init]) => init.method !== "POST")).toBe(true);
});
