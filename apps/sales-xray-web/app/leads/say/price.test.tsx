/**
 * A special price: asked from the lead, answered by the owner, and a no that
 * says no more than no. A fake server with made-up prices.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { priceLine, specialText } from "./price-words";
import { PriceSheet } from "./price-sheet";
import type { LeadPrices, SpecialPrice } from "./say-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const special = (more: Partial<SpecialPrice> = {}): SpecialPrice => ({
  id: "s1",
  state: "waits",
  product_id: null,
  product: "Fictional Lamp",
  pieces: 100,
  asked: 170,
  each: null,
  until: null,
  by: "Rohan",
  asked_at: "2026-12-27T08:00:00Z",
  mine: true,
  ...more,
});
const prices = (more: Partial<LeadPrices> = {}): LeadPrices => ({
  can_ask: true,
  can_answer: false,
  products: [{ product_id: "p1", name: "Fictional Lamp" }],
  last_day: "2027-01-03",
  asked: [],
  ...more,
});

let host: HTMLDivElement;
let root: Root;
let answers: unknown[];
const calls: { path: string; method: string; body: Record<string, unknown> }[] =
  [];
const saved = vi.fn();

beforeEach(() => {
  calls.length = 0;
  saved.mockClear();
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit = {}) => {
      calls.push({
        path,
        method: init.method ?? "GET",
        body: init.body ? JSON.parse(String(init.body)) : {},
      });
      return new Response(JSON.stringify(answers.shift()), { status: 200 });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const show = () =>
  act(async () =>
    root.render(
      <PriceSheet lead="L1" open onClose={() => undefined} onSaved={saved} />,
    ),
  );
const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (one) => one.textContent?.trim() === name,
  );
const press = async (name: string) => {
  expect(button(name), name).toBeDefined();
  await act(async () => button(name)!.click());
};
const type = async (feature: string, words: string) => {
  const field = document.querySelector<HTMLInputElement>(
    `[data-sx-feature="${feature}"]`,
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, words);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

it("takes pieces and a price to the founder", async () => {
  answers = [prices(), prices({ asked: [special()] })];
  await show();
  await type("say_price_pieces", "100");
  await type("say_price_each", "170");
  expect(document.body.textContent).toContain("₹17,000");
  await press("Ask the founder");
  expect(calls[1]).toMatchObject({
    path: "/v1/lead-desk/leads/L1/say/price",
    method: "POST",
    body: { pieces: 100, each: 170, product_id: "p1" },
  });
  expect(document.body.textContent).toContain("Waiting for your founder");
  expect(button("Take it back")).toBeDefined();
  expect(saved).toHaveBeenCalledTimes(1);
});

it("the owner says yes, no, or gives another price with a last day", async () => {
  const owner = { can_ask: false, can_answer: true };
  answers = [
    prices({ ...owner, asked: [special({ mine: false })] }),
    prices({
      ...owner,
      asked: [
        special({
          mine: false,
          state: "other",
          each: 180,
          until: "2027-01-03",
        }),
      ],
    }),
  ];
  await show();
  expect(button("Yes, ₹170 each")).toBeDefined();
  expect(button("No")).toBeDefined();
  await press("Another price");
  await type("say_price_other_each", "180");
  await press("Give ₹180 each");
  expect(calls[1]).toMatchObject({
    path: "/v1/lead-desk/leads/L1/say/price/s1/answer",
    body: { answer: "other", each: 180, until: "2027-01-03" },
  });
  expect(document.body.textContent).toContain(
    "₹180 each for 100 or more, until 3\u00a0Jan",
  );
  expect(document.body.textContent).toContain("Only for this lead");
});

it("a no says nothing more", async () => {
  answers = [prices({ asked: [special({ state: "no" })] })];
  await show();
  expect(document.body.textContent).toContain("Your founder said no");
  expect(document.body.textContent).toContain("The usual price stands");
  expect(document.body.textContent).not.toMatch(/low|least|minimum|₹/i);
  expect(priceLine(special({ state: "no", asked: 90 }))).toBe(
    priceLine(special({ state: "no", asked: 150 })),
  );
  expect(specialText("Asha", { did: "no", pieces: 100 })).toEqual({
    title: "Asha said no to a special price",
    detail: undefined,
  });
});

it("the owner gives another answer in place of the one that stands", async () => {
  const owner = { can_ask: false, can_answer: true };
  const given = { mine: false, state: "yes", each: 170, until: "2027-01-02" };
  answers = [
    prices({ ...owner, asked: [special(given as Partial<SpecialPrice>)] }),
    prices({ ...owner, asked: [special({ mine: false, state: "no" })] }),
  ];
  await show();
  expect(button("No")).toBeUndefined();
  await press("Change the answer");
  await press("No");
  expect(calls[1]).toMatchObject({
    path: "/v1/lead-desk/leads/L1/say/price/s1/answer",
    body: { answer: "no", instead: true },
  });
  expect(document.body.textContent).toContain("Your founder said no");
  expect(button("Change the answer")).toBeDefined();
  expect(button("Yes, ₹170 each")).toBeUndefined();
});

it("whoever has the lead now takes back what another asked", async () => {
  answers = [
    prices({ asked: [special({ mine: false, by: "Sana" })] }),
    prices(),
  ];
  await show();
  await press("Take it back");
  expect(calls[1]).toMatchObject({
    path: "/v1/lead-desk/leads/L1/say/price/s1/back",
    method: "POST",
  });
  expect(button("Ask the founder")).toBeDefined();
});
