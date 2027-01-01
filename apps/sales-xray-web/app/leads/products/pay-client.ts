/**
 * The company's own Razorpay (/v1/lead-desk/razorpay): its connection, a
 * payment link for a lead, and how a link stands. Amounts are whole rupees.
 * The secret of its messages is said once, when it is made.
 * Not our own billing: another account, the company's.
 */

import {
  deskCall,
  deskSend,
  type LeadSales,
  type PayLink,
} from "./products-client";

export type PayAccount = {
  connected: boolean;
  can_change: boolean;
  /** This server can keep keys. */
  ready: boolean;
  key: string | null;
  test: boolean;
  since: string | null;
  by_name: string | null;
  /** Where Razorpay sends its messages, for who may change it. */
  webhook: string | null;
  events: string[];
  heard_at: string | null;
};
export type PayPage = {
  account: PayAccount;
  links: {
    lead_id: string;
    lead_name: string;
    link: PayLink;
    /** In the Bin, or deleted: its money is shown, there is no page to open. */
    place?: "desk" | "bin" | "gone";
  }[];
};

const BASE = "/v1/lead-desk/razorpay";
const of = (lead: string, link?: string) =>
  `${BASE}/leads/${encodeURIComponent(lead)}/links${link ? `/${encodeURIComponent(link)}` : ""}`;

export const readPay = (signal?: AbortSignal) =>
  deskCall<PayPage>(BASE, { signal });
export const connectPay = (key_id: string, key_secret: string) =>
  deskSend<{ account: PayAccount; secret: string | null }>(
    "POST",
    `${BASE}/connect`,
    { key_id, key_secret },
  );
export const disconnectPay = () =>
  deskCall<{ account: PayAccount }>(`${BASE}/disconnect`, { method: "POST" });
/** A new address with a new secret, for who lost the one before. */
export const newHook = () =>
  deskCall<{ account: PayAccount; secret: string | null }>(`${BASE}/hook`, {
    method: "POST",
  });

export const makeLink = (
  lead: string,
  link: {
    command_id: string;
    amount: number;
    words?: string;
    days?: number;
    /** The last day it can be paid on; before `days`. */
    until?: string;
  },
) =>
  deskSend<{ link_id: string; url: string; message: string; sales: LeadSales }>(
    "POST",
    of(lead),
    link,
  );
export const lookAtLink = (lead: string, link: string) =>
  deskCall<LeadSales>(`${of(lead, link)}/look`, { method: "POST" });
/** Is a refund Razorpay told of the money a person had written down? */
export const saidSameRefund = (lead: string, refund: string, same: boolean) =>
  deskSend<LeadSales>(
    "POST",
    `${BASE}/leads/${encodeURIComponent(lead)}/refunds/${encodeURIComponent(refund)}`,
    { same },
  );
export const endLink = (lead: string, link: string) =>
  deskCall<LeadSales>(`${of(lead, link)}/end`, { method: "POST" });
