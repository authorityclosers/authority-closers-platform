/** "What do I say?" on a lead (lead_desk/say on the server): the founder's
 *  approved answers, and a question to the founder from this lead. */

import { deskCall, deskSend } from "../products/products-client";

export type SayAnswer = {
  key: string;
  question: string;
  answer: string;
  /** A short piece of the answer to say; null where the answer is short itself. */
  line: string | null;
  by: string;
  approved_at: string;
  /** It answers what they asked; else it is only near. */
  fits: boolean;
};
export type SayAsk = {
  id: string;
  question: string;
  asked_at: string;
  answer: string | null;
  by: string | null;
  only_you: boolean;
  /** What to say meanwhile, once the owner's time has passed. */
  safe: string | null;
};
export type SayPage = {
  can_ask: boolean;
  can_write: boolean;
  wrote: string | null;
  answers: SayAnswer[];
  asks: SayAsk[];
};
export type SayFound = {
  answers: SayAnswer[];
  /** The question as it would go to the founder, without the buyer in it. */
  ask: string;
};
export type SayAsked = { known: SayAnswer | null; asks: SayAsk[] };
export type SaySettings = {
  on: boolean;
  hold: boolean;
  /** Minutes until the safe line is offered. */
  after: number;
  ready: boolean;
  can_set: boolean;
};

const BASE = "/v1/lead-desk";
const at = (lead: string, rest = "") =>
  `${BASE}/leads/${encodeURIComponent(lead)}/say${rest}`;

export const readSay = (lead: string, signal?: AbortSignal) =>
  deskCall<SayPage>(at(lead), { signal });
export const findSay = (lead: string, words: string) =>
  deskSend<SayFound>("POST", at(lead, "/find"), { words });
export const askSay = (lead: string, command_id: string, question: string) =>
  deskSend<SayAsked>("POST", at(lead, "/ask"), { command_id, question });
/** Words that go from the seller's own phone: why they should wait, or null. */
export const checkSay = (lead: string, words: string) =>
  deskSend<{ held: string | null; can_go: boolean }>(
    "POST",
    at(lead, "/check"),
    { words },
  );
export const readSaySettings = (signal?: AbortSignal) =>
  deskCall<SaySettings>(`${BASE}/say`, { signal });
export const saveSaySettings = (
  next: Partial<Pick<SaySettings, "on" | "hold" | "after">>,
) => deskSend<SaySettings>("PUT", `${BASE}/say`, next);

/** A special price for one lead: whole rupees for one piece. */
export type SpecialPrice = {
  id: string;
  state: "waits" | "yes" | "other" | "no" | "ended";
  product_id?: string | null;
  product?: string | null;
  pieces: number;
  asked: number;
  each?: number | null;
  /** The last day it stands. */
  until?: string | null;
  by: string;
  asked_at: string;
  mine: boolean;
};
export type LeadPrices = {
  can_ask: boolean;
  can_answer: boolean;
  products: readonly { product_id: string; name: string }[];
  last_day: string;
  asked: readonly SpecialPrice[];
};
export type WaitingPrice = {
  lead_id: string;
  lead_name: string;
  price: SpecialPrice;
};
/** `instead`: another answer in place of the one that stands. */
export type PriceAnswer = (
  | { answer: "yes"; until: string }
  | { answer: "other"; each: number; until: string }
  | { answer: "no" }
  | { answer: "ended" }
) & { instead?: true };

export const readPrices = (lead: string, signal?: AbortSignal) =>
  deskCall<LeadPrices>(at(lead, "/price"), { signal });
export const askPrice = (
  lead: string,
  command_id: string,
  wish: { pieces: number; each: number; product_id: string | null },
) => deskSend<LeadPrices>("POST", at(lead, "/price"), { command_id, ...wish });
export const answerPrice = (
  lead: string,
  ask: string,
  command_id: string,
  answer: PriceAnswer,
) =>
  deskSend<LeadPrices>("POST", at(lead, `/price/${ask}/answer`), {
    command_id,
    ...answer,
  });
export const takeBackPrice = (lead: string, ask: string, command_id: string) =>
  deskSend<LeadPrices>("POST", at(lead, `/price/${ask}/back`), { command_id });
export const waitingPrices = (signal?: AbortSignal) =>
  deskCall<{ waiting: readonly WaitingPrice[] }>(`${BASE}/say/prices`, {
    signal,
  });
