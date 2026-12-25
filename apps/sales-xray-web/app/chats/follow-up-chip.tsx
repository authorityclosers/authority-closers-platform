"use client";

/**
 * "Call me tomorrow at 5", or our own "I'll check and tell you", is one tap. What
 * they asked for is the lead's follow-up (FollowUpChip); what we promised beside
 * a follow-up that stays is a task of its own (OwedChip). The day is named with
 * its date, so "tomorrow", written after midnight, is never read as another day.
 * Once it is set the chip itself says so, until something new is said here. A
 * promise can be put away with the small cross.
 */

import { CalendarClock, Check, X } from "lucide-react";
import { useRef, useState } from "react";

import type { AiFollowUp, AiOwed } from "../leads/ai-replies-client";
import { addTask, LeadsError, setFollowUp } from "../leads/leads-client";
import { notify } from "../notice-center";
import { dayAndTime } from "./chats-client";
import styles from "./composer.module.css";

/** Why it didn't go, in the server's words where it has some. */
export const notSet = (reason: unknown) =>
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

/** One tap at a time. */
function useWork() {
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const run = async (work: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await work();
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  return { busy, run };
}

function TimeChip({
  at,
  words,
  small,
  feature,
  said,
  onTap,
  onSet,
  onAway,
}: {
  /** None: nothing to set, or it is set. */
  at?: string;
  words: string;
  small?: string | null;
  feature: string;
  /** The chat's newest words (said.ts). */
  said?: string;
  onTap: () => Promise<unknown>;
  /** Set, or the lead changed meanwhile: read again what is still open. */
  onSet: () => void;
  /** None: it can't be put away. */
  onAway?: () => Promise<void>;
}) {
  const { busy, run } = useWork();
  const [done, setDone] = useState<{ at: string; said?: string } | null>(null);
  if (done && done.said === said && (!at || at === done.at))
    return (
      <span className={styles.quickChip} data-done="" role="status">
        <Check size={15} strokeWidth={2.4} aria-hidden="true" />
        Set for {dayAndTime(done.at)}
      </span>
    );
  if (!at) return null;
  const set = () =>
    run(async () => {
      try {
        await onTap();
        setDone({ at, said });
      } catch (reason) {
        notSet(reason);
      } finally {
        onSet();
      }
    });
  const chip = (
    <button
      data-sx-feature={feature}
      type="button"
      className={styles.quickChip}
      aria-busy={busy || undefined}
      onClick={() => void set()}
    >
      <CalendarClock size={15} strokeWidth={2} aria-hidden="true" />
      <span>
        {words}
        {small ? <small>{small}</small> : null}
      </span>
    </button>
  );
  if (!onAway) return chip;
  return (
    <span className={styles.withAway}>
      {chip}
      <button
        data-sx-feature="chats_follow_up_away"
        type="button"
        className={styles.away}
        aria-label={`Not needed: ${words}`}
        title="Not needed"
        aria-busy={busy || undefined}
        onClick={() => void run(onAway)}
      >
        <X size={15} strokeWidth={2} aria-hidden="true" />
      </button>
    </span>
  );
}

type Chip = {
  leadId: string;
  said?: string;
  onSet: () => void;
  /** The small cross: this promise is no longer offered. */
  onAway: (messageId: string) => Promise<void>;
};

export function FollowUpChip({
  leadId,
  asked,
  said,
  onSet,
  onAway,
}: Chip & {
  /** The time to follow up; none: nobody asked, or it is set. */
  asked?: AiFollowUp;
}) {
  // One id for one time: tapped again after a lost answer, it is set once.
  const command = useRef<{ at: string; id: string } | null>(null);
  const instead = asked?.replaces && dayAndTime(asked.replaces);
  const messageId = asked?.messageId;
  return (
    <TimeChip
      at={asked?.at}
      words={asked ? `Follow up ${dayAndTime(asked.at)}` : ""}
      small={instead ? `instead of ${instead}` : null}
      feature="chats_follow_up_set"
      said={said}
      onSet={onSet}
      onAway={messageId ? () => onAway(messageId) : undefined}
      onTap={async () => {
        if (!asked) return;
        if (command.current?.at !== asked.at)
          command.current = { at: asked.at, id: crypto.randomUUID() };
        await setFollowUp(
          { lead_id: leadId, revision: asked.revision },
          new Date(asked.at),
          command.current.id,
        );
      }}
    />
  );
}

/** What we promised to write, while their own follow-up stays where it is. */
export function OwedChip({
  leadId,
  owed,
  said,
  onSet,
  onAway,
}: Chip & { owed?: AiOwed }) {
  const stays = owed?.keeps && dayAndTime(owed.keeps);
  return (
    <TimeChip
      at={owed?.at}
      words={owed ? `Write back ${dayAndTime(owed.at)}` : ""}
      small={stays ? `follow-up ${stays} stays` : null}
      feature="chats_owed_set"
      said={said}
      onSet={onSet}
      onAway={owed ? () => onAway(owed.messageId) : undefined}
      onTap={async () => {
        if (!owed) return;
        const { kind, title, commandId } = owed.task;
        // The server's own id: from two phones it is still one task.
        await addTask(leadId, { kind, title, starts_at: owed.at }, commandId);
      }}
    />
  );
}
