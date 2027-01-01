// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const notices = vi.hoisted(
  () =>
    [] as Array<{
      title: string;
      action?: { label: string; run: () => void };
    }>,
);
const gone = vi.hoisted(() => [] as string[]);
vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));
vi.mock("../notice-center", () => ({
  notify: (notice: (typeof notices)[number]) => notices.push(notice),
  dismissNotice: (id: string) => gone.push(id),
}));

import { resetBackCloseForTests } from "../ui/back-close";
import { LeadSheet, type LeadIntent } from "./lead-sheet";
import { contactSoFar } from "./lead-signals";
import type { LeadDetail, LeadEvent, OutreachGuard } from "./leads-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Competitor teardown 10 (2 Nov 2026), the owner's grid kept: the next
// follow-up under the name opens its presets, and a greyed box says why when
// tapped, with what fixes it. Made-up people only.
const ONE = "11111111-1111-4111-8111-111111111111";
const tomorrow = new Date();
tomorrow.setDate(tomorrow.getDate() + 1);
tomorrow.setHours(10, 0, 0, 0);

function detail(next: string | null, phone: string | null): LeadDetail {
  return {
    lead: {
      lead_id: ONE,
      revision: 3,
      name: "Ravi Kulkarni",
      company: null,
      city: "Pune",
      language: null,
      interest: null,
      phone_last4: "3210",
      stage: "follow_up",
      stage_label: "Call back",
      source: "manual",
      source_label: "Added by hand",
      owner_person_id: null,
      owner_name: null,
      why: "Call back",
      why_kind: "due",
      next_action_at: next,
      created_at: "2026-10-18T04:00:00Z",
      attempts: 1,
      calls: 1,
      last_result: null,
      last_result_label: null,
      test_data: true,
    },
    phone,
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
  } as LeadDetail;
}

let shown: LeadDetail;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  notices.length = 0;
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith(`/leads/${ONE}`)
        ? Response.json(shown)
        : Response.json({ detail: "Not Found" }, { status: 404 }),
    ),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
  vi.unstubAllGlobals();
});

async function open(
  next: string | null,
  phone: string | null = "+919876543210",
  email: string | null = null,
  extra: Partial<LeadDetail> = {},
  intent: LeadIntent | null = null,
) {
  shown = { ...detail(next, phone), email, ...extra };
  await act(async () =>
    root.render(
      <LeadSheet
        leadId={ONE}
        me={null}
        intent={intent}
        onClose={() => undefined}
        onChanged={() => undefined}
      />,
    ),
  );
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}

const button = (start: string) =>
  [...document.querySelectorAll("button")].find((item) =>
    (item.getAttribute("aria-label") ?? item.textContent ?? "").startsWith(
      start,
    ),
  );

it("says the next follow-up under the name, and opens its presets", async () => {
  await open(tomorrow.toISOString());
  const line = [...document.querySelectorAll("button")].find((item) =>
    item.textContent?.startsWith("Follow-up ·"),
  )!;
  expect(line.textContent).toMatch(/^Follow-up · Tomorrow/);
  await act(async () => line.click());
  expect(document.body.textContent).toContain("Remind me");
});

it("says Not set when no follow-up is set (Leads part 06)", async () => {
  await open(null);
  const line = button("Next follow-up · Not set")!;
  // A phone says it as what to do (25 Dec 2026); the CSS shows one of the two.
  expect(line.lastElementChild?.textContent).toBe("Set a follow-up");
});

// 25 Dec 2026: on a phone "Not contacted yet · See all" is the Conversation's
// own link; the row on top stays for a stop only (lead-page.module.css).
it("opens all calls and messages from the Conversation's head", async () => {
  await open(null, "+919876543210", null, {
    outreach: {
      channel: "whatsapp",
      verdict: "ok",
      reasons: [],
      words: "Not contacted yet",
      last_touch_at: null,
    },
  });
  const see = document.querySelector<HTMLButtonElement>(
    '[aria-label="Conversation"] [data-sx-feature="lead_fold_touches_open"]',
  )!;
  // Beside the fold's own button, never inside it.
  expect(see.closest("h3")).toBeNull();
  expect(
    document
      .querySelector('[data-sx-feature="outreach_line"]')
      ?.parentElement?.hasAttribute("data-stops"),
  ).toBe(false);
  expect(document.body.textContent).not.toContain("Calls and messages");
  await act(async () => see.click());
  expect(document.body.textContent).toContain("Calls and messages");
});

it("greys a box that can't work, and a tap says why with its fix", async () => {
  await open(null, null);
  const whatsapp = button("WhatsApp: add a phone number first")!;
  expect(whatsapp.getAttribute("aria-disabled")).toBe("true");
  expect(whatsapp.disabled).toBe(false);
  await act(async () => whatsapp.click());
  const said = notices.at(-1)!;
  expect(said.title).toBe("WhatsApp: add a phone number first");
  expect(said.action?.label).toBe("Add a number");
  await act(async () => said.action?.run());
  expect(document.body.textContent).toContain("Save details");
  // Email has no address either: in More (lead page P5), its own words and fix.
  await act(async () => button("More for")!.click());
  const email = [...document.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === "Email",
  )!;
  expect(email.getAttribute("aria-disabled")).toBe("true");
  await act(async () => email.click());
  expect(notices.at(-1)?.title).toBe("No email on this lead");
  expect(notices.at(-1)?.action?.label).toBe("Add an email");
});

it("opens with the box for the number when Home asked for one", async () => {
  const settle = () =>
    act(async () => {
      await new Promise((done) => window.setTimeout(done, 20));
    });
  const field = () =>
    document.querySelector<HTMLInputElement>('[data-edit-key="phone"] input');
  await open(null, null, null, {}, "number");
  await settle();
  expect(field()).not.toBeNull();
  expect(document.activeElement).toBe(field());
});

it("leaves a lead that has its number as it is", async () => {
  await open(null, "+919876543210", null, {}, "number");
  await act(async () => {
    await new Promise((done) => window.setTimeout(done, 20));
  });
  expect(document.querySelector('[data-edit-key="phone"] input')).toBeNull();
});

// More closes on the tap and the limits are read first: on a slow phone nothing
// showed until the mail app opened (24 Dec 2026).
it("says the mail is opening while the limits are read, and reads them once for two taps", async () => {
  await open(null, null, "asha@example.com");
  let asked = 0;
  let answer = () => undefined as void;
  const plain = globalThis.fetch;
  vi.stubGlobal("fetch", (url: string) => {
    if (!url.includes("/outreach?channel=email")) return plain(url);
    asked += 1;
    return new Promise<Response>((give) => {
      answer = () =>
        give(
          Response.json({
            channel: "email",
            verdict: "blocked",
            reasons: [],
            words: "Held",
            last_touch_at: null,
          }),
        );
    });
  });
  const wait = (ms: number) =>
    act(async () => {
      await new Promise((done) => setTimeout(done, ms));
    });
  for (let tap = 0; tap < 2; tap++) {
    await act(async () => button("More for")!.click());
    const email = [...document.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "Email",
    )!;
    await act(async () => email.click());
    await wait(40);
  }
  await wait(330);
  expect(asked).toBe(1);
  expect(notices.map((notice) => notice.title)).toEqual(["Opening your mail"]);
  await act(async () => answer());
  await wait(0);
  expect(gone).toContain("email-opening");
});

it("says a hand-typed lead was added by hand, not its call (Play review)", async () => {
  await open(tomorrow.toISOString());
  const line = [...document.querySelectorAll("p")].find((item) =>
    item.textContent?.startsWith("Pune ·"),
  )!;
  expect(line.textContent).toBe("Pune · Lead added by hand · Inbound");
});

// The last-contact line reads a log younger than the calls: a lead called 14
// times said "Not contacted yet" under "Called (14x)" (22 Dec 2026).
const NOBODY: OutreachGuard = {
  channel: "whatsapp",
  verdict: "ok",
  reasons: [],
  words: "Not contacted yet",
  last_touch_at: null,
};
const called = (at: string, extra: Partial<LeadEvent> = {}) =>
  ({ kind: "call", at, actor_name: "Kavya Fictional", ...extra }) as LeadEvent;

it("tells the last call of a lead called before its contacts were logged", () => {
  const base = detail(null, null);
  const now = new Date("2026-12-22T10:00:00");
  const say = (events: LeadEvent[], calls = 14) =>
    contactSoFar(
      {
        lead: { ...base.lead, calls, attempts: calls },
        events,
        outreach: NOBODY,
      },
      now,
    )?.words;
  expect(say([called("2026-12-10T09:00:00")])).toBe("Last touched 12 days ago");
  expect(say([called("2026-12-21T09:00:00")])).toBe("Last touched yesterday");
  expect(say([called("2026-12-22T09:05:00")])).toMatch(
    /^Last touched today at 9:05.am$/,
  );
  expect(say([called("2026-09-01T09:00:00")])).toMatch(
    /^Last touched on 1 Sept? 2026$/,
  );
  // A call from them that nobody took is no contact: the one before it is.
  expect(
    say([
      called("2026-12-21T09:00:00", { direction: "missed" }),
      called("2026-12-10T09:00:00"),
    ]),
  ).toBe("Last touched 12 days ago");
  // A dial made by mistake is no contact; no day known: no day made up.
  expect(say([called("2026-12-21T09:00:00", { mistake: true })])).toBe(
    "Called before",
  );
  // Never called: the line stays as it is.
  expect(say([], 0)).toBe("Not contacted yet");
});

// "Called elsewhere? Log a call" leaves a try and what was said, no call.
it("tells a call logged by hand as the last contact", () => {
  const base = detail(null, null);
  const now = new Date("2026-12-22T10:00:00");
  const say = (events: LeadEvent[]) =>
    contactSoFar(
      {
        lead: { ...base.lead, calls: 0, attempts: 1 },
        events,
        outreach: NOBODY,
      },
      now,
    )?.words;
  const told = (at: string, extra: Partial<LeadEvent> = {}) =>
    called(at, { kind: "result", connected: true, ...extra });
  expect(say([told("2026-12-20T09:00:00")])).toBe("Last touched 2 days ago");
  // An answer taken back is no contact.
  expect(say([told("2026-12-20T09:00:00", { answer_undone: true })])).toBe(
    "Called before",
  );
  // What was said of a call the app knows: the call's own time.
  expect(
    say([told("2026-12-22T09:20:00"), called("2026-12-22T09:05:00")]),
  ).toMatch(/^Last touched today at 9:05.am$/);
  expect(
    say([told("2026-12-20T09:00:00"), called("2026-12-02T09:00:00")]),
  ).toBe("Last touched 2 days ago");
});

it("says the same last contact in See all, and where the earlier calls are", async () => {
  const one = detail(null, "+919876543210");
  shown = {
    ...one,
    lead: { ...one.lead, calls: 5, connected_calls: 1 },
    events: [called(new Date(Date.now() - 42 * 86_400_000).toISOString())],
    outreach: NOBODY,
  };
  vi.mocked(fetch).mockImplementation(async (url) =>
    String(url).endsWith(`/leads/${ONE}`)
      ? Response.json(shown)
      : String(url).includes("touches")
        ? Response.json({ touches: [], next_cursor: null })
        : Response.json({ detail: "Not Found" }, { status: 404 }),
  );
  await act(async () =>
    root.render(
      <LeadSheet
        leadId={ONE}
        me={null}
        onClose={() => undefined}
        onChanged={() => undefined}
      />,
    ),
  );
  const settle = () =>
    act(async () => {
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
  await settle();
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(
        'button[aria-label="See all calls and messages"]',
      )!
      .click(),
  );
  await settle();
  const sheet = [...document.querySelectorAll("dialog")].find((item) =>
    item.textContent?.includes("Calls and messages"),
  )!;
  expect(sheet.textContent).toContain("Last call 42 days ago");
  expect(sheet.textContent).not.toContain("Not contacted yet");
  expect(sheet.textContent).toContain("Earlier calls are in Conversation.");
  expect(sheet.textContent).not.toContain("No calls or messages");
});

it("never says Not called yet over a lead that has calls", async () => {
  const one = detail(null, "+919876543210");
  const card = async (calls: number) => {
    shown = {
      ...one,
      lead: { ...one.lead, calls, attempts: calls },
      first_call_minutes: null,
    };
    await act(async () =>
      root.render(
        <LeadSheet
          key={calls}
          leadId={ONE}
          me={null}
          onClose={() => undefined}
          onChanged={() => undefined}
        />,
      ),
    );
    await act(async () => {
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
    return document.querySelector('[aria-label="Owner"]')?.textContent ?? "";
  };
  expect(await card(0)).toContain("Not called yet · came in ");
  const called = await card(2);
  expect(called).toContain("Came in ");
  expect(called).not.toContain("Not called yet");
});

it("tells one call once in the head, and counts more than one", async () => {
  const at = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const show = async (calls: number) => {
    const one = detail(null, "+919876543210");
    shown = {
      ...one,
      lead: { ...one.lead, calls, connected_calls: 1 },
      events: [called(at)],
      outreach: NOBODY,
    };
    await act(async () =>
      root.render(
        <LeadSheet
          key={calls}
          leadId={ONE}
          me={null}
          onClose={() => undefined}
          onChanged={() => undefined}
        />,
      ),
    );
    await act(async () => {
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
    return document.querySelector("[data-lead-head]")?.textContent ?? "";
  };
  const once = await show(1);
  expect(once).toContain("Last call 3 days ago");
  expect(once).not.toContain("Not contacted yet");
  expect(once).not.toContain("Called (1x)");
  const often = await show(5);
  expect(often).toContain("Last call 3 days ago");
  expect(often).toContain("Called (5x)");
});

it("has no Call at all after a no or a stop to calls, and is as before where nobody asks", async () => {
  const said = (state: "yes" | "no" | "stop") => {
    const line = {
      state,
      how: null,
      said_on: null,
      noted_at: null,
      by: null,
      call_at: null,
    };
    return {
      permit: {
        call: line,
        whatsapp: { ...line, state: "not_asked" as const },
        may_call: state === "yes",
        can_note: true,
      },
    };
  };
  const calls = () => document.querySelectorAll('a[href^="tel:"]').length;
  await open(null);
  expect(calls()).toBeGreaterThan(0);
  expect(
    document.querySelector('[data-sx-feature="lead_permit_call"]'),
  ).toBeNull();
  for (const [state, words] of [
    ["no", "They said no to calls."],
    ["stop", "They asked us to stop calling."],
  ] as const) {
    await act(async () => root.unmount());
    root = createRoot(host);
    await open(null, "+919876543210", null, said(state));
    expect(calls()).toBe(0);
    expect(document.body.textContent).toContain(words);
  }
  await act(async () => root.unmount());
  root = createRoot(host);
  await open(null, "+919876543210", null, said("yes"));
  expect(calls()).toBeGreaterThan(0);
});
