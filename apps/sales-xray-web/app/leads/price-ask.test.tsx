// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    context: { personId: "person-1", tenantId: "tenant-1" },
  }),
}));
vi.mock("../notice-center", () => ({
  notify: () => undefined,
  dismissNotice: () => undefined,
}));

import {
  resetWrites,
  setWriteIdentity,
  unsentWrites,
} from "../sync/write-queue";
import { forgetKept } from "../shell/kept-data";
import { resetBackCloseForTests } from "../ui/back-close";
import { LeadCard, LeadSheet } from "./lead-sheet";
import type { LeadDetail, LeadEvent } from "./leads-client";
import { forgetTradeWords } from "./trade-words";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ONE = "11111111-1111-4111-8111-111111111111";
const CALL = "66666666-6666-4666-8666-666666666666";
const ME = "33333333-3333-4333-8333-333333333333";

let more: Partial<LeadDetail>;
let facts: unknown[];
let waiting: (() => void)[];
/** What /company-profile/words answers; "late": not before `wordsArrive`. */
let words: unknown;
let wordsArrive: (() => void) | null;

const detail = (): LeadDetail => ({
  lead: {
    lead_id: ONE,
    revision: 3,
    name: "Ravi Kulkarni",
    company: null,
    city: "Pune",
    language: null,
    interest: null,
    phone_last4: "3210",
    stage: "new",
    stage_label: "New",
    source: "manual",
    source_label: "Added by hand",
    owner_person_id: null,
    owner_name: null,
    why: "Call back now",
    why_kind: "due",
    next_action_at: null,
    created_at: "2026-10-18T04:00:00Z",
    attempts: 1,
    calls: 1,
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
  takes_price: true,
  ...more,
});

const recorded = {
  event_id: "44444444-4444-4444-8444-444444444444",
  kind: "call",
  at: "2026-12-24T05:00:00Z",
  submission_id: CALL,
  connected: true,
} as unknown as LeadEvent;
const quotedInCall = {
  type: "money.price_quoted",
  status: "kept",
  value: {
    interval_shape: "point",
    lower: "250000",
    upper: "250000",
    currency_code: "INR",
  },
  evidence: [{ quote: "It comes to two and a half lakh in all" }],
  call: { recording_id: "r", submission_id: CALL, at: "" },
};

const FLAT = {
  trade: "property",
  ask: "What budget did they say?",
  said: "budget",
  good_call: null,
};

let host: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  more = {};
  facts = [];
  waiting = [];
  words = null;
  wordsArrive = null;
  forgetTradeWords();
  await forgetKept();
  localStorage.clear();
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/call-data/leads/")) {
        const held = facts;
        await new Promise<void>((resolve) => {
          waiting.push(resolve);
        });
        return Response.json({ facts: held });
      }
      if (url.endsWith("/company-profile/words")) {
        if (words instanceof Promise) await words;
        if (words === null)
          return Response.json({ detail: "Not Found" }, { status: 404 });
        return Response.json(words instanceof Promise ? FLAT : words);
      }
      if (url.endsWith(`/leads/${ONE}`) && !init?.method)
        return Response.json(detail());
      if (url.endsWith("/dispose") || url.endsWith("/price"))
        return Response.json(detail());
      return Response.json({ detail: "Not Found" }, { status: 404 });
    }),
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

async function flush() {
  await act(async () => {
    for (let i = 0; i < 14; i++) await Promise.resolve();
  });
}
const factsArrive = async () => {
  await act(async () => waiting.forEach((answer) => answer()));
  await flush();
};
const button = (label: string) =>
  [...document.querySelectorAll("button")].find((item) =>
    item.textContent?.startsWith(label),
  )!;
const tap = async (label: string) => {
  await act(async () => button(label).click());
};
const field = () =>
  document.querySelector<HTMLInputElement>(
    'input[placeholder="50k, 2.5 lakh, 1 cr"]',
  );
async function type(text: string) {
  const input = field()!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const sent = (path: string) =>
  vi
    .mocked(fetch)
    .mock.calls.filter(
      ([url, init]) => String(url).endsWith(path) && init?.method === "POST",
    )
    .map(([, init]) => JSON.parse(String(init?.body)));
async function open() {
  await act(async () =>
    root.render(
      <LeadSheet
        leadId={ONE}
        me={null}
        intent="log"
        onClose={() => undefined}
        onChanged={() => undefined}
      />,
    ),
  );
  await flush();
}
async function question() {
  await open();
  await tap("We talked");
}
/** The sheet left, then opened from the start; what it kept stays or not. */
async function leave({ kept }: { kept: boolean }) {
  await act(async () => root.unmount());
  root = createRoot(host);
  resetBackCloseForTests();
  if (!kept) localStorage.clear();
}
const save = async () => {
  await tap("Save");
  await flush();
};
const ASKED = "Did a price come up?";

describe("Did a price come up? after a call", () => {
  it("is skipped without a word, and Save is as it was", async () => {
    await question();
    expect(document.body.textContent).toContain(`${ASKED} (optional)`);
    expect(field()).toBeNull();
    await save();
    expect(sent("/dispose")).toHaveLength(1);
    expect(sent("/dispose")[0]).toMatchObject({ connected: true });
    expect(sent("/dispose")[0]).not.toHaveProperty("price");
  });

  it("leaves every follow-up time where it was", async () => {
    const times = () =>
      [...document.querySelectorAll("button")]
        .map((item) => item.textContent ?? "")
        .filter((label) =>
          /^(In |This |Tomorrow|Tonight|Next |Pick|Another)/.test(label),
        );
    more = { takes_price: false };
    await question();
    const before = times();
    expect(before.length).toBeGreaterThan(3);
    await leave({ kept: false });
    more = {};
    await question();
    expect(times()).toEqual(before);
    await tap("I quoted");
    expect(times()).toEqual(before);
  });

  it("reads the amount back and sends it with the answer", async () => {
    await question();
    await tap("I quoted");
    await type("2.5 lakh");
    expect(document.body.textContent).toContain("₹2,50,000 · 2.5 lakh");
    await save();
    expect(sent("/dispose")[0].price).toEqual({
      said: "quoted",
      amount: 250_000,
    });
    // Talk is never revenue.
    expect(sent("/dispose")[0]).not.toHaveProperty("deal_value");
    expect(sent("/dispose")[0]).not.toHaveProperty("won_amount");
  });

  it("asks what a bare number means, in one tap", async () => {
    await question();
    await tap("They said a budget");
    await type("50");
    const choices = document.querySelectorAll('[aria-live="polite"] button');
    expect([...choices].map((item) => item.textContent)).toEqual([
      "₹50",
      "thousand",
      "lakh",
      "crore",
    ]);
    await act(async () => (choices[1] as HTMLButtonElement).click());
    expect(document.body.textContent).toContain("₹50,000");
    await save();
    expect(sent("/dispose")[0].price).toEqual({
      said: "budget",
      amount: 50_000,
    });
  });

  it("never holds Save back over an amount it can't read", async () => {
    await question();
    await tap("They said a budget");
    await type("2 to 3 lakh");
    expect(document.body.textContent).toContain("Kept as you wrote it");
    await save();
    expect(sent("/dispose")[0].price).toEqual({
      said: "budget",
      words: "2 to 3 lakh",
    });
  });

  it("says No, and takes an answer back", async () => {
    await question();
    await tap("I quoted");
    await tap("I quoted");
    expect(field()).toBeNull();
    // "No answer" and "Not connected" are other buttons: the pill is exact.
    const no = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "No",
    )!;
    await act(async () => no.click());
    expect(field()).toBeNull();
    await save();
    expect(sent("/dispose")[0].price).toEqual({ said: "none" });
  });

  it("keeps what was picked when the question is left and opened again", async () => {
    await question();
    await tap("I quoted");
    await type("75k");
    await flush();
    await leave({ kept: true });
    // Straight back to the picks: We talked is remembered too.
    await open();
    expect(field()?.value).toBe("75k");
    await save();
    expect(sent("/dispose")[0].price).toEqual({
      said: "quoted",
      amount: 75_000,
    });
  });

  it("sends no kept price to a server that stopped taking it", async () => {
    await question();
    await tap("I quoted");
    await type("75k");
    await leave({ kept: true });
    more = { takes_price: undefined };
    await open();
    await save();
    expect(sent("/dispose")).toHaveLength(1);
    expect(sent("/dispose")[0]).not.toHaveProperty("price");
  });

  it("isn't asked of a call nobody answered", async () => {
    await question();
    expect(document.body.textContent).toContain(ASKED);
    await leave({ kept: false });
    await open();
    expect(document.body.textContent).not.toContain(ASKED);
    await tap("Not connected");
    await flush();
    expect(document.body.textContent).not.toContain(ASKED);
    expect(sent("/dispose")[0]).not.toHaveProperty("price");
  });

  it("isn't there for a server that doesn't keep it", async () => {
    more = { takes_price: undefined };
    await question();
    expect(document.body.textContent).not.toContain(ASKED);
    await save();
    expect(sent("/dispose")[0]).not.toHaveProperty("price");
  });

  it("offers what the report heard with its words, and never fills it in", async () => {
    more = { events: [recorded] };
    facts = [quotedInCall];
    await question();
    await factsArrive();
    const heard = () =>
      document.querySelector<HTMLButtonElement>(
        '[data-sx-feature="after_call_price_heard"]',
      );
    // Read after the question opened: nothing on screen moves by itself.
    expect(heard()).toBeNull();
    await tap("I quoted");
    expect(field()!.value).toBe("");
    expect(heard()!.textContent).toBe(
      "Use quoted ₹2.5 lakh“It comes to two and a half lakh in all”",
    );
    await act(async () => heard()!.click());
    expect(field()!.value).toBe("₹2.5 lakh");
    expect(heard()).toBeNull();
    await save();
    expect(sent("/dispose")[0].price).toEqual({
      said: "quoted",
      amount: 250_000,
    });
  });

  it("sends nothing the report heard that nobody took", async () => {
    more = { events: [recorded] };
    facts = [quotedInCall];
    await question();
    await factsArrive();
    await save();
    expect(sent("/dispose")[0]).not.toHaveProperty("price");
  });

  it("reads no report of its own without a recorded call to ask about", async () => {
    const reads = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url).includes("/call-data/leads/"))
        .length;
    // The lead's own page reads it once (call-facts.tsx).
    await question();
    const own = reads();
    await leave({ kept: false });
    vi.mocked(fetch).mockClear();
    more = { events: [recorded] };
    await question();
    expect(reads()).toBe(own + 1);
  });
});

describe("the price question in the trade's words", () => {
  const block = () =>
    document.querySelector('[data-sx-feature="after_call_price"]')!;
  const pills = () =>
    [...block().querySelectorAll('[role="group"] button')].map(
      (item) => item.textContent,
    );

  it("asks a builder for the budget, and an answer means the same", async () => {
    words = FLAT;
    await question();
    expect(block().firstElementChild?.textContent).toBe(
      "What budget did they say? (optional)",
    );
    expect(pills()).toEqual(["None", "Their budget", "I quoted"]);
    await tap("None");
    await save();
    expect(sent("/dispose")[0].price).toEqual({ said: "none" });
  });

  it("puts what was quoted first where a fee is told", async () => {
    words = { ask: "Which fee did you tell them?", said: "quoted" };
    await question();
    expect(pills()).toEqual(["None", "I quoted", "Their budget"]);
    await tap("I quoted");
    await type("45k");
    await save();
    expect(sent("/dispose")[0].price).toEqual({
      said: "quoted",
      amount: 45_000,
    });
  });

  it.each([
    ["nothing is known", { trade: null, ask: null, said: null }],
    ["the server doesn't know the question", null],
    ["the answer makes no sense", { ask: "x".repeat(200), said: "quoted" }],
  ])("is as it was while %s", async (_, answer) => {
    words = answer;
    await question();
    expect(document.body.textContent).toContain(`${ASKED} (optional)`);
    expect(pills()).toEqual(["No", "They said a budget", "I quoted"]);
  });

  it("changes nothing under the finger, and has the words the next time", async () => {
    words = new Promise<void>((resolve) => {
      wordsArrive = resolve;
    });
    await question();
    const before = block().innerHTML;
    expect(before).toContain(ASKED);
    await act(async () => wordsArrive!());
    await flush();
    expect(block().innerHTML).toBe(before);
    await leave({ kept: false });
    await question();
    expect(block().textContent).toContain("What budget did they say?");
    // Known already: not asked for with every lead.
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url).endsWith("/words")),
    ).toHaveLength(1);
  });

  it("asks for no words where the question can't come up", async () => {
    words = FLAT;
    more = { takes_price: undefined };
    await question();
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(([url]) => String(url).endsWith("/words")),
    ).toBe(false);
  });
});

describe("the price on the lead", () => {
  const price = {
    said: "quoted",
    amount: 250_000,
    at: "2026-12-24T06:30:00Z",
    by_person_id: "55555555-5555-4555-8555-555555555555",
    by_name: "Asha Patil",
  };
  const changed = vi.fn();
  async function lead(with_: Partial<LeadDetail>) {
    more = with_;
    changed.mockClear();
    await act(async () =>
      root.render(
        <LeadCard
          detail={detail()}
          me={{
            person_id: ME,
            name: "Seller",
            role: "member",
            can_manage: false,
          }}
          onChanged={changed}
          outcome={<section>How did the call go?</section>}
          afterCall={null}
        />,
      ),
    );
    await flush();
  }
  const line = () =>
    document.querySelector<HTMLElement>('[data-sx-feature="lead_price"]');

  it("says what, when and by whom", async () => {
    await lead({ price });
    expect(line()!.textContent).toContain("Quoted ₹2.5 lakh");
    expect(line()!.textContent).toContain("24 Dec");
    expect(line()!.textContent).toContain("Asha Patil");
  });

  it("is corrected in a sheet, one request, the lead read from its answer", async () => {
    await lead({ price });
    await act(async () => line()!.click());
    await flush();
    expect(field()!.value).toBe("₹2.5 lakh");
    await type("2.25 lakh");
    await save();
    const [body, ...rest] = sent(`/leads/${ONE}/price`);
    expect(rest).toEqual([]);
    expect(body).toMatchObject({ said: "quoted", amount: 225_000 });
    expect(body.command_id).toBeTruthy();
    expect(changed).toHaveBeenCalledOnce();
  });

  it("is kept on the phone without internet, and the sheet closes", async () => {
    setWriteIdentity("p-asha:t-homes");
    try {
      await lead({ price });
      await act(async () => line()!.click());
      await flush();
      const online = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        if (init?.method === "POST") throw new TypeError("Failed to fetch");
        return online(input, init);
      });
      await type("2.25 lakh");
      await save();
      expect(unsentWrites().map((item) => item.label)).toEqual(["A price"]);
      expect(field()).toBeNull();
      expect(changed).not.toHaveBeenCalled();
    } finally {
      resetWrites();
    }
  });

  it("is no change when the same amount is typed another way", async () => {
    await lead({ price });
    await act(async () => line()!.click());
    await flush();
    await type("2,50,000");
    await save();
    expect(sent(`/leads/${ONE}/price`)).toEqual([]);
    expect(field()).toBeNull();
  });

  it("is taken off again", async () => {
    await lead({ price });
    await act(async () => line()!.click());
    await flush();
    await tap("Take it off");
    await flush();
    expect(sent(`/leads/${ONE}/price`)[0]).toMatchObject({ said: "removed" });
  });

  it("is only read by whoever can't change the lead", async () => {
    await lead({ price, can_edit: false });
    expect(line()).toBeNull();
    expect(document.body.textContent).toContain("Quoted ₹2.5 lakh");
    expect(
      document.querySelector('[data-sx-feature="lead_price_add"]'),
    ).toBeNull();
  });

  it("is added from Details when there is none, and says nothing before", async () => {
    await lead({});
    expect(document.body.textContent).not.toContain("Quoted");
    const add = document.querySelector<HTMLButtonElement>(
      '[data-sx-feature="lead_price_add"]',
    )!;
    await act(async () => add.click());
    await flush();
    expect(document.body.textContent).toContain("Who said it?");
    expect(button("Save").disabled).toBe(true);
    await tap("They said a budget");
    await type("1 cr");
    await save();
    expect(sent(`/leads/${ONE}/price`)[0]).toMatchObject({
      said: "budget",
      amount: 10_000_000,
    });
  });

  it("gives way to what a Won lead was worth", async () => {
    await lead({
      price,
      lead: { ...detail().lead, stage: "won", stage_label: "Won" },
    });
    expect(document.body.textContent).not.toContain("Quoted ₹2.5 lakh");
  });
});
