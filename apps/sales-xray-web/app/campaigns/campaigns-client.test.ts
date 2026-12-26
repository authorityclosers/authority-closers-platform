import { expect, it } from "vitest";

import {
  campaignLine,
  rupees,
  sentence,
  type Advice,
  type Board,
  type CampaignView,
} from "./campaigns-client";
import { outline, widths } from "./streams";

const campaign = (
  key: string,
  name: string,
  amount: number,
  leads: number,
  good: number,
  sales = 0,
): CampaignView => ({
  key,
  platform: key.startsWith("meta") ? "meta" : "google",
  name,
  spend: { currency: "INR", amount },
  leads,
  good,
  sales,
  untouched: 0,
  perLead: leads ? amount / leads : null,
  perGood: good ? amount / good : null,
  perSale: sales ? amount / sales : null,
});

const board = (advice: Partial<Advice>, campaigns: CampaignView[]): Board => ({
  days: 30,
  currency: "INR",
  advice: {
    kind: "nothing",
    stop: null,
    feed: null,
    leads: 0,
    good: 0,
    untouched: 0,
    needed: 0,
    ...advice,
  },
  platforms: [],
  campaigns,
});

const two = [
  campaign("meta:1", "Festive video", 27_400, 96, 3),
  campaign("google:2", "Flats near Hinjawadi", 39_600, 58, 24, 7),
];
const all = (found: Board) => {
  const words = sentence(found);
  const title = words.title.map((part) =>
    [part.text, part.fact].filter(Boolean).join(" "),
  );
  return `${title.join(" ")} | ${words.note}`;
};

it("names what to stop and what to give more, with what each brought", () => {
  const found = board(
    { kind: "choose", stop: "meta:1", feed: "google:2" },
    two,
  );
  expect(all(found)).toBe(
    "Stop Festive video. ₹27,400 brought 3 good leads. Give Flats near Hinjawadi more. ₹39,600 brought 24 good leads. | null",
  );
  expect(sentence(found).title.map((part) => part.tone)).toEqual([
    "stop",
    "feed",
  ]);
});

it("says one side alone when only one is clear", () => {
  expect(all(board({ kind: "choose", stop: "meta:1" }, two))).toBe(
    "Stop Festive video. ₹27,400 brought 3 good leads. | null",
  );
});

it("never says stop before the numbers are enough", () => {
  for (const kind of ["early", "waiting", "none_good", "one", "even"] as const)
    expect(
      all(board({ kind, leads: 40, good: 4, untouched: 30, needed: 6 }, two)),
    ).not.toMatch(/\bstop (festive|flats)/i);
  expect(all(board({ kind: "early", good: 4, needed: 6 }, two))).toBe(
    "₹67,000 spent, 4 good leads. | 6 more good leads and your ads can be compared.",
  );
  expect(all(board({ kind: "early", good: 9, needed: 1 }, two))).toContain(
    "1 more good lead and your ads can be compared",
  );
  expect(
    sentence(board({ kind: "waiting", leads: 40, untouched: 30 }, two)).link
      ?.href,
  ).toContain("view=to_call");
});

it("writes money the Indian way, and other currencies as they are", () => {
  expect(rupees({ currency: "INR", amount: 124_500.4 })).toBe("₹1,24,500");
  expect(rupees({ currency: "INR", amount: 12_45_000 }, true)).toBe("₹12.45 L");
  expect(rupees({ currency: "INR", amount: 3_40_00_000 }, true)).toBe(
    "₹3.4 Cr",
  );
  // Never rounded up to money that wasn't spent.
  expect(rupees({ currency: "INR", amount: 1_96_40_000 }, true)).toBe(
    "₹1.96 Cr",
  );
  expect(rupees({ currency: "USD", amount: 90 })).toBe("$90");
  expect(rupees({ currency: "??", amount: 90 })).toBe("?? 90");
});

it("tells one campaign in a line", () => {
  expect(campaignLine(two[0])).toBe(
    "₹27,400 brought 96 leads, 3 good, no sales",
  );
  expect(campaignLine(campaign("meta:3", "New", 900, 0, 0))).toBe(
    "₹900 spent, no lead seen here",
  );
  expect(campaignLine(campaign("meta:4", "One", 900, 1, 0, 1))).toBe(
    "₹900 brought 1 lead, none good, 1 sale",
  );
});

it("draws each stream by its share of the larger platform", () => {
  const side = (name: "meta" | "google", item: CampaignView) => ({
    ...item,
    platform: name,
    state: "on" as const,
    account: null,
    spend: [item.spend],
    readAt: null,
    problem: null,
    unnamed: 0,
    teaches: true,
  });
  const meta = side("meta", two[0]);
  const google = side("google", two[1]);
  const [spend, leads, good, sales] = widths(meta, [meta, google]);
  expect(spend).toBeCloseTo(0.48 + 0.52 * (27_400 / 39_600));
  expect(leads).toBeCloseTo(0.9);
  expect(good).toBeCloseTo(0.48 + 0.3 * (3 / 24));
  // No sale at all is thinner than the least of them.
  expect(sales).toBe(0.3);
  const other = side("google", {
    ...two[1],
    spend: { currency: "USD", amount: 400 },
  });
  // Two currencies are never held against each other.
  expect(widths(meta, [meta, other])[0]).toBe(1);
  expect(outline([1, 0.5, 0.2, 0.1])).not.toContain("NaN");
});
