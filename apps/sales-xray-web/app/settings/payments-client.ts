/**
 * Money leads paid (/v1/lead-desk/payments; owner, 19 Dec 2026): what Razorpay
 * or a person confirmed, what still waits for a check, and the workspace's rule
 * for when Won needs a confirmed payment.
 */
import { inPhoneApp } from "../leads/payments-here";

const API = "/v1/lead-desk/payments";

export type WonNeeds = "nothing" | "apps" | "everyone";
export type PayMethod = "upi" | "bank" | "cash" | "cheque" | "card" | "other";
export type PaymentsView = "waiting" | "no_lead" | "all";

export type Payment = {
  payment_id: string;
  lead_id: string | null;
  lead_name: string | null;
  status: "waiting" | "confirmed" | "rejected";
  confirmed_by: "razorpay" | "person" | null;
  amount_minor: number;
  refunded_minor: number;
  currency: string;
  method: string;
  reference: string | null;
  razorpay_payment_id: string | null;
  paid_at: string;
  test: boolean;
  payer: string | null;
  note: string | null;
  reported_by: string | null;
  decided_by: string | null;
  can_decide: boolean;
};

export type LeadPayments = {
  paid: boolean;
  received_minor: number;
  waiting: number;
  rows: Payment[];
  won_locked: boolean;
};

export type PaymentsPage = {
  payments: Payment[];
  next_offset: number | null;
  waiting: number;
  no_lead: number;
};

export type PayAccount = {
  account_id: string;
  mode: "live" | "test";
  url: string;
  razorpay_account: string | null;
  connected_at: string;
  last_event_at: string | null;
};

export type PaySettings = {
  revision: number;
  won_needs: WonNeeds;
  auto_won: boolean;
  min_amount: number;
  accounts: PayAccount[];
  can_change: boolean;
  can_connect: boolean;
};

export type PayConnected = {
  account: PayAccount;
  secret: string;
  events: string[];
};

export class PaymentsError extends Error {}

async function ask<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  // No payment leaves the phone apps, whatever screen asks: their App Privacy and
  // Data safety answers name no such data yet (leads/payments-here.ts).
  if (inPhoneApp()) throw new PaymentsError("Open Payments on the website.");
  const response = await fetch(`${API}${path}`, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: {
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    const said: unknown = await response.json().catch(() => null);
    const detail = (said as { detail?: unknown } | null)?.detail;
    throw new PaymentsError(
      typeof detail === "string" ? detail : "Try again in a moment.",
    );
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export const readPaySettings = (signal?: AbortSignal) =>
  ask<PaySettings>("/settings", "GET", undefined, signal);

export const savePayRules = (next: PaySettings) =>
  ask<PaySettings>("/settings", "PUT", {
    expected_revision: next.revision,
    won_needs: next.won_needs,
    auto_won: next.auto_won,
    min_amount: next.min_amount,
  });

export const connectRazorpay = (mode: "live" | "test") =>
  ask<PayConnected>("/razorpay", "POST", { mode });

export const disconnectRazorpay = (accountId: string) =>
  ask<void>(`/razorpay/${accountId}`, "DELETE");

export const readPayments = (
  view: PaymentsView,
  offset = 0,
  signal?: AbortSignal,
) =>
  ask<PaymentsPage>(`?view=${view}&offset=${offset}`, "GET", undefined, signal);

export const readLeadPayments = (leadId: string, signal?: AbortSignal) =>
  ask<LeadPayments>(`/leads/${leadId}`, "GET", undefined, signal);

export const recordPayment = (
  leadId: string,
  payment: {
    command_id: string;
    amount: string;
    method: PayMethod;
    reference?: string;
    note?: string;
  },
) => ask<LeadPayments>(`/leads/${leadId}`, "POST", payment);

export const decidePayment = (
  paymentId: string,
  decision: "confirm" | "reject",
) => ask<Payment>(`/${paymentId}/decision`, "POST", { decision });

export const linkPayment = (paymentId: string, leadId: string) =>
  ask<Payment>(`/${paymentId}/lead`, "POST", { lead_id: leadId });

/** "₹1,23,456" or "₹199.50"; another currency by its own sign. */
export function money(minor: number, currency = "INR"): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency,
    minimumFractionDigits: minor % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(minor / 100);
}

const METHODS: Record<string, string> = {
  upi: "UPI",
  bank: "Bank transfer",
  cash: "Cash",
  cheque: "Cheque",
  card: "Card",
  netbanking: "Net banking",
  wallet: "Wallet",
  emi: "EMI",
  paylater: "Pay later",
};
export const methodWords = (method: string) => METHODS[method] ?? "Other";

/** What a payment's state is, in a word or two. */
export function stateWords(payment: Payment): {
  words: string;
  tone: "good" | "warn" | "bad" | "neutral";
} {
  if (payment.test) return { words: "Test", tone: "neutral" };
  if (payment.status === "waiting") return { words: "To check", tone: "warn" };
  if (payment.status === "rejected")
    return { words: "Not received", tone: "bad" };
  if (payment.refunded_minor >= payment.amount_minor)
    return { words: "Refunded", tone: "bad" };
  return {
    words: payment.refunded_minor ? "Part refunded" : "Paid",
    tone: payment.refunded_minor ? "warn" : "good",
  };
}

/** Whole rupees or rupees and paise, as the server takes them; null if not money. */
export function typedAmount(text: string): string | null {
  const plain = text.replace(/[₹,\s]/g, "");
  return /^\d{1,12}(\.\d{1,2})?$/.test(plain) && Number(plain) > 0
    ? plain
    : null;
}
