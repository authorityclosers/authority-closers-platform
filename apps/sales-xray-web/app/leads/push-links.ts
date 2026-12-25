"use client";

/**
 * A push's links into Leads (11 Dec 2026). The phone app opens only /leads
 * addresses, so the "Report ready" push and the after-call pushes carry the
 * lead and the call after "#" (ids only):
 *
 * - `/leads#lead=<lead>&report=<call>` opens that call's report itself: the
 *   report route as it is, replacing this page, so Back never comes here to be
 *   sent on again. Only once the call is on that lead; any other id, or a lead
 *   that doesn't read, opens just the lead.
 * - `/leads#lead=<lead>&after_call=<call>` opens the lead with what was agreed
 *   in that call on top (LeadSheet's `linkedCall`, call-things.tsx), then "How
 *   did it go?" when it is the lead's newest call without an answer yet.
 *
 * - `/leads#lead=<lead>&chat=<whatsapp|messenger|instagram>` opens that lead's
 *   chat in Chats, in place of this page: a customer's message rang the phone
 *   (24 Dec 2026).
 *
 * Each link acts once: after it, Back or a later visit to Leads with the same
 * address opens nothing. The same link opened again is a new one (lead-link.ts
 * gives each its turn) and acts again.
 */

import { useEffect, useState } from "react";

import { storyPath } from "../analysis-routes";
import { hashWords } from "../last-hash";
import { chatHref, CHANNELS, type ChatChannel } from "../chats/chats-client";
import {
  leadHasCall,
  linkedAfterCall,
  linkedLead,
  linkedReport,
  readLead,
} from "./leads-client";

const done = new Set<string>();

/** A report or after-call link (not a plain #lead= alert). */
export function isPushLink(hash: string): boolean {
  return !!linkedReport(hash) || !!linkedAfterCall(hash);
}

/** This address's push link has acted (opened, closed, or sent on). */
export function pushLinkDone(hash: string): boolean {
  return isPushLink(hash) && done.has(hash);
}

/** Marks this address's push link as acted on. */
export function markPushLink(hash: string) {
  if (isPushLink(hash)) done.add(hash);
}

/** Tests only: no link has acted yet. */
export function forgetPushLinks() {
  done.clear();
}

/**
 * The report link: checks the call is on the lead, then replaces this page
 * with its report. True while that check is on its way (the lead waits);
 * false without a report link, once it fell back to the lead, or once sent.
 */
export function useReportLink(
  hash: string,
  replace: (href: string) => void,
): boolean {
  const link = linkedReport(hash);
  const leadId = link?.leadId ?? null;
  const callId = link?.submissionId ?? null;
  const [fallback, setFallback] = useState<string | null>(null);
  useEffect(() => {
    if (!leadId || !callId || fallback === hash || done.has(hash)) return;
    const controller = new AbortController();
    readLead(leadId, controller.signal).then(
      (detail) => {
        if (controller.signal.aborted) return;
        if (leadHasCall(detail?.events ?? [], callId)) {
          done.add(hash);
          replace(storyPath(callId));
        } else setFallback(hash);
      },
      () => {
        if (!controller.signal.aborted) setFallback(hash);
      },
    );
    return () => controller.abort();
  }, [hash, leadId, callId, fallback, replace]);
  return !!link && fallback !== hash && !done.has(hash);
}

/** The chat a link opens, or null. */
export function linkedChat(
  hash: string,
): { leadId: string; channel: ChatChannel } | null {
  const lead = linkedLead(hash);
  const chat = hashWords(hash).get("chat");
  const channel = CHANNELS.find((each) => each === chat);
  return lead && channel ? { leadId: lead.leadId, channel } : null;
}

/** A chat link: replaces this page with that chat, once. True for such a link,
 *  so the lead itself never opens under it. */
export function useChatLink(
  hash: string,
  replace: (href: string) => void,
): boolean {
  const chat = linkedChat(hash);
  const href = chat && chatHref(chat.channel, chat.leadId);
  useEffect(() => {
    if (!href || done.has(hash)) return;
    done.add(hash);
    replace(href);
  }, [hash, href, replace]);
  return chat !== null;
}
