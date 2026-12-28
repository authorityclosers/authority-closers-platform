/** How a commission is said. */

import { dayWords, rupees } from "../money-words";
import type { Rule } from "./commission-client";

/** "₹497.50", and with a minus where it is taken back. */
export const signed = (amount: number) =>
  amount < 0 ? `−${rupees(-amount)}` : rupees(amount);

/** "10%", "7.5%". */
export const percent = (value: number) => `${Number(value.toFixed(2))}%`;

const NTH = (day: number) =>
  day === 31
    ? "last day"
    : `${day}${day % 10 === 1 && day !== 11 ? "st" : day % 10 === 2 && day !== 12 ? "nd" : day % 10 === 3 && day !== 13 ? "rd" : "th"}`;
export const payDayWords = NTH;

/** The seller's rule in one line. */
export const ruleWords = (rule: Rule) =>
  `${percent(rule.first_percent)} of a customer’s first order, ${percent(rule.repeat_percent)} of the next ones. Since ${dayWords(rule.start)}, paid on the ${NTH(rule.pay_day)} of the month.`;

/** A percent as typed: "7,5" too. Null: none, or not from 0 to `most`. */
export function typedPercent(text: string, most = 100): number | null {
  const clean = text.trim().replace(",", ".").replace(/%$/, "").trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(clean)) return null;
  const value = Number(clean);
  return value <= most ? value : null;
}
