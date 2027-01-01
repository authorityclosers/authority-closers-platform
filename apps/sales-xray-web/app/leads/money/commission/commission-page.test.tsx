// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const replace = vi.hoisted(() => vi.fn());
const router = vi.hoisted(() => ({ push: vi.fn(), replace }));
const phone = vi.hoisted(() => ({ iPhone: false }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/leads/money/commission",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../../in-app-client", async (original) => ({
  ...(await original<typeof import("../../../in-app-client")>()),
  useIPhoneApp: () => phone.iPhone,
}));

import { resetBackCloseForTests } from "../../../ui/back-close";
import { today } from "../money-words";
import type { CommissionPage, Seller } from "./commission-client";
import { CommissionView } from "./commission-page";
import { payDayWords, signed, typedPercent } from "./commission-words";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ASHA = "00000000-0000-4000-8000-00000000000a";
const RAVI = "00000000-0000-4000-8000-00000000000b";
const LEAD = "00000000-0000-4000-8000-000000000001";
const RULE = {
  first_percent: 10,
  repeat_percent: 5,
  start: "2026-12-01",
  pay_day: 5,
};
const seller = (more: Partial<Seller> = {}): Seller => ({
  person_id: ASHA,
  name: "Asha Fictional",
  rule: RULE,
  to_pay: 1243.75,
  waiting: 0,
  paid: 0,
  next_pay_day: "2027-01-05",
  lines: [],
  more: 0,
  payouts: [],
  ...more,
});
const page = (more: Partial<CommissionPage> = {}): CommissionPage => ({
  on: true,
  can_set: false,
  mine: null,
  choices: null,
  sellers: [],
  questions: [],
  nobody: [],
  same: [],
  ...more,
});
const CHOICES = {
  repeat: "customer",
  lasts: "always",
  web: true,
  fee_percent: 0,
} as const;

let host: HTMLDivElement, root: Root;
let sent: { at: string; body: Record<string, unknown> }[];
let answers: Record<string, unknown>;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  phone.iPhone = false;
  sent = [];
  answers = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const at = `${init.method ?? "GET"} ${String(url).replace("/v1/lead-desk/money/commission", "")}`;
      if (typeof init.body === "string")
        sent.push({ at, body: JSON.parse(init.body) });
      const found = answers[at];
      return new Response(JSON.stringify(found ?? {}), {
        status: found === undefined ? 404 : 200,
      });
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
  vi.unstubAllGlobals();
  replace.mockClear();
});
const show = () => act(async () => root.render(<CommissionView />));
const press = (feature: string, words?: string) =>
  act(async () => {
    const found = [
      ...document.querySelectorAll<HTMLElement>(
        `[data-sx-feature="${feature}"]`,
      ),
    ].find((one) => !words || one.textContent?.trim() === words);
    expect(found, `${feature} ${words ?? ""}`).toBeTruthy();
    found!.click();
  });
const type = (label: string, value: string) =>
  act(async () => {
    const field = [...document.querySelectorAll("label")]
      .find((one) => one.textContent?.startsWith(label))!
      .querySelector("input")!;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("says a commission to the paisa, and one taken back with a minus", () => {
  expect([497.5, 248.75, -248.75, 0].map(signed)).toEqual([
    "₹497.50",
    "₹248.75",
    "−₹248.75",
    "₹0",
  ]);
  expect(
    ["10", "7,5", "2.25 %", "101", "", "a"].map((v) => typedPercent(v)),
  ).toEqual([10, 7.5, 2.25, null, null, null]);
  expect([1, 2, 3, 11, 22, 31].map(payDayWords)).toEqual([
    "1st",
    "2nd",
    "3rd",
    "11th",
    "22nd",
    "last day",
  ]);
});

it("shows a seller their own: the sum, the day and each payment behind it", async () => {
  answers["GET "] = page({
    mine: seller({
      waiting: 497.5,
      lines: [
        {
          line_id: "2",
          lead_id: LEAD,
          name: "meera fictional",
          what: null,
          received: -4975,
          percent: 5,
          order: "repeat",
          commission: -248.75,
          day: "2026-12-20",
          state: "back",
          paid_on: null,
        },
        {
          line_id: "1",
          lead_id: LEAD,
          name: "meera fictional",
          what: null,
          received: 4975,
          percent: 10,
          order: "first",
          commission: 497.5,
          day: "2026-12-12",
          state: "earned",
          paid_on: null,
        },
      ],
    }),
  });
  await show();
  const words = host.textContent!;
  expect(words).toContain("₹1,243.75");
  expect(words).toContain("on 5 Jan");
  expect(words).toContain("₹497.50more when customers pay");
  expect(words).toContain("10% of ₹4,975first ordercame in 12 Dec₹497.50");
  expect(words).toContain("taken back 20 Dec−₹248.75");
  // Nothing of the owner's side.
  expect(host.querySelector('[data-sx-feature="commission_settings"]')).toBe(
    null,
  );
});

it("asks the owner the open questions once, with a plain default, and switches on", async () => {
  answers["GET "] = page({ on: false, can_set: true });
  answers["PUT "] = page({ can_set: true, choices: { ...CHOICES } });
  await show();
  await press("commission_choice_repeat", "the same business");
  await press("commission_choices_save", "Switch on");
  expect(sent).toEqual([
    {
      at: "PUT ",
      body: { ...CHOICES, repeat: "business", on: true },
    },
  ]);
  expect(
    host.querySelector('[data-sx-feature="commission_settings"]'),
  ).not.toBe(null);
});

it("a seller of a company without it sees only that", async () => {
  answers["GET "] = page({ on: false });
  await show();
  expect(host.textContent).toContain("Your company hasn’t set up commission.");
  expect(
    host.querySelector('[data-sx-feature="commission_choices_save"]'),
  ).toBe(null);
});

it("is not in the iPhone app: nothing is read, and it goes back", async () => {
  phone.iPhone = true;
  await show();
  expect(fetch).not.toHaveBeenCalled();
  expect(replace).toHaveBeenCalledWith("/leads/money");
  expect(host.textContent).not.toContain("₹");
});

it("the owner sets a percent, and marks what they paid with day and reference", async () => {
  const row = seller();
  answers["GET "] = page({
    can_set: true,
    choices: { ...CHOICES },
    sellers: [{ ...row, rule: null, to_pay: 0, next_pay_day: null }],
  });
  answers[`GET /${ASHA}`] = seller({ rule: null, to_pay: 0 });
  answers[`PUT /${ASHA}/rule`] = row;
  answers[`POST /${ASHA}/paid`] = seller({ to_pay: 0, paid: 1243.75 });
  await show();
  await press("commission_seller_open");
  await press("commission_rule_save");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Write a percent",
  );
  await type("First order", "10");
  expect(document.body.textContent).toContain(
    "10% of ₹1,000 that came in is ₹100.",
  );
  await type("Repeat order", "5");
  await press("commission_rule_save");
  expect(sent[0]).toEqual({
    at: `PUT /${ASHA}/rule`,
    body: { ...RULE, start: today() },
  });
  await press("commission_pay_open");
  await type("Reference", "Fictional 42");
  await press("commission_pay_save", "Note ₹1,243.75 as paid");
  expect(sent[1].body).toMatchObject({
    amount: 1243.75,
    day: today(),
    reference: "Fictional 42",
  });
});

it("asks the owner who earns when the lead went to another seller", async () => {
  const asked = page({
    can_set: true,
    choices: { ...CHOICES },
    questions: [
      {
        lead_id: LEAD,
        due_id: "due-1",
        name: "meera fictional",
        what: null,
        received: 2500,
        people: [
          { person_id: ASHA, name: "Asha Fictional" },
          { person_id: RAVI, name: "Ravi Fictional" },
        ],
        why: "moved",
      },
      {
        lead_id: LEAD,
        due_id: "due-2",
        name: "kabir fictional",
        what: null,
        received: 1000,
        people: [],
        why: "early",
      },
    ],
  });
  answers["GET "] = asked;
  answers["POST /decide"] = { ...asked, questions: [] };
  await show();
  expect(host.textContent).toContain("Who earns on Meera Fictional?");
  expect(host.textContent).toContain(
    "₹2,500 came in, and the lead moved to another seller.",
  );
  expect(host.textContent).toContain(
    "₹1,000 came in, and they first bought before the percent began.",
  );
  await press("commission_decide", "Ravi Fictional");
  expect(sent[0].body).toEqual({
    lead_id: LEAD,
    due_id: "due-1",
    person_id: RAVI,
  });
  expect(host.textContent).not.toContain("Who earns on");
});

it("lets the owner change who earns where the answer was nobody", async () => {
  const kept = page({
    can_set: true,
    choices: { ...CHOICES },
    nobody: [
      {
        lead_id: LEAD,
        due_id: "due-1",
        name: "meera fictional",
        what: null,
        received: 2500,
        people: [
          { person_id: ASHA, name: "Asha Fictional" },
          { person_id: RAVI, name: "Ravi Fictional" },
        ],
        why: "moved",
      },
    ],
  });
  answers["GET "] = kept;
  answers["POST /decide"] = { ...kept, nobody: [] };
  await show();
  expect(host.textContent).toContain("Nobody earns on");
  await press("commission_nobody_open");
  // It is nobody already.
  expect(
    host.querySelector('[data-sx-feature="commission_decide_nobody"]'),
  ).toBe(null);
  await press("commission_decide", "Asha Fictional");
  expect(sent[0].body).toEqual({
    lead_id: LEAD,
    due_id: "due-1",
    person_id: ASHA,
  });
  expect(host.textContent).not.toContain("Nobody earns on");
});

it("asks the owner whether money by a link and a typed payment are one", async () => {
  const asked = page({
    can_set: true,
    choices: { ...CHOICES },
    same: [
      {
        lead_id: LEAD,
        pay_id: "pay-2",
        name: "meera fictional",
        amount: 4000,
        link_day: "2026-12-03",
        typed_day: "2026-12-04",
      },
    ],
  });
  answers["GET "] = asked;
  answers["POST /same"] = { ...asked, same: [] };
  await show();
  expect(host.textContent).toContain("Meera Fictional: one payment or two?");
  expect(host.textContent).toContain(
    "₹4,000 came by a payment link on 3 Dec, and ₹4,000 was written down for 4 Dec.",
  );
  await press("commission_same", "Two");
  expect(sent[0]).toEqual({
    at: "POST /same",
    body: { lead_id: LEAD, pay_id: "pay-2", same: false },
  });
  expect(host.textContent).not.toContain("one payment or two?");
});

it("lets the owner put a line right: first or repeat order", async () => {
  const line = {
    line_id: "line-1",
    lead_id: LEAD,
    name: "meera fictional",
    what: null,
    received: 4975,
    percent: 10,
    order: "first" as const,
    commission: 497.5,
    day: "2026-12-12",
    state: "earned" as const,
    paid_on: null,
  };
  const back = {
    ...line,
    line_id: "line-2",
    received: -4975,
    commission: -497.5,
    state: "back" as const,
  };
  const row = seller({ lines: [back, { ...line, line_id: "line-1" }] });
  answers["GET "] = page({
    can_set: true,
    choices: { ...CHOICES },
    sellers: [row],
  });
  answers[`GET /${ASHA}`] = row;
  answers["POST /lines/line-1/order"] = seller({
    lines: [{ ...line, order: "repeat", percent: 5, commission: 248.75 }],
  });
  await show();
  await press("commission_seller_open");
  // A line that takes one back is not turned.
  expect(
    document.querySelectorAll('[data-sx-feature="commission_line_open"]'),
  ).toHaveLength(1);
  await press("commission_line_open");
  await press("commission_line_turn", "It was a repeat order");
  expect(sent[0]).toEqual({
    at: "POST /lines/line-1/order",
    body: { order: "repeat" },
  });
  expect(document.body.textContent).toContain("5% of ₹4,975repeat order");
});
