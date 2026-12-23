"use client";

/**
 * What a lead's calls still leave open, for the lead's own page: the line that
 * opens "From your call" (call-door.tsx) and "Added from your call" with its
 * Undo on a task (lead-tasks.tsx). Asked beside the lead, not after it, so the
 * line is there when the page is drawn; not readable, the page says nothing.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import {
  readOpenCommitments,
  type Commitment,
} from "../call-engine/call-data-client";
import { unanswered } from "./call-things";
import type { LeadDetail, LeadEvent } from "./leads-client";

/** The newest call that was heard: its recording is on the lead. */
export function lastHeard(events: readonly LeadEvent[]): LeadEvent | null {
  let newest: LeadEvent | null = null;
  for (const event of events)
    if (
      event.kind === "call" &&
      event.submission_id &&
      !event.mistake &&
      !event.private &&
      (!newest || Date.parse(event.at) > Date.parse(newest.at))
    )
      newest = event;
  return newest;
}

export type OpenThings = Readonly<{
  callId: string;
  count: number;
  /** The viewer made that call. */
  own: boolean;
}>;

/** The last call's things nobody answered; null when there are none, on a
 *  closed lead, or where the viewer can't answer them. */
export function openThings(
  detail: Pick<LeadDetail, "lead" | "events" | "can_edit">,
  agreed: readonly Commitment[],
  me: string | null | undefined,
): OpenThings | null {
  if (!detail.can_edit || ["won", "lost", "junk"].includes(detail.lead.stage))
    return null;
  const call = lastHeard(detail.events);
  if (!call?.submission_id) return null;
  const count = agreed.filter(
    (thing) =>
      thing.call?.submission_id === call.submission_id && unanswered(thing),
  ).length;
  if (!count) return null;
  return {
    callId: call.submission_id,
    count,
    own: !!me && (call.actor_person_id ?? detail.lead.owner_person_id) === me,
  };
}

/** What changes when there may be something new to read. */
const mark = (detail: LeadDetail) =>
  JSON.stringify([
    lastHeard(detail.events)?.submission_id,
    (detail.tasks ?? []).map((task) => [task.task_id, task.revision]),
  ]);

/** What is open on this lead, and a way to read it again. */
export function useAgreed(
  leadId: string | null,
  detail: LeadDetail | null,
): [readonly Commitment[], () => void] {
  const [read, setRead] = useState<{
    leadId: string;
    items: readonly Commitment[];
  } | null>(null);
  const running = useRef<AbortController | null>(null);
  const again = useCallback(() => {
    running.current?.abort();
    if (!leadId) return;
    const controller = new AbortController();
    running.current = controller;
    readOpenCommitments(leadId, controller.signal).then(
      (items) => {
        if (!controller.signal.aborted) setRead({ leadId, items });
      },
      () => undefined,
    );
  }, [leadId]);
  useEffect(() => {
    again();
    return () => running.current?.abort();
  }, [again]);
  const now = detail ? mark(detail) : null;
  const seen = useRef<{ leadId: string | null; mark: string } | null>(null);
  useEffect(() => {
    if (now === null) return;
    const before = seen.current;
    seen.current = { leadId, mark: now };
    if (before?.leadId === leadId && before.mark !== now) again();
  }, [leadId, now, again]);
  return [read && read.leadId === leadId ? read.items : NONE, again];
}

const NONE: readonly Commitment[] = [];
