/**
 * A new company's one way (/v1/lead-desk/company-start): what its website says,
 * each fact to keep or correct, then what Founders Brain still asks. Every write
 * answers with the whole state, so the page never reads twice.
 */

import { ask, type Sender } from "../company/company-client";

export type StartStep = "found" | "brain" | "leads" | "done";
export type FactId =
  | "name"
  | "about"
  | "offers"
  | "address"
  | "phone"
  | "email"
  | "hours"
  | "links";
export type Fact = Readonly<{
  id: FactId;
  value: string;
  source: "website" | "you";
  kept: boolean;
}>;
export type Start = Readonly<{
  /** Null: this company was here before the one way. */
  step: StartStep | null;
  host: string | null;
  /** Whether its page opened; null while nobody has looked. */
  reached: boolean | null;
  /** The address is our guess from the name: they say whether it is theirs. */
  guessed: boolean;
  /** A contact page is there to read as well. */
  more: boolean;
  facts: readonly Fact[];
  questions: readonly Readonly<{ id: string; text: string }>[];
  /** How many facts and answers the brain holds. */
  knows: number;
  brain_on: boolean;
}>;

const BASE = "/v1/lead-desk/company-start";
/** A slow website may take its whole time; then the server says so itself. */
const LOOK_MS = 32_000;

export const readStart = (signal?: AbortSignal) =>
  ask<Start>(BASE, "GET", undefined, signal);

/** Without an address the server looks for a page under the company's name. */
export const findWebsite = (address: string | null, sender?: Sender | null) =>
  ask<Start>(
    `${BASE}/find`,
    "POST",
    address ? { address } : {},
    undefined,
    sender,
    LOOK_MS,
  );
export const findMore = (sender?: Sender | null) =>
  ask<Start>(`${BASE}/find/more`, "POST", {}, undefined, sender, LOOK_MS);
export const sayOurs = (ours: boolean, sender?: Sender | null) =>
  ask<Start>(
    `${BASE}/${ours ? "ours" : "not-ours"}`,
    "POST",
    {},
    undefined,
    sender,
  );
export const changeFact = (
  id: FactId,
  change: Readonly<{ value?: string; kept?: boolean }>,
  sender?: Sender | null,
) => ask<Start>(`${BASE}/facts/${id}`, "PUT", change, undefined, sender);
export const keepFacts = (sender?: Sender | null) =>
  ask<Start>(`${BASE}/keep`, "POST", {}, undefined, sender);
export const goStep = (step: StartStep, sender?: Sender | null) =>
  ask<Start>(`${BASE}/step`, "POST", { step }, undefined, sender);

const HOST =
  /^(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})(?:[/?#].*)?$/i;
/** "Dr. Rao" and "A.B. Traders" are names, "asha@x.in" is a mail address. */
const NO_ENDING = /\.(?:ltd|pvt|llp|inc|jpg|png|pdf)$/i;

/** The address in what was typed, or null when it is a name. */
export function websiteIn(typed: string): string | null {
  const text = typed.trim();
  const found = HOST.exec(text);
  if (!found || NO_ENDING.test(found[1])) return null;
  return text;
}

/** A name to begin with: neelmoti-homes.in is Neelmoti Homes. */
export function nameOfWebsite(address: string): string {
  const host = (HOST.exec(address.trim())?.[1] ?? "").replace(/^www\./i, "");
  return host
    .split(".")[0]
    .split("-")
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(" ")
    .slice(0, 80);
}
