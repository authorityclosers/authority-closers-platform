/** How money and days are said on Money to collect, and the UPI link. */
import type { How, Pay, PersonRow } from "./money-client";

const WHOLE = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const EXACT = new Intl.NumberFormat("en-IN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const LAKH = 100_000;
const CRORE = 10_000_000;

/** One decimal, never rounded up to more than is owed: 1.99 lakh is "1.9". */
const short = (value: number) =>
  String(Math.floor(value * 10 + 1e-6) / 10).replace(/\.0$/, "");

/** A sum of amounts, to the paisa and no further. */
export const exact = (amount: number) => Math.round(amount * 100) / 100;

/** "1,20,000", "1,180.50": every rupee, and the paise when there are some. */
export const figures = (amount: number) =>
  (Number.isInteger(exact(amount)) ? WHOLE : EXACT).format(exact(amount));

/** The one big number, for the eye: "₹86,000", "₹4.8L", "₹1.2Cr". */
export function bigRupees(amount: number): string {
  if (amount >= CRORE) return `₹${short(amount / CRORE)}Cr`;
  if (amount >= LAKH) return `₹${short(amount / LAKH)}L`;
  return `₹${amount < 1000 ? figures(amount) : WHOLE.format(Math.floor(amount))}`;
}

/** All of it: "₹1,20,000", "₹1,180.50". */
export const rupees = (amount: number) => `₹${figures(amount)}`;

/** Where the row is short of room: "₹86,000", "₹1.2 L" when that is exact. */
export function rowRupees(amount: number): string {
  if (amount >= LAKH && amount % (LAKH / 10) === 0)
    return amount >= CRORE
      ? amount % (CRORE / 10) === 0
        ? `₹${short(amount / CRORE)} Cr`
        : rupees(amount)
      : `₹${short(amount / LAKH)} L`;
  return rupees(amount);
}

const zone = "Asia/Kolkata";
const DAY = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const DAY_YEAR = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** Today in India, "2026-12-26". */
export const today = (now = Date.now()) =>
  new Date(now).toLocaleDateString("en-CA", { timeZone: zone });

const noon = (day: string) => new Date(`${day}T12:00:00Z`);

/** Days from today to `day`; past ones are below zero. */
export const daysTo = (day: string, now = Date.now()) =>
  Math.round((noon(day).getTime() - noon(today(now)).getTime()) / 86_400_000);

/** `count` days from today. */
export function dayAfter(count: number, now = Date.now()): string {
  const at = noon(today(now));
  at.setUTCDate(at.getUTCDate() + count);
  return at.toISOString().slice(0, 10);
}

/** "3 Jan"; another year is said. */
export function dayWords(day: string, now = Date.now()): string {
  const near = Math.abs(daysTo(day, now)) < 300;
  return (near ? DAY : DAY_YEAR).format(noon(day));
}

/** A moment's day, in India: "today", "yesterday", "3 Jan". */
export function whenWords(iso: string, now = Date.now()): string {
  const day = today(new Date(iso).getTime());
  const away = daysTo(day, now);
  return away === 0 ? "today" : away === -1 ? "yesterday" : dayWords(day, now);
}

export type DueTone = "late" | "promised" | "quiet";

/** What matters about the day: "12 days late", "today", "in 3 days". A
 *  promise that is still ahead is said instead. */
export function dueWords(
  row: Pick<PersonRow, "due" | "days_late" | "promised">,
  now = Date.now(),
): { text: string; tone: DueTone } {
  if (row.promised) {
    const away = daysTo(row.promised, now);
    if (away >= 0)
      return {
        text:
          away === 0
            ? "promised today"
            : away === 1
              ? "promised tomorrow"
              : `promised ${dayWords(row.promised, now)}`,
        tone: "promised",
      };
  }
  if (row.days_late > 0)
    return {
      text: row.days_late === 1 ? "1 day late" : `${row.days_late} days late`,
      tone: "late",
    };
  if (!row.due) return { text: "no day set", tone: "quiet" };
  const away = daysTo(row.due, now);
  return {
    text:
      away <= 0
        ? "today"
        : away === 1
          ? "tomorrow"
          : away <= 30
            ? `in ${away} days`
            : `on ${dayWords(row.due, now)}`,
    tone: "quiet",
  };
}

export const HOW: Record<How, string> = {
  upi: "UPI",
  cash: "Cash",
  bank: "Bank",
  other: "Other",
};
export const howWords = (how: string) => HOW[how as How] ?? "Other";

/** "Cash, today, by Asha". */
export const payWords = (pay: Pick<Pay, "how" | "at" | "by">) =>
  [howWords(pay.how), whenWords(pay.at), pay.by ? `by ${pay.by}` : null]
    .filter(Boolean)
    .join(", ");

const UPI = /^[A-Za-z0-9][A-Za-z0-9._-]{1,99}@[A-Za-z][A-Za-z0-9]{1,49}$/;
export const isUpi = (text: string) => UPI.test(text.trim());

/** What one person can pay by UPI in a day at most banks: a bigger QR is
 *  refused in their app, so the screen says it first. */
export const UPI_A_DAY = 100_000;

/** NPCI's own link: any UPI app opens it with the name and the amount filled
 *  in. The person still confirms it there; it says nothing back to us. */
export function upiLink(pay: {
  upi: string;
  payee: string;
  amount: number;
  note?: string | null;
}): string {
  const part = (name: string, text: string) =>
    `${name}=${encodeURIComponent(text)}`;
  return `upi://pay?${[
    // The address itself is written as it is: some UPI apps don't read %40.
    `pa=${pay.upi}`,
    part("pn", pay.payee),
    `am=${pay.amount.toFixed(2)}`,
    "cu=INR",
    ...(pay.note ? [part("tn", pay.note.slice(0, 50))] : []),
  ].join("&")}`;
}

/** What is typed for an amount: "1,20,000", "1,180.50", "1.2 lakh", "50k";
 *  null: none. */
export function typedAmount(text: string): number | null {
  const said = text
    .toLowerCase()
    .replace(/[₹,\s]|rs\.?|\/-/g, "")
    .match(/^(\d+(?:\.\d+)?)(k|l|lac|lakh|lakhs|cr|crore|crores)?$/);
  if (!said) return null;
  const unit = said[2]?.[0];
  const times =
    unit === "k" ? 1000 : unit === "l" ? LAKH : unit === "c" ? CRORE : 1;
  const amount = exact(Number(said[1]) * times);
  return amount > 0 && amount <= 1_000_000_000 ? amount : null;
}
