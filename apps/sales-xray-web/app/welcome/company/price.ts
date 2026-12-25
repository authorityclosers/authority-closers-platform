/**
 * The price pad: an amount or a range as it is typed, in rupees, lakh or
 * crore. Plain sums, no screen here.
 */
import type { Count } from "./company-client";

export type Unit = "lakh" | "crore" | null;
export type Amount = Readonly<{
  digits: string;
  unit: Unit;
  /** Four figures took the Lakh key off; it comes back with fewer. */
  lakhs?: true;
  /** Where the unit is from, when nobody chose it before these figures:
   *  "given" by the question, or "tapped" with the very last key. */
  from?: "given" | "tapped";
}>;
export type Price = Readonly<{ low: Amount; high: Amount | null }>;
export type Key =
  | "0"
  | "1"
  | "2"
  | "3"
  | "4"
  | "5"
  | "6"
  | "7"
  | "8"
  | "9"
  | "."
  | "back"
  | "lakh"
  | "crore"
  | "to";

const WORTH = { lakh: 100_000, crore: 10_000_000 } as const;
/** The most the server takes. */
const MOST = 1_000_000_000_000;

export const emptyPrice = (unit: Unit): Price => ({
  low: { digits: "", unit, ...(unit ? { from: "given" as const } : {}) },
  high: null,
});

const short = (number: number) => String(+number.toFixed(2));

/** What an amount is in rupees; null while it is none yet. */
export function rupees({ digits, unit }: Amount): number | null {
  const number = Number(digits || "0");
  if (!Number.isFinite(number) || number <= 0) return null;
  return Math.round(number * (unit ? WORTH[unit] : 1));
}

/** The figures before the point. */
const length = (digits: string) => digits.split(".")[0].length;

/** Figures as they are typed or taken back. Nobody says "8,000 lakh": with
 *  Lakh pressed, four figures and more are the whole sum in rupees. */
function figures(amount: Amount, digits: string): Amount {
  const long = length(digits) > 3;
  if (amount.unit === "lakh" && long)
    return { digits, unit: null, lakhs: true };
  if (amount.lakhs && !long) return { digits, unit: "lakh", from: "given" };
  const { from, ...rest } = amount;
  return { ...rest, digits, ...(from === "given" ? { from } : {}) };
}

/** "1.5" says nothing until it is lakh or crore. */
const noUnitYet = ({ digits, unit }: Amount) => !unit && digits.includes(".");

/** A unit after the figures: "45" is 45 lakh, "45,00,000" is 45 lakh too. */
function inUnit({ digits }: Amount, unit: "lakh" | "crore"): Amount | null {
  if (length(digits) < 6) return { digits, unit, from: "tapped" };
  const part = Number(digits) / WORTH[unit];
  return Math.abs(part * 100 - Math.round(part * 100)) < 1e-6
    ? { digits: short(part), unit, from: "tapped" }
    : null;
}

/** "1 to 2 lakh" is one lakh to two, "65 to 1.2 crore" begins at 65 lakh. A
 *  unit that was only given goes along too: "1.5 to 2 crore" is no 1.5 lakh. */
function withUnit(low: Amount, high: Amount): Amount {
  const chosen = low.unit !== null && low.from !== "given";
  if (chosen || !high.unit || length(low.digits) > 3) return low;
  const more = high.digits !== "" && Number(low.digits) > Number(high.digits);
  if (!more) return { ...low, unit: high.unit, from: "given" };
  return high.unit === "crore" ? { ...low, unit: "lakh", from: "given" } : low;
}

const fits = (amount: Amount) => (rupees(amount) ?? 0) <= MOST;

/** One key on the pad. A key that makes no sense changes nothing. */
export function press(price: Price, key: Key): Price {
  const active = price.high ?? price.low;
  const change = (next: Amount): Price =>
    !fits(next)
      ? price
      : price.high
        ? { ...price, high: next }
        : { low: next, high: null };
  if (key === "to")
    return price.high || !rupees(price.low)
      ? price
      : { ...price, high: emptyPrice(price.low.unit).low };
  if (key === "back") {
    if (active.digits)
      return change(figures(active, active.digits.slice(0, -1)));
    return price.high ? { ...price, high: null } : price;
  }
  if (key === "lakh" || key === "crore") {
    // Pressed twice in a row: plain rupees. After figures it says the unit
    // that stands there already, as people do: "65 lakh". Half a rupee is no
    // price.
    if (active.unit !== key || active.from !== "tapped") {
      const next = inUnit(active, key);
      if (!next || !fits(next)) return price;
      return price.high
        ? { low: withUnit(price.low, next), high: next }
        : change(next);
    }
    return active.digits.includes(".")
      ? price
      : change({ digits: active.digits, unit: null });
  }
  const { digits, unit } = active;
  if (key === ".")
    // "1.5" may come before its Lakh; "12,500.5" is no price.
    return digits.includes(".") || (!unit && length(digits) > 3)
      ? price
      : change({ ...active, digits: `${digits || "0"}.` });
  if (digits.split(".")[1]?.length === 2) return price;
  return change(figures(active, digits === "0" ? key : digits + key));
}

/** 1250000 -> "12,50,000". */
export const grouped = (digits: string) => {
  const [whole, part] = digits.split(".");
  const sum = whole.replace(/(\d)(?=(?:\d\d)+\d$)/g, "$1,");
  return part === undefined ? sum : `${sum}.${part}`;
};

/** The amount in the unit people say it in. */
export function amountOf(value: number): Amount {
  for (const unit of ["crore", "lakh"] as const) {
    const part = value / WORTH[unit];
    if (part >= 1 && Math.abs(part * 100 - Math.round(part * 100)) < 1e-6)
      return { digits: short(part), unit };
  }
  return { digits: String(value), unit: null };
}

/** A saved answer, back on the pad. */
export const priceOf = (low: number, high: number | null): Price => ({
  low: amountOf(low),
  high: high === null ? null : amountOf(high),
});

const PER: Record<Count, string> = {
  once: "",
  month: " a month",
  year: " a year",
};

/** "₹65 to 85 lakh", "₹85 lakh to 1.2 crore", "₹9,000 a month"; "" when none. */
export function priceWords(price: Price, count: Count): string {
  const low = rupees(price.low);
  if (!low || noUnitYet(price.low)) return "";
  const high = price.high && !noUnitYet(price.high) ? rupees(price.high) : null;
  const a = amountOf(low);
  const words = (amount: Amount, unit = true) =>
    `${grouped(amount.digits)}${unit && amount.unit ? ` ${amount.unit}` : ""}`;
  if (!high || high === low) return `₹${words(a)}${PER[count]}`;
  const b = amountOf(high);
  return `₹${words(a, a.unit !== b.unit)} to ${words(b)}${PER[count]}`;
}

/** The same on the model's board, where a new line never parts an amount. */
export const boardWords = (price: Price, count: Count): string =>
  priceWords(price, count).replace(
    /(\d|to|a) (?=lakh|crore|\d|month|year)/g,
    "$1\u00a0",
  );

/** The body of the answer; a string says what is wrong; null: nothing yet. */
export function priceAnswer(
  price: Price,
  count: Count,
): { low: number; high?: number; count: Count } | string | null {
  const low = rupees(price.low);
  if (!low) return null;
  if (noUnitYet(price.low) || (price.high && noUnitYet(price.high)))
    return "Tap Lakh or Crore.";
  const high = price.high ? rupees(price.high) : null;
  if (high !== null && high < low) return "The second amount is lower.";
  // "₹50 to 2 lakh": a unit was forgotten.
  if (high !== null && high >= low * 1000)
    return "The first amount is too small.";
  return { low, ...(high ? { high } : {}), count };
}
