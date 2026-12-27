"use client";

/**
 * The leads opened in this visit, so one opened again stands at once while it
 * is read again behind it (owner, 25 Dec 2026: every screen opens ready).
 *
 * In memory only, never on the device: a lead's page calls and writes to its
 * number, and a full number is not kept there (shell/kept-safe.ts). Gone with
 * everything else that is kept (shell/kept-data.ts), and when the app closes.
 */
import { keepNewest, keepVisit, keptNow } from "../shell/kept-data";
import type { LeadDetail } from "./leads-client";

const KIND = "lead:";
/** The last leads opened. */
export const KEPT_LEADS_MOST = 30;

export const keptLeadName = (leadId: string) => `${KIND}${leadId}`;

export function keepLead(owner: string | null, detail: LeadDetail) {
  keepVisit(owner, keptLeadName(detail.lead.lead_id), detail);
  keepNewest(owner, KIND, KEPT_LEADS_MOST);
}

export const keptLead = (owner: string | null, leadId: string | null) =>
  leadId ? keptNow<LeadDetail>(owner, keptLeadName(leadId)) : null;

export const sameLead = (a: LeadDetail, b: LeadDetail): boolean =>
  JSON.stringify(a) === JSON.stringify(b);
