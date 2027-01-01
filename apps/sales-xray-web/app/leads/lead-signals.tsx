"use client";

import { useEffect, useState } from "react";
import {
  when,
  type LeadDetail,
  type LeadRow,
  type OutreachGuard,
  type SlaSignal,
} from "./leads-client";
import { Gauge, PhoneCall, PhoneMissed, Repeat2, Timer } from "lucide-react";
import { daysFrom } from "./task-words";

import { one } from "../ui/one/one";
import { TestMark } from "../welcome/start/test-mark";
import styles from "./lead-signals.module.css";

export function slaWords(
  signal: SlaSignal,
  now: number,
): { text: string; late: boolean } {
  const until = signal.refresh_at
    ? Math.min(now, Date.parse(signal.refresh_at))
    : now;
  const elapsed =
    signal.elapsed_minutes +
    (signal.paused
      ? 0
      : Math.max(0, until - Date.parse(signal.computed_at)) / 60_000);
  const late = elapsed >= signal.target_minutes;
  const overdue = Math.max(0, Math.floor(elapsed - signal.target_minutes));
  return {
    text: `${late ? `Late to call · overdue ${overdue}m` : `Call in ${Math.max(1, Math.ceil(signal.target_minutes - elapsed))}m`}${signal.paused || (signal.refresh_at && now >= Date.parse(signal.refresh_at)) ? " · clock paused" : ""}`,
    late,
  };
}

/** A call that rang here and was not taken: nobody was in contact. */
const NOT_TAKEN = ["missed", "rejected", "blocked"];

/**
 * When the newest call with this lead was, by its own history. A call logged
 * by hand leaves only what was said of it (a result); one said of a call the
 * app knows is that call, at its own time.
 */
function lastCallAt(events: LeadDetail["events"]): string | null {
  const isCall = (event: LeadDetail["events"][number]) =>
    event.kind === "call" &&
    !event.mistake &&
    !NOT_TAKEN.includes(event.direction ?? "");
  // Newest first, as the server sends them.
  const at = events.findIndex(
    (event) =>
      isCall(event) || (event.kind === "result" && !event.answer_undone),
  );
  const last = events[at];
  if (!last || isCall(last)) return last?.at ?? null;
  const before = events.slice(at + 1).find(isCall);
  return before && Date.parse(last.at) - Date.parse(before.at) < 86_400_000
    ? before.at
    : last.at;
}

/**
 * The last contact in a lead's head. Its line reads a log that began later than
 * the calls did, and that has no call logged by hand, so a lead called before
 * that, or from another phone, said "Not contacted yet" under "Called (14x)":
 * its newest call says when, in the log's own words.
 */
export function contactSoFar(
  detail: Pick<LeadDetail, "outreach" | "events" | "lead">,
  now: Date = new Date(),
): OutreachGuard | null {
  const guard = detail.outreach ?? null;
  const { attempts, calls } = detail.lead;
  if (!guard || guard.last_touch_at || !(calls || attempts)) return guard;
  const at = lastCallAt(detail.events) ?? detail.lead.last_contact_at ?? null;
  if (!at) return { ...guard, words: "Called before" };
  const days = -daysFrom(new Date(at), now);
  const day =
    days <= 0
      ? when(at, now).replace(/^today /, "today at ")
      : days === 1
        ? "yesterday"
        : days < 60
          ? `${days} days ago`
          : `on ${new Date(at).toLocaleDateString("en-IN", {
              day: "numeric",
              month: "short",
              year: "numeric",
            })}`;
  return { ...guard, last_touch_at: at, words: `Last touched ${day}` };
}

export function LeadSignals({
  lead,
  tries = true,
}: {
  lead: LeadRow;
  /** False where the calls are told beside it (the table's Last call). */
  tries?: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!lead.sla || lead.sla.paused) return;
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [lead.sla]);
  const sla = lead.sla ? slaWords(lead.sla, now) : null;
  if (
    !lead.test_data &&
    !sla &&
    !(tries && lead.calls) &&
    !lead.re_enquiry_count &&
    lead.buyer_intent_score == null
  )
    return null;
  return (
    <span className={styles.signals}>
      {lead.test_data ? <TestMark /> : null}
      {/* Each signal its own mark and tone in a lead's head on a phone
          (owner, live bench, 12 Dec 2026: "its own icon and vibe"). */}
      {sla ? (
        <span data-late={sla.late ? "" : undefined} data-signal="sla">
          <Timer size={13} className={styles.mark} aria-hidden="true" />
          {sla.text}
        </span>
      ) : null}
      {tries && lead.calls > 0 ? (
        <span data-signal={lead.connected_calls ? "called" : "tried"}>
          {lead.connected_calls ? (
            <PhoneCall size={13} className={styles.mark} aria-hidden="true" />
          ) : (
            <PhoneMissed size={13} className={styles.mark} aria-hidden="true" />
          )}
          {lead.connected_calls ? "Called" : "Tried calling"} ({lead.calls}x)
        </span>
      ) : null}
      {lead.re_enquiry_count ? (
        <span data-signal="again">
          <Repeat2 size={13} className={styles.mark} aria-hidden="true" />
          Re-enquiry ×{lead.re_enquiry_count}
        </span>
      ) : null}
      {lead.buyer_intent_score != null ? (
        <span
          title={`Buyer intent: ${lead.buyer_intent_score} out of 100`}
          data-signal="intent"
        >
          <Gauge size={13} className={styles.mark} aria-hidden="true" />
          Intent {lead.buyer_intent_score}/100
        </span>
      ) : null}
    </span>
  );
}

export function ReEnquiry({ lead }: { lead: LeadRow }) {
  if (!lead.re_enquiry_count) return null;
  return (
    <aside {...one(styles.repeat)} aria-label="Re-enquiry">
      <strong>Enquired again (#{lead.re_enquiry_count + 1})</strong>
      <p>
        Originally acquired via {lead.source_label}. Re-enquired via{" "}
        {lead.latest_source ?? lead.source_label}.
        {lead.last_enquiry_at
          ? ` Last re-enquiry: ${new Date(lead.last_enquiry_at).toLocaleDateString()}.`
          : ""}
      </p>
    </aside>
  );
}
