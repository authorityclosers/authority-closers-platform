"use client";

/**
 * "Call me tomorrow at 5", or our own "I'll check and tell you", is one tap: the
 * follow-up stands on the lead, with its reminder, at that time (the same request
 * as everywhere else in the app). The day is named with its date, so "tomorrow",
 * written after midnight, is never read as another day. Once it is set the chip
 * itself says so, until something new is said here.
 */

import { CalendarClock, Check } from "lucide-react";
import { useRef, useState } from "react";

import type { AiFollowUp } from "../leads/ai-replies-client";
import { LeadsError, setFollowUp } from "../leads/leads-client";
import { notify } from "../notice-center";
import { dayAndTime } from "./chats-client";
import styles from "./composer.module.css";

export function FollowUpChip({
  leadId,
  asked,
  said,
  onSet,
}: {
  leadId: string;
  /** The time to follow up; none: nobody asked, or it is set. */
  asked?: AiFollowUp;
  /** The chat's newest words (said.ts). */
  said?: string;
  /** Set, or the lead changed meanwhile: read again what is still open. */
  onSet: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ at: string; said?: string } | null>(null);
  const working = useRef(false);
  // One id for one time: tapped again after a lost answer, it is set once.
  const command = useRef<{ at: string; id: string } | null>(null);
  const set = async () => {
    if (!asked || working.current) return;
    working.current = true;
    setBusy(true);
    if (command.current?.at !== asked.at)
      command.current = { at: asked.at, id: crypto.randomUUID() };
    try {
      await setFollowUp(
        { lead_id: leadId, revision: asked.revision },
        new Date(asked.at),
        command.current.id,
      );
      setDone({ at: asked.at, said });
    } catch (reason) {
      notify({
        id: "chats-follow-up",
        tone: "error",
        title: "Follow-up not set",
        message:
          reason instanceof LeadsError && reason.status
            ? reason.message
            : "That didn't work. Try again.",
        timeout: 8000,
      });
    } finally {
      onSet();
      working.current = false;
      setBusy(false);
    }
  };
  if (done && done.said === said && (!asked || asked.at === done.at))
    return (
      <span className={styles.quickChip} data-done="" role="status">
        <Check size={15} strokeWidth={2.4} aria-hidden="true" />
        Set for {dayAndTime(done.at)}
      </span>
    );
  if (!asked) return null;
  const instead = asked.replaces && dayAndTime(asked.replaces);
  return (
    <button
      data-sx-feature="chats_follow_up_set"
      type="button"
      className={styles.quickChip}
      aria-busy={busy || undefined}
      onClick={() => void set()}
    >
      <CalendarClock size={15} strokeWidth={2} aria-hidden="true" />
      <span>
        Follow up {dayAndTime(asked.at)}
        {instead ? <small>instead of {instead}</small> : null}
      </span>
    </button>
  );
}
