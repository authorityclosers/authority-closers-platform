"use client";

/**
 * After every call the phone app placed, its lead's "How did it go?" stays
 * until the seller answers it (owner, 19 Nov 2026, Wise Life: "After the call
 * the pop-up doesn't ask; it should lock until answered … not skippable by
 * navigating away").
 *
 * Mounted once in the shell, so it hears the phone's call-ended report on any
 * page, not only while that lead is open. While the answer is missing, every
 * move away from that lead brings the seller back to its question, the same
 * one Home's Finish row opens (handOverAnswer). It draws nothing of its own.
 * In a browser, or once the answer is saved, it does nothing. Nor while that
 * lead doesn't open here (pending-answer.ts): it is read out of sight until it
 * does, and then its question comes back.
 */

import { useCallback, useEffect, useRef } from "react";

import { isCompanyApp } from "../in-app";
import { restoreAnswerStates } from "../leads/after-call-draft";
import { handOverAnswer } from "../leads/lead-handoff";
import { LeadsError, readLead, readLeadAhead } from "../leads/leads-client";
import {
  inPhoneApp,
  onPhoneCall,
  onPhoneSignal,
  readLastCall,
  readPendingCalls,
  setCallAccount,
} from "../leads/native-phone";
import type { NativeCall } from "../leads/native-phone";
import {
  PENDING_ANSWER_EVENT,
  answerAccount,
  callToAnswer,
  dialledLead,
  forgetDial,
  leadAskedFor,
  leadOpened,
  leadStands,
  leadStaysShut,
  rememberCallToAnswer,
} from "../leads/pending-answer";
import { useWorkspaceAccess } from "../workspace-access";

/** How often a lead closed in place (no navigation event) is noticed. */
const LOOK_MS = 1500;
/** How often a lead that didn't open is read again. */
const READ_AGAIN_MS = 30_000;

/** Whether the lead opens now: it can be read, or it is no longer this
 *  seller's (its own page says so, and lets the call go). */
const opens = (leadId: string) =>
  readLead(leadId).then(
    () => true,
    (reason: unknown) => reason instanceof LeadsError && reason.status === 404,
  );

/** Is this lead open on its own sheet right now? */
export function showingLead(location: Location, leadId: string): boolean {
  return (
    location.pathname.replace(/\/+$/, "") === "/leads" &&
    new URLSearchParams(location.search).get("lead") === leadId
  );
}

export function AfterCallGuard({
  openLead,
}: {
  openLead: (href: string) => void;
}) {
  const workspace = useWorkspaceAccess();
  const account = answerAccount(workspace?.context ?? null);
  const open = useRef(openLead);
  useEffect(() => {
    open.current = openLead;
  });
  // The last lead it brought the seller back to, and when: one hand-over per
  // look, so a slow Leads page isn't asked twice at once.
  const sent = useRef<{ leadId: string; at: number } | null>(null);
  // When a lead that didn't open was last read again.
  const readAt = useRef(0);

  const hold = useCallback(() => {
    if (document.visibilityState !== "visible") return;
    const pending = callToAnswer(account);
    if (!pending) return;
    // The company app's lists open a lead in place, with no address of its own:
    // opened a second time, the phone's Back was spent on the copy.
    if (
      showingLead(window.location, pending.leadId) ||
      (isCompanyApp() && leadStands(pending.leadId))
    ) {
      sent.current = null;
      return;
    }
    const now = Date.now();
    if (leadStaysShut(pending)) {
      if (now - readAt.current < READ_AGAIN_MS) return;
      readAt.current = now;
      // Once it opens, the next look brings the seller back to it.
      void opens(pending.leadId).then((yes) => {
        if (yes) leadOpened(pending.leadId);
      });
      return;
    }
    if (
      sent.current?.leadId === pending.leadId &&
      now - sent.current.at < LOOK_MS * 2
    )
      return;
    sent.current = { leadId: pending.leadId, at: now };
    leadAskedFor(pending);
    handOverAnswer(pending.leadId);
    open.current(`/leads?lead=${encodeURIComponent(pending.leadId)}`);
  }, [account]);

  useEffect(() => {
    setCallAccount(account);
    if (!account || !inPhoneApp()) return;
    let live = true;
    const take = (call: NativeCall) => {
      if (!call.endedMs || (call.identity && call.identity !== account)) return;
      const held = callToAnswer(account);
      if (
        held &&
        (held.leadId !== call.leadId || held.startedMs !== call.startedMs)
      )
        return;
      forgetDial(call.leadId);
      if (rememberCallToAnswer(account, call)) hold();
    };
    // Back in the app: a call whose end this page never heard (Android closed
    // it during the call) is read from the phone, and so are the picks made on
    // its question before Android killed the app (B03): the phone's copy is
    // on disk even when this page's own storage hadn't caught up.
    const catchUp = () => {
      void restoreAnswerStates(account).catch(() => 0);
      void readPendingCalls(account).then((calls) => {
        if (live && !callToAnswer(account)) {
          for (const call of calls) {
            take(call);
            if (callToAnswer(account)) break;
          }
        }
      });
      const leadId = dialledLead();
      if (!leadId) return hold();
      // Its question is drawn on the lead: read beside the phone, not after it.
      if (!showingLead(window.location, leadId)) readLeadAhead(leadId);
      void readLastCall(leadId).then((call) => {
        if (live && call) take(call);
        if (live) hold();
      });
    };
    const stopCalls = onPhoneCall(take);
    // Back in the app, or back online: a lead that didn't open may open now.
    const back = () => {
      readAt.current = 0;
      catchUp();
    };
    const stopSignal = onPhoneSignal((event) => {
      if (event === "resume") back();
    });
    const onEvent = () => {
      hold();
      if (!callToAnswer(account)) catchUp();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") back();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", back);
    window.addEventListener("popstate", onEvent);
    window.addEventListener(PENDING_ANSWER_EVENT, onEvent);
    const look = window.setInterval(hold, LOOK_MS);
    catchUp();
    return () => {
      live = false;
      stopCalls();
      stopSignal();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", back);
      window.removeEventListener("popstate", onEvent);
      window.removeEventListener(PENDING_ANSWER_EVENT, onEvent);
      window.clearInterval(look);
    };
  }, [account, hold]);

  return null;
}
