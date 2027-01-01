// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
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
import { ProductSheet } from "../../products/product-sheet";
import type { Product } from "../../products/products-client";
import type { CommissionPage, Rule, Seller } from "./commission-client";
import { CommissionView } from "./commission-page";
import { SPEECHES, typedRupees, writtenRupees } from "./profit-words";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ASHA = "00000000-0000-4000-8000-00000000000a";
const LEAD = "00000000-0000-4000-8000-000000000001";
const LANGUAGES = ["en", "hi", "mr"] as const;
const RULE: Rule = {
  first_percent: 10,
  repeat_percent: 5,
  start: "2026-12-01",
  pay_day: 5,
  of: "profit",
};
const seller = (more: Partial<Seller> = {}): Seller => ({
  person_id: ASHA,
  name: "Asha Fictional",
  rule: RULE,
  to_pay: 268.75,
  waiting: 0,
  paid: 0,
  next_pay_day: "2027-01-05",
  lines: [
    {
      line_id: "line-1",
      lead_id: LEAD,
      name: "meera fictional",
      what: null,
      received: 4500,
      percent: null,
      of: "profit",
      due_id: null,
      order: "first",
      commission: 268.75,
      day: "2026-12-20",
      state: "earned",
      paid_on: null,
    },
  ],
  more: 0,
  payouts: [],
  waits: [
    { lead_id: LEAD, name: "kabir fictional", what: null, received: 900 },
  ],
  ...more,
});
const page = (more: Partial<CommissionPage> = {}): CommissionPage => ({
  on: true,
  can_set: true,
  mine: null,
  choices: { repeat: "customer", lasts: "always", web: true, fee_percent: 0 },
  sellers: [],
  questions: [],
  nobody: [],
  same: [],
  profit: true,
  costs: [],
  no_profit: [],
  ...more,
});
const MUG: Product = {
  product_id: "aaaaaaaaaaa1",
  name: "Fictional Mug",
  prices: [
    { from: 1, price: 200 },
    { from: 25, price: 180 },
  ],
  versions: [
    { version_id: "big", name: "Big", price: 300, stock: null },
    { version_id: "blue", name: "Blue", price: null, stock: null },
  ],
  stock: null,
  left: null,
  resting: false,
  out: false,
  picture: null,
  link: "",
  code: "",
  group: "",
  words: "",
  usual: false,
  mark: "m",
  asked: 0,
  won: 0,
  money: 0,
};

let host: HTMLDivElement, root: Root;
let sent: { at: string; body: Record<string, unknown> }[];
let asked: string[];
let answers: Record<string, unknown>;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  phone.iPhone = false;
  sent = [];
  asked = [];
  answers = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const at = `${init.method ?? "GET"} ${String(url).replace("/v1/lead-desk/money/commission", "")}`;
      asked.push(at);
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
  document.documentElement.lang = "en";
  document.documentElement.removeAttribute("data-theme");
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
    const input = [...document.querySelectorAll("input")].find(
      (one) =>
        one.getAttribute("aria-label") === label ||
        one.closest("label")?.querySelector("span")?.textContent === label,
    );
    expect(input, label).toBeTruthy();
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });

it.each(LANGUAGES)(
  "tells a seller nothing of a cost or profit (%s)",
  async (lang) => {
    document.documentElement.lang = lang;
    const say = SPEECHES[lang];
    answers["GET "] = page({ can_set: false, choices: null, mine: seller() });
    await show();
    const words = host.textContent!;
    expect(words).toContain(say.waits);
    expect(words).toContain(say.cameIn("₹4,500"));
    expect(words).toContain("₹268.75");
    expect(words).not.toContain(say.ask);
    expect(words).not.toContain("2,687");
    expect(
      document.querySelector('[data-sx-feature="commission_cost_save"]'),
    ).toBeNull();
  },
);

it.each(LANGUAGES)("asks the owner what an order cost (%s)", async (lang) => {
  document.documentElement.lang = lang;
  const say = SPEECHES[lang];
  const full = page({
    costs: [
      {
        lead_id: LEAD,
        due_id: "due-1",
        name: "meera fictional",
        what: null,
        agreed: 4400,
        received: 3300,
        guess: 1812.5,
      },
    ],
    no_profit: [
      { lead_id: LEAD, due_id: "due-2", name: "kabir fictional", agreed: 900 },
    ],
  });
  answers["GET "] = full;
  answers["POST /cost"] = { ...full, costs: [] };
  answers["POST /seen"] = { ...full, costs: [], no_profit: [] };
  await show();
  expect(host.textContent).toContain(say.ask);
  expect(host.textContent).toContain(say.guess);
  expect(host.querySelector<HTMLInputElement>("form input")!.value).toBe(
    "1,812.50",
  );
  expect(host.textContent).toContain(say.none("Kabir Fictional"));
  await type(say.all, "2,400.50");
  await press("commission_cost_save");
  await press("commission_no_profit_read");
  expect(sent.map((one) => one.body)).toEqual([
    { lead_id: LEAD, due_id: "due-1", cost: 2400.5 },
    { due_id: "due-2" },
  ]);
  expect(host.textContent).not.toContain(say.ask);
});

it.each(LANGUAGES)(
  "offers the profit beside the money received (%s)",
  async (lang) => {
    document.documentElement.lang = lang;
    const say = SPEECHES[lang];
    const row = seller({
      rule: { ...RULE, of: "received" },
      lines: [],
      waits: [],
    });
    answers["GET "] = page({ sellers: [row], profit: false });
    answers[`GET /${ASHA}`] = row;
    answers[`PUT /${ASHA}/rule`] = row;
    await show();
    await press("commission_seller_open");
    await press("commission_rule_open");
    const words = () => document.body.textContent!;
    // Of the money received: one choice more, and nothing else.
    expect(words()).toContain(say.received);
    expect(words()).not.toContain(say.honest);
    await press("commission_rule_of", say.profit);
    expect(words()).toContain(say.honest);
    await press("commission_rule_save");
    expect(sent[0].body).toMatchObject({ of: "profit", first_percent: 10 });
  },
);

it("speaks of costs in the settings only where somebody earns of the profit", async () => {
  answers["GET "] = page({ profit: false });
  answers["PUT "] = page();
  await show();
  await press("commission_settings");
  expect(
    document.querySelector('[data-sx-feature="commission_choice_costs"]'),
  ).toBeNull();
  await act(async () => root.unmount());
  root = createRoot(host);
  answers["GET "] = page();
  await show();
  await press("commission_settings");
  await press("commission_choice_costs", SPEECHES.en.adminsYes);
  await press("commission_choices_save");
  expect(sent[0].body).toMatchObject({ cost_admins: true });
});

it("lets the owner put an order’s cost right on its line", async () => {
  const line = { ...seller().lines[0], percent: 10, due_id: "due-1" };
  const row = seller({ lines: [line], waits: [] });
  answers["GET "] = page({ sellers: [row] });
  answers[`GET /${ASHA}`] = row;
  answers["POST /cost"] = page({ sellers: [row] });
  await show();
  await press("commission_seller_open");
  expect(document.body.textContent).toContain("10% of the profit on ₹4,500");
  await press("commission_line_open");
  await press("commission_cost_change");
  // Once open it still says what is asked.
  expect(document.body.textContent).toContain(SPEECHES.en.ask);
  await type(SPEECHES.en.all, "1500");
  await press("commission_cost_save");
  expect(sent[0].body).toEqual({
    lead_id: LEAD,
    due_id: "due-1",
    cost: 1500,
  });
});

const product = (commission: "cost" | "earn" | null) =>
  act(async () =>
    root.render(
      <ProductSheet
        product={MUG}
        pieces={1}
        days={90}
        canChange={commission === "cost"}
        commission={commission}
        onPage={() => undefined}
        onClose={() => undefined}
      />,
    ),
  );

it.each(LANGUAGES)(
  "writes a cost by the steps of the price (%s)",
  async (lang) => {
    document.documentElement.lang = lang;
    const say = SPEECHES[lang];
    answers["GET /products/aaaaaaaaaaa1/cost"] = {
      steps: [],
      versions: [],
      order: 0,
    };
    answers["PUT /products/aaaaaaaaaaa1/cost"] = {
      steps: [],
      versions: [],
      order: 0,
    };
    await product("cost");
    await press("product_cost_open");
    expect(document.body.textContent).toContain(say.hidden);
    await type(`${say.piece} 1, ₹`, "100");
    await type(`${say.piece} 2, ₹`, "70.50");
    await type("Big, ₹", "150");
    await type(`${say.order}, ₹`, "50");
    await press("product_cost_save");
    expect(sent[0].body).toEqual({
      steps: [
        { from: 1, cost: 100 },
        { from: 25, cost: 70.5 },
      ],
      versions: [{ version_id: "big", cost: 150 }],
      order: 50,
    });
  },
);

it.each(LANGUAGES)(
  "says what a piece earns at each price (%s)",
  async (lang) => {
    document.documentElement.lang = lang;
    const say = SPEECHES[lang];
    answers["GET /products/aaaaaaaaaaa1/earn"] = {
      steps: [
        { version_id: null, from: 1, first: 5, repeat: 2.5 },
        { version_id: null, from: 25, first: 10.75, repeat: 5.37 },
        { version_id: "big", from: 1, first: 12, repeat: 12 },
      ],
    };
    await product("earn");
    const words = () => document.body.textContent!;
    expect(words()).toContain(say.earn("₹5"));
    expect(words()).toContain(say.earn("₹10.75"));
    expect(words()).toContain(say.again("₹5.37"));
    expect(words()).not.toContain(say.costs);
    await press("product_version", "Big");
    expect(words()).toContain(say.earn("₹12"));
    await press("product_version", "Blue");
    expect(words()).toContain(say.earn("₹10.75"));
  },
);

it("asks for nothing where nobody earns of the profit, and in the iPhone app", async () => {
  await product(null);
  expect(asked).toEqual([]);
  phone.iPhone = true;
  await act(async () => root.unmount());
  root = createRoot(host);
  await product("earn");
  await act(async () => root.unmount());
  root = createRoot(host);
  await product("cost");
  expect(asked).toEqual([]);
  expect(
    document.querySelector('[data-sx-feature="product_cost_open"]'),
  ).toBeNull();
});

it("reads rupees with paise, and says everything in each language", () => {
  expect([
    typedRupees("₹1,812.50"),
    typedRupees("0"),
    typedRupees("1.234"),
    typedRupees(""),
  ]).toEqual([1812.5, 0, null, null]);
  expect([149.5, 80, 125000].map(writtenRupees)).toEqual([
    "149.50",
    "80",
    "1,25,000",
  ]);
  for (const lang of ["hi", "mr"] as const)
    for (const [key, words] of Object.entries(SPEECHES[lang]))
      if (typeof words === "string")
        expect(words, key).not.toBe(SPEECHES.en[key as "ask"]);
});

it.each(["light", "dark"])(
  "keeps every new part on a phone of 360 px, %s",
  async (theme) => {
    document.documentElement.setAttribute("data-theme", theme);
    vi.stubGlobal("innerWidth", 360);
    answers["GET "] = page({ can_set: false, choices: null, mine: seller() });
    await show();
    expect(host.textContent).toContain(SPEECHES.en.waits);
    // The new rules hold no width of their own and take every colour from the theme.
    for (const [file, names] of [
      [
        "money/commission/commission.module.css",
        [".cost {", ".cost p {", ".recost {"],
      ],
      [
        "products/product-sheet.module.css",
        [".earn {", ".lines .earn {", ".costs .pair"],
      ],
    ] as const) {
      const css = readFileSync(resolve("app/leads", file), "utf8");
      for (const name of names) {
        const at = css.indexOf(`\n${name}`);
        expect(at, name).toBeGreaterThan(-1);
        const rule = css.slice(at, css.indexOf("}", at));
        expect(rule).not.toMatch(/(^|[^-])width:|#[0-9a-f]{3,8}\b|rgba?\(/i);
        for (const [, colour] of rule.matchAll(/[^-]color: ([^;]+);/g))
          expect(colour).toMatch(/^var\(--/);
      }
    }
  },
);

it("wraps a long seller name in both commission pickers", () => {
  const css = readFileSync(
    resolve("app/leads/money/commission/commission.module.css"),
    "utf8",
  );
  for (const selector of [".ask button", ".turn button"]) {
    const rule = css.split("}").find((block) => {
      const [selectors] = block.replace(/\/\*[^]*?\*\//g, "").split("{");
      return selectors.split(",").some((part) => part.trim() === selector);
    });
    expect(rule, selector).toMatch(/overflow-wrap:\s*anywhere\s*;/);
  }
});
