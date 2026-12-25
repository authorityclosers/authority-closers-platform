"use client";

/**
 * "Call me tomorrow at 5" is one tap: the call back stands in the lead's
 * follow-ups, with its reminder, at the time they asked for (the same request as
 * everywhere else in the app). It shows whatever AI may do here, and goes once a
 * follow-up is set.
 */

import { CalendarClock } from "lucide-react";
import { useRef, useState } from "react";

import type { AiFollowUp } from "../leads/ai-replies-client";
import { LeadsError, setFollowUp } from "../leads/leads-client";
import { notify } from "../notice-center";
import styles from "./composer.module.css";

export function FollowUpChip({
  leadId,
  asked,
  onSet,
}: {
  leadId: string;
  asked: AiFollowUp;
  /** Set, or the lead changed meanwhile: read again what is still open. */
  onSet: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const command = useRef(crypto.randomUUID());
  const set = async () => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await setFollowUp(
        { lead_id: leadId, revision: asked.revision },
        new Date(asked.at),
        command.current,
      );
      notify({
        id: "chats-follow-up",
        tone: "success",
        title: asked.label.replace(/^Follow up/, "Follow-up set for"),
        message: "Your phone reminds you.",
        timeout: 4000,
      });
      onSet();
    } catch (reason) {
      notify({
        id: "chats-follow-up",
        tone: "error",
        title: "Follow-up not set",
        message:
          reason instanceof LeadsError && reason.status
            ? reason.message
            : "That didn't work. Try again.",
      });
      onSet();
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  return (
    <button
      data-sx-feature="chats_follow_up_set"
      type="button"
      className={styles.quickChip}
      aria-busy={busy || undefined}
      onClick={() => void set()}
    >
      <CalendarClock size={15} strokeWidth={2} aria-hidden="true" />
      {asked.label}
    </button>
  );
}
