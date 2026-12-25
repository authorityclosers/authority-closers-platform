/**
 * A price that came up in a call (24 Dec 2026): what the seller typed as whole
 * rupees and back in words, what goes with the after-call answer, and what the
 * call's own report heard. It is talk, never revenue: a Won deal has its own
 * amount (pipeline/amount.ts, won_amount).
 */

import type { Fact } from "../call-engine/call-data-client";
import type { LeadEvent } from "./leads-client";
import { amountOf } from "./pipeline/amount";

/** What the seller answers; "removed" takes a lead's price off again. */
export type PriceAnswer = "none" | "budget" | "quoted";
export type PriceSaid = {
  said: PriceAnswer | "removed" | string;
  amount?: number | null;
  /** What was typed when it is no single amount ("2 to 3 lakh"). */
  words?: string | null;
};
/** The price that stands on a lead: whose word it is, and when. */
export type LeadPrice = PriceSaid & {
  at: string;
  by_person_id?: string | null;
  by_name?: string | null;
  by_photo_url?: string | null;
};
/** The question as it stands on screen. */
export type PriceDraft = { said: PriceAnswer | null; text: string };

export const NO_PRICE: PriceDraft = { said: null, text: "" };
/** The longest the server keeps. */
export const PRICE_TEXT_MAX = 40;

const WHOLE = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const LAKH = 100_000;
const CRORE = 10_000_000;

/** "2.5 lakh", "1.25 crore", "50 thousand"; null where that would round it. */
function unitWords(value: number): string | null {
  for (const [size, word] of [
    [CRORE, "crore"],
    [LAKH, "lakh"],
    [1_000, "thousand"],
  ] as const)
    if (value >= size)
      return value % (size / 100) === 0 ? `${value / size} ${word}` : null;
  return null;
}

/** An amount on the lead, never rounded: "₹2.5 lakh", "₹50,000". */
export function priceWords(value: number): string {
  const words = value >= LAKH ? unitWords(value) : null;
  return `₹${words ?? WHOLE.format(value)}`;
}

/** What was typed, read back both ways: "₹2,50,000 · 2.5 lakh". */
export function readBack(value: number): string {
  const words = unitWords(value);
  return `₹${WHOLE.format(value)}${words ? ` · ${words}` : ""}`;
}

/**
 * A small number alone ("2.5", "50"): a phone's number keys have no letters,
 * so it may well be lakh. It is asked, never guessed. "₹50" says rupees;
 * "₹2.5" is no price in rupees, so it is asked too.
 */
export function bareNumber(text: string): string | null {
  // "2." is on its way to 2.5.
  const plain = text.trim().replace(/(\d)\.$/, "$1");
  const found =
    /^\d{1,3}(?:\.\d+)?$/.exec(plain)?.[0] ??
    /^(?:₹|rs\.?|inr)\s*(\d{1,3}\.\d*[1-9]\d*)$/i.exec(plain)?.[1];
  return found && Number(found) > 0 ? found : null;
}

/** What a bare number may mean, each as it would be typed. */
export function unitChoices(bare: string): { label: string; text: string }[] {
  return [
    ...(bare.includes(".") ? [] : [{ label: `₹${bare}`, text: `₹${bare}` }]),
    ...["thousand", "lakh", "crore"].map((unit) => ({
      label: unit,
      text: `${bare} ${unit}`,
    })),
  ];
}

/** Whole rupees, or null while it is empty, unclear or a bare small number. */
export function typedAmount(text: string): number | null {
  // "2,5" is as likely 2.5: a comma never stands in so small a number.
  if (bareNumber(text) || /^\D*\d,\d{1,2}\D*$/.test(text)) return null;
  return amountOf(text);
}

/** What can't be read as one amount, as typed; null for nothing, or a 0. */
export function typedWords(text: string): string | null {
  const words = text.trim().slice(0, PRICE_TEXT_MAX);
  return /[1-9\p{L}]/u.test(words.replace(/^(?:rs\b|inr\b)/i, ""))
    ? words
    : null;
}

/** What is sent: null when the question was left alone. What can't be read as
 *  one amount goes as typed; nothing here ever holds Save back. */
export function priceOf(
  draft: PriceDraft,
): { said: PriceAnswer; amount?: number; words?: string } | null {
  if (!draft.said) return null;
  if (draft.said === "none") return { said: "none" };
  const amount = typedAmount(draft.text);
  if (amount !== null) return { said: draft.said, amount };
  const words = typedWords(draft.text);
  return words ? { said: draft.said, words } : { said: draft.said };
}

/** "Quoted ₹2.5 lakh", "Budget “2 to 3 lakh”"; without an amount, only that a
 *  price came up. Null for "No" and for one taken off. */
export function priceLine(price: PriceSaid | null | undefined): string | null {
  if (!price || (price.said !== "budget" && price.said !== "quoted"))
    return null;
  const quoted = price.said === "quoted";
  const shown = price.amount
    ? priceWords(price.amount)
    : price.words
      ? `“${price.words}”`
      : null;
  if (!shown) return quoted ? "Quoted a price" : "They said a budget";
  return `${quoted ? "Quoted" : "Budget"} ${shown}`;
}

/* ---------- what the call's report heard ---------- */

export type HeardPrice = {
  said: "budget" | "quoted";
  amount: number;
  /** The words it came from. */
  quote: string;
  submissionId: string | null;
};

const HEARD: Record<string, HeardPrice["said"]> = {
  "money.budget": "budget",
  "money.price_quoted": "quoted",
};
const QUOTE_MAX = 160;

function short(quote: string): string {
  const said = quote.replace(/\s+/g, " ").trim();
  if (said.length <= QUOTE_MAX) return said;
  const cut = said.slice(0, QUOTE_MAX);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 80 ? cut.lastIndexOf(" ") : QUOTE_MAX)}…`;
}

/**
 * The single rupee amounts a lead's calls hold, with the words each came from.
 * Not a range, another currency or so much a month: those are no one price.
 * With a call given, only what was said in that call.
 */
export function heardPrices(
  facts: readonly Fact[],
  submissionId?: string,
): HeardPrice[] {
  const found: HeardPrice[] = [];
  for (const fact of facts) {
    const said = HEARD[fact.type];
    const { value } = fact;
    const quote = fact.evidence?.find((item) => item.quote?.trim())?.quote;
    const amount = Number(value?.lower);
    if (
      !said ||
      !quote ||
      fact.status === "rejected" ||
      value.interval_shape !== "point" ||
      (value.currency_code != null && value.currency_code !== "INR") ||
      value.unit != null ||
      value.period != null ||
      value.cadence != null ||
      !Number.isInteger(amount) ||
      amount < 1 ||
      (submissionId && fact.call.submission_id !== submissionId) ||
      found.some((item) => item.said === said && item.amount === amount)
    )
      continue;
    found.push({
      said,
      amount,
      quote: short(quote),
      submissionId: fact.call.submission_id,
    });
  }
  return found.slice(0, 2);
}

/**
 * The recorded call the after-call question is about, so an older call's price
 * is never offered for this one: the phone's own call when it knows it, else
 * the lead's newest call while nobody answered for it yet.
 */
export function recordingAsked(
  events: readonly LeadEvent[],
  appCallId?: string | null,
): string | null {
  const at = events.findIndex(
    (event) =>
      event.kind === "call" &&
      !event.mistake &&
      (!appCallId || event.app_call_id === appCallId),
  );
  if (at < 0) return null;
  // Newest first: an answer above the call is the call's.
  if (
    events
      .slice(0, at)
      .some((event) => event.kind === "result" && !event.answer_undone)
  )
    return null;
  return events[at].submission_id;
}
