"use client";

/**
 * Beside the list on a computer while no chat is open (26 Dec 2026): who has
 * waited longest for a person, as the list has it on top, with what they wrote and for how long, and one
 * button that opens that chat. When nobody waits it says so.
 * Everything in it stands in the list already; it asks the server nothing.
 */

import { ArrowRight, Check } from "lucide-react";

import { Avatar } from "../ui/kit";
import { deskCard, DeskCard, forWhom } from "../ui/desk-card/desk-card";
import {
  needsPerson,
  waitedFor,
  waitingLine,
  type ChatThread,
} from "./chats-client";
import { ChannelMark } from "./channel-mark";
import styles from "./desk-next.module.css";

/** Of those that wait for a person, the one that has waited longest. One whose
 *  time to answer freely is over comes last, as in the list. */
export function waitsLongest(threads: ChatThread[]): ChatThread | null {
  const since = (thread: ChatThread) =>
    Date.parse(thread.waitingSince ?? thread.lastAt);
  const waiting = threads.filter(needsPerson);
  const open = waiting.filter((thread) => thread.windowOpen);
  return (open.length ? open : waiting).reduce<ChatThread | null>(
    (longest, thread) =>
      !longest || since(thread) < since(longest) ? thread : longest,
    null,
  );
}

/** WhatsApp's "~" before a name they gave themselves is the list's mark. */
const plain = (name: string) => name.replace(/^~\s*/, "");

export function DeskNext({
  threads,
  now,
  onOpen,
}: {
  threads: ChatThread[];
  now: Date;
  onOpen: (thread: ChatThread) => void;
}) {
  if (!threads.length) return null;
  const next = waitsLongest(threads);
  if (!next)
    return (
      <div className={styles.calm}>
        <Check size={44} strokeWidth={2.25} aria-hidden="true" />
        <h2>Nobody waits for you</h2>
      </div>
    );
  const waited = waitedFor(next.waitingSince ?? next.lastAt, now);
  return (
    <div className={styles.next}>
      <DeskCard
        label={`${plain(next.leadName)} waits longest`}
        name={plain(next.leadName)}
        about={
          <span className={styles.app}>
            <ChannelMark channel={next.channel} size={22} labelled />
            {next.place ?? null}
          </span>
        }
        said={waitingLine(next)}
        late={waited === "now" ? "Just wrote" : `Waits for ${waited}`}
        who={
          next.ownerName ? (
            <>
              <Avatar
                name={next.ownerName}
                photoUrl={
                  next.ownerId
                    ? `/v1/people/${encodeURIComponent(next.ownerId)}/photo`
                    : undefined
                }
                size={28}
              />
              {next.ownerName}
            </>
          ) : null
        }
      >
        <button
          data-sx-feature="chats_desk_next_open"
          type="button"
          className={deskCard.main}
          onClick={() => onOpen(next)}
        >
          {forWhom("Answer", next.leadName)}
          <ArrowRight size={20} strokeWidth={2.25} aria-hidden="true" />
        </button>
      </DeskCard>
    </div>
  );
}
