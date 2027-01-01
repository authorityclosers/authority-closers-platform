import { expect, it } from "vitest";

import { alongOf, firstOffer } from "./offer";
import { linkAbout, linkWords } from "./pay-words";
import type { PayLink, Product } from "./products-client";
import {
  counted,
  each,
  inOrder,
  matches,
  messageOf,
  priceAt,
  steps,
  stockWords,
  whole,
} from "./products-words";
import { saleText } from "./sale-text";

const product = (part: Partial<Product> = {}): Product => ({
  product_id: "aaaaaaaaaaaa",
  name: "Fictional Book",
  prices: [
    { from: 1, price: 200 },
    { from: 100, price: 150 },
  ],
  versions: [],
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
  mark: "1",
  asked: 0,
  won: 0,
  money: 0,
  ...part,
});
const link = (part: Partial<PayLink> = {}): PayLink => ({
  link_id: "one",
  url: "https://pay.example/one",
  amount: 15_000,
  words: "",
  state: "open",
  paid: 0,
  back: 0,
  made_at: "2026-12-20T06:00:00Z",
  paid_at: null,
  ends_at: "2026-12-27T06:00:00Z",
  test: false,
  by_name: "Priya",
  ...part,
});

it("prices one piece by how many are bought, a version by its own price", () => {
  const book = product();
  expect([1, 99, 100, 5000].map((many) => priceAt(book.prices, many))).toEqual([
    200, 200, 150, 150,
  ]);
  expect(each(book, 100, { price: 320 })).toBe(320);
  expect(each(book, 100, { price: null })).toBe(150);
  expect(priceAt([], 5)).toBeNull();
});

it("offers the company's own steps, and none when no price changes", () => {
  expect(steps([product()])).toEqual([1, 100]);
  expect(steps([product({ prices: [{ from: 1, price: 9 }] })])).toEqual([]);
});

it("reads what is typed as whole numbers only", () => {
  expect(whole("₹1,20,000", 1_000_000)).toBe(120_000);
  for (const said of ["", "0", "1.5", "-4", "ten", "2000000"])
    expect(whole(said, 1_000_000)).toBeNull();
});

it("finds by any typed words and puts the most wanted first, resting last", () => {
  const all = [
    product({ product_id: "1", resting: true, asked: 50 }),
    product({ product_id: "2", asked: 1 }),
    product({ product_id: "3", asked: 4, code: "FB-3" }),
  ];
  expect(inOrder(all).map((one) => one.product_id)).toEqual(["3", "2", "1"]);
  expect(matches(all[2], "fb 3 book")).toBe(true);
  expect(matches(all[1], "lamp")).toBe(false);
});

it("says little: only what was asked, and stock only when it runs out", () => {
  expect(counted({ asked: 0, won: 0 })).toBe("");
  expect(counted({ asked: 3, won: 1 })).toBe("3 asked, 1 won");
  expect([null, 40, 3, 0].map(stockWords)).toEqual([
    null,
    null,
    "3 left",
    "None left",
  ]);
});

it("an offer carries the picture, the price for so many and what the lead remembers", () => {
  const offer = { ...firstOffer(product({ picture: "pic" })), pieces: 100 };
  const sent = alongOf(offer, true);
  expect(sent.words).toBe("Fictional Book\n100 × ₹150 = ₹15,000");
  expect(sent.thing).toMatchObject({ id: "prd_aaaaaaaaaaaa", kind: "file" });
  expect(sent.offer).toEqual({
    productId: "aaaaaaaaaaaa",
    pieces: 100,
    each: 150,
  });
  // Messenger and Instagram take the words.
  expect(alongOf(offer, false).thing).toBeNull();
});

it("a product's page goes under the words once", () => {
  const offer = firstOffer(product({ link: "https://shop.example/book" }));
  const sent = alongOf(offer, true);
  expect(sent.words).not.toContain("shop.example");
  expect(sent.thing?.fixed).toBe("https://shop.example/book");
  expect(alongOf(offer, false).words).toContain("https://shop.example/book");
  expect(messageOf(product({ words: "Printed in Pune." }), 1)).toBe(
    "Fictional Book\n₹200\n\nPrinted in Pune.",
  );
});

it("a product with versions only starts at its first version", () => {
  const box = product({
    prices: [],
    versions: [{ version_id: "s", name: "Small", price: 499, stock: null }],
  });
  expect(alongOf(firstOffer(box), true)).toMatchObject({
    words: "Fictional Book, Small\n₹499",
    offer: { versionId: "s", each: 499 },
  });
});

it("says how a payment stands, a part given back too", () => {
  expect(linkWords(link())).toBe("₹15,000 asked, not paid yet");
  expect(linkWords(link({ state: "part", paid: 5000 }))).toBe(
    "₹5,000 of ₹15,000 paid",
  );
  expect(linkWords(link({ state: "paid", paid: 15_000, back: 2000 }))).toBe(
    "₹13,000 paid, ₹2,000 given back",
  );
  expect(linkWords(link({ test: true }))).toMatch(/^Test: /);
  expect(linkAbout(link())).toBe(
    "20\u00a0Dec, Priya, works until\u00a027\u00a0Dec",
  );
});

it("the history names who did it, and the customer when they paid", () => {
  const said = { words: "Fictional Book × 100", amount: 15_000 };
  expect(saleText("Priya", { did: "wants", ...said })).toEqual({
    title: "Priya put in what they want",
    detail: "Fictional Book × 100, ₹15,000",
  });
  expect(saleText("Priya", { did: "paid", ...said }, "Won")).toEqual({
    title: "They paid ₹15,000",
    detail: "Fictional Book × 100, Won",
  });
  expect(
    saleText("Priya", { did: "wants_none", words: null, amount: null }).title,
  ).toBe("Priya took off what they want");
});
