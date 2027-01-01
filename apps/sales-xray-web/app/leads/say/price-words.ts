/** A special price in a few words, for the lead's line, its sheet and history. */

import { rupees } from "../money/money-words";
import type { SpecialPrice } from "./say-client";

/** "3 Jan", kept on one line. */
const day = (iso: string) =>
  new Date(`${iso}T12:00:00`)
    .toLocaleDateString("en-IN", { day: "numeric", month: "short" })
    .replace(" ", "\u00a0");
const count = (pieces: number) => pieces.toLocaleString("en-IN");

/** "₹180 each for 100 or more, until 3 Jan" */
export const givenWords = (one: SpecialPrice) =>
  `${rupees(one.each ?? 0)} each${one.pieces > 1 ? ` for ${count(one.pieces)} or more` : ""}${one.until ? `, until ${day(one.until)}` : ""}`;

/** "100 × ₹170 = ₹17,000" */
export const askedWords = (one: SpecialPrice) =>
  `${count(one.pieces)} × ${rupees(one.asked)} = ${rupees(one.pieces * one.asked)}`;

/** The line on the lead. A no says no more than that. */
export function priceLine(one: SpecialPrice): string {
  if (one.state === "waits")
    return `Special price asked, ${rupees(one.asked)} each`;
  if (one.state === "no") return "No special price";
  if (one.state === "ended") return "Special price ended";
  return givenWords(one);
}

export type SpecialLine = {
  did: string;
  pieces?: number | null;
  each?: number | null;
  name?: string | null;
  until?: string | null;
};

/** One line of the lead's history. */
export function specialText(who: string, line: SpecialLine) {
  const said = [
    line.each
      ? `${rupees(line.each)} each${line.pieces && line.pieces > 1 ? ` for ${count(line.pieces)}` : ""}`
      : null,
    line.name,
    line.until ? `until ${day(line.until)}` : null,
  ]
    .filter(Boolean)
    .join(", ");
  const title =
    {
      asked: `${who} asked for a special price`,
      yes: `${who} allowed a special price`,
      other: `${who} gave another price`,
      no: `${who} said no to a special price`,
      ended: `${who} ended the special price`,
      back: `${who} took back a special price`,
    }[line.did] ?? `${who} changed a special price`;
  return { title, detail: said || undefined };
}
