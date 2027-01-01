import { expect, it } from "vitest";

import { fileName, pdfOf, wrap } from "./offer-page";
import { dayIn, dayOn, offerText, payFirst, tongueOf } from "./offer-words";
import type { OfferMade } from "./products-client";

const offer: OfferMade = {
  offer_id: "0".repeat(12),
  product_id: "a".repeat(12),
  product: "The Quiet Habit",
  version: null,
  language: "Marathi",
  languages: ["Hindi", "Marathi"],
  buyer: "Fictional Asha",
  company: "Fictional Books",
  pieces: 25,
  each: 180,
  total: 4500,
  first: 2250,
  includes: "Their name on the cover",
  last_order: "2027-01-20",
  delivery: "2027-02-01",
  until: "2027-01-15",
  ended: false,
  name_id: null,
  pay_url: "https://pay.example/abc",
  upi: null,
  payee: null,
  made_at: null,
  by_name: null,
  sent_at: null,
};

it("says an offer whole, in the buyer's language", () => {
  expect(offerText(offer, "en", true)).toBe(
    [
      "For Fictional Asha",
      "The Quiet Habit, Marathi\n25 × ₹180 = ₹4,500\nTheir name on the cover",
      "Delivery: 1 February\nPay ₹2,250 now, ₹2,250 later:\nhttps://pay.example/abc",
      "This price is for you until 15 January. Orders close on 20 January.",
      "Fictional Books",
    ].join("\n\n"),
  );
  expect(offerText(offer, "mr", true)).toContain("आता ₹2,250 द्या");
  expect(offerText(offer, "hi", true)).toContain("15 जनवरी तक");
});

it("says nothing of payment where payment isn't shown", () => {
  const upi = { ...offer, pay_url: null, upi: "books@okaxis", payee: "Books" };
  expect(offerText(upi, "en", true)).toContain(
    "₹2,250 first, ₹2,250 later\nPay ₹2,250 to books@okaxis (Books)",
  );
  for (const one of [offer, upi]) {
    const said = offerText(one, "en", false);
    expect(said).not.toMatch(/Pay|pay\.example|okaxis|2,250/);
    expect(said).toContain("₹4,500");
  }
});

it("counts the part to pay first and the days as the server does", () => {
  expect(payFirst(4975, 50)).toBe(2488);
  expect(payFirst(1, 50)).toBeNull();
  expect(payFirst(4500, null)).toBeNull();
  // 20:00 in London is the next day in India.
  const now = Date.parse("2027-01-09T20:00:00Z");
  expect(dayOn(0, now)).toBe("2027-01-10");
  expect(dayIn("2027-01-15", "mr")).toBe("15 जानेवारी");
  expect(["Hindi", "marathi", "en", "Tamil", null].map(tongueOf)).toEqual([
    "hi",
    "mr",
    "en",
    null,
    null,
  ]);
});

it("breaks a line between words, and a long word between letters", () => {
  const wide = (text: string) => [...text].length;
  expect(wrap(wide, "one two three\nfour", 7)).toEqual([
    "one two",
    "three",
    "four",
  ]);
  expect(wrap(wide, "abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
});

it("makes a PDF whose parts are where it says they are", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 0xff, 0xd9]);
  const made = pdfOf(
    jpeg,
    { width: 1654, height: 2339 },
    [{ url: "https://pay.example/a(b)", x: 0, y: 0, w: 1654, h: 2339 }],
    "ऑफर",
  );
  const text = String.fromCharCode(...made);
  expect(text.startsWith("%PDF-1.4")).toBe(true);
  expect(text).toContain("/URI (https://pay.example/a\\(b\\))");
  expect(text).toContain("/Rect [0.00 0.00 595.28 841.89]");
  const table = Number(/startxref\n(\d+)/.exec(text)![1]);
  expect(text.slice(table, table + 4)).toBe("xref");
  [...text.slice(table).matchAll(/^(\d{10}) 00000 n/gm)].forEach((one, at) =>
    expect(text.slice(Number(one[1])).startsWith(`${at + 1} 0 obj`)).toBe(true),
  );
  expect(fileName({ product: 'Tea / "Best"' })).toBe("Offer Tea Best.pdf");
});
