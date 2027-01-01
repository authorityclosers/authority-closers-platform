/** A seller's commission: what they earned on money that came in. */

import { useEffect, useState } from "react";

import { moneyCall, moneySend } from "../money-client";

export type Rule = {
  first_percent: number;
  repeat_percent: number;
  start: string;
  pay_day: number;
  /** What the percents are of; the money received where nothing is said. */
  of?: "received" | "profit";
};
export type Line = {
  line_id: string;
  lead_id: string;
  name: string;
  what: string | null;
  received: number;
  /** Null for a seller where it is of the profit. */
  percent: number | null;
  of?: "received" | "profit";
  /** The order it is for, told to the owner where its cost can be put right. */
  due_id?: string | null;
  order: "first" | "repeat";
  /** Below zero: this line takes an earlier one back. */
  commission: number;
  day: string;
  state: "earned" | "paid" | "back";
  paid_on: string | null;
};
/** Money that earns once the owner has said something about its order. */
export type Wait = {
  lead_id: string;
  name: string;
  what: string | null;
  received: number;
};
export type Payout = {
  payout_id: string;
  day: string;
  reference: string | null;
  amount: number;
  undone: boolean;
};
type Sums = {
  person_id: string;
  name: string;
  rule: Rule | null;
  /** Earned and not paid out yet, less what was taken back. */
  to_pay: number;
  /** What they earn once the rest of the money comes in. */
  waiting: number;
  paid: number;
  next_pay_day: string | null;
};
export type SellerRow = Sums;
export type Seller = Sums & {
  lines: Line[];
  more: number;
  payouts: Payout[];
  waits?: Wait[];
};
export type Choices = {
  repeat: "customer" | "business";
  lasts: "always" | "year" | "half_year";
  web: boolean;
  fee_percent: number;
  /** Admins see and write what products cost, beside the owner. */
  cost_admins?: boolean;
};
export type Question = {
  lead_id: string;
  due_id: string;
  name: string;
  what: string | null;
  received: number;
  people: { person_id: string; name: string }[];
  /** The customer went to another seller, or bought before the seller's first percent. */
  why: "moved" | "early";
};
/** An order that earns of its profit, and nobody knows what it cost. */
export type CostAsk = {
  lead_id: string;
  due_id: string;
  name: string;
  what: string | null;
  agreed: number;
  received: number;
  /** What the products on the customer's page cost. */
  guess: number | null;
};
export type NoProfit = {
  lead_id: string;
  due_id: string;
  name: string;
  agreed: number;
};
/** Money by a link and a typed payment of the same amount: one payment, or two? */
export type SameAsk = {
  lead_id: string;
  /** The one that earns nothing until it is answered. */
  pay_id: string;
  name: string;
  amount: number;
  link_day: string;
  typed_day: string;
};
export type CommissionPage = {
  on: boolean;
  can_set: boolean;
  mine: Seller | null;
  /** Null until the owner has answered them once. */
  choices: Choices | null;
  sellers: SellerRow[];
  questions: Question[];
  /** Orders the owner said nobody earns on: that can still be changed. */
  nobody: Question[];
  same: SameAsk[];
  /** Whether anybody earns of the profit: only then costs are spoken of. */
  profit?: boolean;
  costs?: CostAsk[];
  no_profit?: NoProfit[];
};
/** What a product costs the company: for the owner alone. */
export type ProductCost = {
  steps: { from: number; cost: number }[];
  versions: { version_id: string; cost: number }[];
  order: number;
};
/** What a seller earns on one piece, from so many on. */
export type Earn = {
  version_id: string | null;
  from: number;
  first: number;
  repeat: number;
};

const BASE = "/commission";
const of = (person: string) => `${BASE}/${encodeURIComponent(person)}`;

export const readCommission = (signal?: AbortSignal) =>
  moneyCall<CommissionPage>(BASE, { signal });
export const saveChoices = (next: Partial<Choices> & { on?: boolean }) =>
  moneySend<CommissionPage>("PUT", BASE, next);
export const decide = (question: Question, person: string | null) =>
  moneySend<CommissionPage>("POST", `${BASE}/decide`, {
    lead_id: question.lead_id,
    due_id: question.due_id,
    person_id: person,
  });
/** What an order cost, all of it. */
export const sayCost = (
  order: { lead_id: string; due_id: string },
  cost: number,
) =>
  moneySend<CommissionPage>("POST", `${BASE}/cost`, {
    lead_id: order.lead_id,
    due_id: order.due_id,
    cost,
  });
export const sayRead = (due: string) =>
  moneySend<CommissionPage>("POST", `${BASE}/seen`, { due_id: due });
const ofProduct = (product: string) =>
  `${BASE}/products/${encodeURIComponent(product)}`;
export const readCost = (product: string, signal?: AbortSignal) =>
  moneyCall<ProductCost>(`${ofProduct(product)}/cost`, { signal });
export const saveCost = (product: string, cost: ProductCost) =>
  moneySend<ProductCost>("PUT", `${ofProduct(product)}/cost`, cost);
export const readEarn = (product: string, signal?: AbortSignal) =>
  moneyCall<{ steps: Earn[] }>(`${ofProduct(product)}/earn`, { signal });
export const saySame = (ask: SameAsk, same: boolean) =>
  moneySend<CommissionPage>("POST", `${BASE}/same`, {
    lead_id: ask.lead_id,
    pay_id: ask.pay_id,
    same,
  });
/** The line is taken back and written again for the other kind of order. */
export const turnOrder = (line: Line, order: Line["order"]) =>
  moneySend<Seller>(
    "POST",
    `${BASE}/lines/${encodeURIComponent(line.line_id)}/order`,
    { order },
  );
export const readSeller = (person: string, signal?: AbortSignal) =>
  moneyCall<Seller>(of(person), { signal });
export const saveRule = (person: string, rule: Rule) =>
  moneySend<Seller>("PUT", `${of(person)}/rule`, rule);
export const markPaidOut = (
  person: string,
  paid: {
    command_id: string;
    day: string;
    reference: string | null;
    amount: number;
  },
) => moneySend<Seller>("POST", `${of(person)}/paid`, paid);
export const undoPayout = (payout: string) =>
  moneySend<Seller>(
    "POST",
    `${BASE}/payouts/${encodeURIComponent(payout)}/undo`,
    {},
  );

/** Whether this person has a way to Commission from Money to collect: it is on
 *  here, or they are the owner who can switch it on. */
export function useCommissionDoor(
  closed: boolean,
): Pick<CommissionPage, "on" | "can_set"> | null {
  const [door, setDoor] = useState<Pick<
    CommissionPage,
    "on" | "can_set"
  > | null>(null);
  useEffect(() => {
    if (closed) return;
    const controller = new AbortController();
    readCommission(controller.signal).then(
      (next) => {
        if (typeof next?.on === "boolean")
          setDoor({ on: next.on, can_set: next.can_set });
      },
      // Not read: Money to collect is as it was.
      () => undefined,
    );
    return () => controller.abort();
  }, [closed]);
  return closed ? null : door;
}
