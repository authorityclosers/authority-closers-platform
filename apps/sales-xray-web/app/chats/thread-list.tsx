"use client";

/**
 * The Chats list: one row per conversation: who needs a person first, then what
 * AI has in hand, then the newest first (24 Dec 2026): the name, the last words,
 * the time, and what it is about in one small word ("Price", "Reply", "AI"). A
 * count says unread; a
 * message that didn't go says why, with Send again beside it. The app stands on
 * the picture's corner; everything else is in the chat.
 */

import { History, Inbox, RotateCcw, UsersRound } from "lucide-react";
import Link from "next/link";
import { Fragment, useEffect, useRef, useState } from "react";

import { SlideText } from "../report-library/call-parts";
import { useDesk } from "../ui/desk";
import { useRowKeys } from "../ui/row-keys";
import { ChatAvatar } from "./channel-mark";
import {
  groupOf,
  isUnread,
  listTime,
  needsPerson,
  noWhatsApp,
  notSentShort,
  notSentWords,
  previewLine,
  waitedFor,
  waitTone,
  withAi,
  type ChatThread,
  type SeenMarks,
  type Sla,
} from "./chats-client";
import styles from "./chats.module.css";
import type { Older } from "./chats-store";
import { Ticks } from "./ticks";

// The list's skeleton lives in the light chats-skeleton.tsx (root loading).
export { ThreadListSkeleton } from "./chats-skeleton";

/** What a person has to do there, in one word. */
const WORD: Record<string, string> = {
  price: "Price",
  discount: "Price",
  payment: "Payment",
  complaint: "Complaint",
  human: "Person",
  time: "Confirm time",
  promise: "Promised",
  order: "Order",
  form: "Form",
};

/** A computer's list says it once over the rows, not in each of them. */
const GROUP = {
  waits: "Waits for you",
  ai: "AI is answering",
  rest: "All other chats",
} as const;

function ThreadRow({
  desk,
  thread,
  active,
  unread,
  sla,
  now,
  onOpen,
  onAgain,
}: {
  desk: boolean;
  thread: ChatThread;
  active: boolean;
  unread: boolean;
  sla: Sla | null;
  now: Date;
  onOpen: (thread: ChatThread) => void;
  /** The last message didn't go: send it once more from here. */
  onAgain?: (thread: ChatThread) => void;
}) {
  const since = needsPerson(thread)
    ? (thread.waitingSince ?? thread.lastAt)
    : null;
  const gone = !thread.leadId && !thread.waId;
  const failed =
    thread.lastDirection === "out" && thread.lastStatus === "failed";
  // Their messages since this person last read the chat, when the server
  // counts them; a dot when only this phone knows it is unread.
  const count = unread && thread.unread ? thread.unread : 0;
  const again =
    failed &&
    !thread.binned &&
    !noWhatsApp(thread.lastError) &&
    onAgain &&
    thread.lastId;
  return (
    <li>
      <button
        data-sx-feature="chats_thread_open"
        type="button"
        className={styles.row}
        data-active={active || undefined}
        data-unread={unread || undefined}
        data-again={again ? "" : undefined}
        aria-current={active ? "true" : undefined}
        data-row-key={gone ? undefined : thread.key}
        disabled={gone}
        onClick={() => onOpen(thread)}
      >
        <ChatAvatar name={thread.leadName} channel={thread.channel} size={44} />
        <span className={styles.rowMain}>
          <span className={styles.rowTop}>
            <strong>
              <SlideText>{thread.leadName}</SlideText>
            </strong>
            {thread.waId ? (
              <span className={styles.phoneMark} title="Team & partners">
                <UsersRound size={15} strokeWidth={2} aria-hidden="true" />
                <span className={styles.srOnly}>Team &amp; partners</span>
              </span>
            ) : null}
            {desk && since ? (
              <time className={styles.waited} dateTime={since}>
                {waitedFor(since, now)}
              </time>
            ) : (
              <time dateTime={thread.lastAt}>
                {listTime(thread.lastAt, now)}
              </time>
            )}
          </span>
          <span
            className={styles.rowText}
            data-failed={failed ? "" : undefined}
          >
            {thread.lastDirection === "out" ? (
              <Ticks status={thread.lastStatus ?? "sent"} size={14} />
            ) : null}
            <span title={failed ? notSentWords(thread.lastError) : undefined}>
              {failed ? notSentShort(thread.lastError) : previewLine(thread)}
            </span>
            {since ? (
              <span
                className={styles.wait}
                data-tone={waitTone(since, sla, now)}
                title={`Waiting for your answer, ${waitedFor(since, now)}`}
              >
                <span aria-hidden="true">
                  {WORD[thread.turn?.why ?? ""] ?? (desk ? "" : "Reply")}
                </span>
                <span className={styles.srOnly}>
                  Waiting for your answer, {waitedFor(since, now)}
                </span>
              </span>
            ) : withAi(thread) ? (
              <span
                className={styles.wait}
                data-tone="ai"
                title="AI is answering"
              >
                <span aria-hidden="true">{desk ? "" : "AI"}</span>
                <span className={styles.srOnly}>AI is answering</span>
              </span>
            ) : null}
            {count ? (
              <span className={styles.unreadCount}>
                {count > 99 ? "99+" : count}
                <span className={styles.srOnly}> unread</span>
              </span>
            ) : unread ? (
              <span className={styles.unreadDot}>
                <span className={styles.srOnly}>Unread</span>
              </span>
            ) : null}
          </span>
        </span>
      </button>
      {again ? (
        <button
          data-sx-feature="chats_list_send_again"
          type="button"
          className={styles.rowAgain}
          aria-label={`Send again to ${thread.leadName}`}
          title="Send again"
          onClick={() => onAgain(thread)}
        >
          <RotateCcw size={18} strokeWidth={2.25} aria-hidden="true" />
        </button>
      ) : null}
    </li>
  );
}

/**
 * Rows painted with the screen; more as the list nears its end, so a long
 * list doesn't hold up the tap and nothing keeps changing after it (24 Oct
 * 2026: 150 chats took 0.8-2.2 s to appear at a phone's speed, against 0.3 s
 * for 24). Without IntersectionObserver every row shows.
 */
export const FIRST_ROWS = 30;
const MORE_ROWS = 60;

/** The nearest box that scrolls (the list scrolls inside the frame on phones). */
function scrollerOf(element: Element): Element | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  return null;
}

function useRowsShown(total: number) {
  const [rows, setRows] = useState(FIRST_ROWS);
  const more = useRef<HTMLLIElement>(null);
  const watching = typeof IntersectionObserver !== "undefined";
  useEffect(() => {
    const target = more.current;
    if (!watching || !target || rows >= total) return;
    const seen = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting))
          setRows((shown) => shown + MORE_ROWS);
      },
      { root: scrollerOf(target), rootMargin: "0px 0px 800px 0px" },
    );
    seen.observe(target);
    return () => seen.disconnect();
  }, [rows, total, watching]);
  return { limit: watching ? rows : total, more };
}

/** The way to the chats before this month; it says when there are none. */
function OlderChats({
  onOlder,
  older,
}: {
  onOlder?: () => void;
  older: "asking" | Older | null;
}) {
  if (older === "none")
    return (
      <p className={styles.emptyText} role="status">
        No older chats in the last year
      </p>
    );
  if (!onOlder) return null;
  return (
    <>
      {older === "failed" ? (
        <p className={styles.emptyText} role="alert">
          Older chats didn&apos;t load
        </p>
      ) : null}
      <button
        data-sx-feature="chats_list_older"
        type="button"
        className={styles.linkButton}
        aria-busy={older === "asking" || undefined}
        disabled={older === "asking"}
        onClick={onOlder}
      >
        <History size={16} aria-hidden="true" />
        {older === "asking"
          ? "Loading…"
          : older === "failed"
            ? "Try again"
            : "Older chats"}
      </button>
    </>
  );
}

export function ThreadList({
  threads,
  shown,
  marks,
  sla,
  activeKey,
  now,
  onOpen,
  onClear,
  onAgain,
  onOlder,
  older = null,
  canConnect = false,
}: {
  threads: ChatThread[];
  /** The ones the search, the filters and the view leave (inbox-phone.tsx). */
  shown: ChatThread[];
  marks: SeenMarks;
  sla: Sla | null;
  activeKey: string | null;
  now: Date;
  onOpen: (thread: ChatThread) => void;
  onClear: () => void;
  onAgain?: (thread: ChatThread) => void;
  /** Look further back than the last month; none once it is all here. */
  onOlder?: () => void;
  /** How the look further back goes, or ended. */
  older?: "asking" | Older | null;
  /** Owners and admins connect WhatsApp, Messenger and Instagram. */
  canConnect?: boolean;
}) {
  const { limit, more } = useRowsShown(shown.length);
  const desk = useDesk();
  // One heading over all of them would say nothing.
  const grouped = desk && shown.some((thread) => groupOf(thread) !== "rest");
  // Keys on a computer (J/K, Enter): the next chat without the mouse.
  const list = useRef<HTMLUListElement>(null);
  useRowKeys(list, {
    open: (key) => {
      const thread = shown.find((item) => item.key === key);
      if (thread) onOpen(thread);
    },
  });
  if (!threads.length)
    return (
      <div className={styles.listEmpty}>
        <span className={styles.emptyMark} aria-hidden="true">
          <Inbox size={18} />
        </span>
        <p className={styles.emptyTitle}>No chats yet</p>
        <p className={styles.emptyText}>
          When a lead writes on WhatsApp, Messenger or Instagram, the chat shows
          here.
        </p>
        {canConnect ? (
          <Link
            data-sx-feature="chats_thread_list_connect_whats_app"
            href="/settings/apps"
            className={styles.emptyGo}
          >
            Connect WhatsApp
          </Link>
        ) : (
          <Link
            data-sx-feature="chats_thread_list_message_a_lead"
            href="/leads"
            className={styles.emptyGo}
          >
            Message a lead
          </Link>
        )}
      </div>
    );
  if (!shown.length)
    return (
      <div className={styles.listEmpty}>
        <p className={styles.emptyTitle}>Nothing matches</p>
        <button
          data-sx-feature="chats_thread_list_show_all_chats"
          type="button"
          className={styles.linkButton}
          onClick={onClear}
        >
          Show all chats
        </button>
        <OlderChats onOlder={onOlder} older={older} />
      </div>
    );
  return (
    <ul className={styles.listBody} aria-label="Chats" ref={list}>
      {shown.slice(0, limit).map((thread, index, rows) => {
        const group = grouped ? groupOf(thread) : null;
        const first = group && (!index || groupOf(rows[index - 1]) !== group);
        return (
          <Fragment
            key={
              thread.leadId ? `${thread.channel}:${thread.leadId}` : thread.key
            }
          >
            {first ? (
              <li className={styles.group} data-group={group}>
                <h2>{GROUP[group]}</h2>
              </li>
            ) : null}
            <ThreadRow
              desk={desk}
              thread={thread}
              active={thread.key === activeKey}
              unread={thread.key !== activeKey && isUnread(thread, marks)}
              sla={sla}
              now={now}
              onOpen={onOpen}
              onAgain={onAgain}
            />
          </Fragment>
        );
      })}
      {limit < shown.length ? (
        <li ref={more} className={styles.moreRows} aria-hidden="true" />
      ) : onOlder || older === "none" ? (
        <li className={styles.olderRow}>
          <OlderChats onOlder={onOlder} older={older} />
        </li>
      ) : null}
    </ul>
  );
}
