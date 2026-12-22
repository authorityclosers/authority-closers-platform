"use client";

/**
 * The Chats list: one row per conversation, waiting ones first. Each row has
 * the lead's name with capitals, the newest line, its time, how many of their
 * messages are unread, the app it is on (its mark and name), how long they
 * have waited for an answer and, for managers, the seller (owner, 22 Oct
 * 2026: "hard to tell which chat is which").
 */

import {
  Hourglass,
  Inbox,
  ListFilter,
  Trash2,
  UserRoundX,
  UsersRound,
  X,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { shortName } from "../display-name";
import { SlideText } from "../report-library/call-parts";
import { useOnPhone } from "../ui/desk";
import { Avatar } from "../ui/kit";
import { Picker } from "../ui/picker";
import { useRowKeys } from "../ui/row-keys";
import { ChannelMark, ChatAvatar } from "./channel-mark";
import {
  CHANNEL_LABEL,
  CHANNELS,
  TEAM_CHAT_LABEL,
  filterThreads,
  isUnread,
  listTime,
  previewLine,
  waitedFor,
  waitTone,
  type ChatChannel,
  type ChatFilter,
  type ChatThread,
  type Scope,
  type SeenMarks,
  type Sla,
} from "./chats-client";
import styles from "./chats.module.css";
import { Ticks } from "./ticks";

const SCOPES: { key: Scope; label: string }[] = [
  { key: "all", label: "Everyone" },
  { key: "mine", label: "Mine" },
  { key: "unassigned", label: "Unassigned" },
];

// The list's skeleton lives in the light chats-skeleton.tsx (root loading).
export { ThreadListSkeleton } from "./chats-skeleton";

export function ThreadFilters({
  filter,
  onChange,
  showScopes,
  counts,
  channels,
  resultCount,
}: {
  filter: ChatFilter;
  onChange: (next: ChatFilter) => void;
  /** Managers with owners known: All, Mine, Unassigned. */
  showScopes: boolean;
  counts: { waiting: number };
  /** The channels this organisation's chats use (a choice each). */
  channels: ChatChannel[];
  resultCount?: number;
}) {
  // Owner, 22 Oct 2026: one row of small controls, then the chats.
  const [searching, setSearching] = useState(false);
  const shown = CHANNELS.filter((channel) => channels.includes(channel));
  if (searching || filter.search)
    return (
      <div className={styles.filters}>
        <label className={styles.search}>
          <ListFilter size={14} aria-hidden="true" />
          <input
            data-sx-feature="chats_filter_search"
            data-sx-search=""
            data-sx-results={resultCount}
            type="search"
            value={filter.search}
            placeholder="Filter by name"
            aria-label="Filter chats by name"
            autoFocus={!filter.search}
            onChange={(event) =>
              onChange({ ...filter, search: event.target.value })
            }
          />
          <button
            data-sx-feature="chats_filter_search_clear"
            data-sx-clears="chats_filter_search"
            type="button"
            className={styles.searchClose}
            aria-label="Clear the name filter"
            onClick={() => {
              onChange({ ...filter, search: "" });
              setSearching(false);
            }}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </label>
      </div>
    );
  // sx-redesign board pick (owner, 21 Nov 2026): All | Waiting as the v1.90
  // Home pills first, then the quieter pickers and the name filter.
  return (
    <div className={styles.filters}>
      <div className={styles.filterRow} role="group" aria-label="Show">
        <div className={styles.segment}>
          <button
            data-sx-feature="chats_filter_waiting"
            data-sx-kind="change"
            data-sx-value="all"
            type="button"
            className={styles.segmentItem}
            aria-pressed={!filter.waitingOnly}
            onClick={() => onChange({ ...filter, waitingOnly: false })}
          >
            All
          </button>
          <button
            data-sx-feature="chats_filter_waiting"
            data-sx-kind="toggle"
            data-sx-value={filter.waitingOnly ? "all" : "waiting"}
            type="button"
            className={styles.segmentItem}
            aria-pressed={filter.waitingOnly}
            onClick={() =>
              onChange({ ...filter, waitingOnly: !filter.waitingOnly })
            }
          >
            <Hourglass size={13} aria-hidden="true" />
            Waiting{counts.waiting ? ` ${counts.waiting}` : ""}
          </button>
        </div>
        {showScopes ? (
          <label className={styles.pickChip}>
            <Picker
              data-sx-feature="chats_filter_owner"
              sxKeys={["all", "mine", "unassigned"]}
              mode="cell"
              title="Whose chats"
              ariaLabel="Whose chats"
              value={filter.scope}
              options={SCOPES}
              onChange={(key) => {
                if (key) onChange({ ...filter, scope: key as Scope });
              }}
            />
          </label>
        ) : null}
        {shown.length > 1 ? (
          <label className={styles.pickChip}>
            {filter.channel === "all" ? null : (
              <ChannelMark channel={filter.channel} size={14} />
            )}
            <Picker
              data-sx-feature="chats_filter_channel"
              sxKeys={["all", "whatsapp", "messenger", "instagram"]}
              title="Channel"
              ariaLabel="Channel"
              value={filter.channel}
              options={[
                { key: "all", label: "All apps" },
                ...shown.map((channel) => ({
                  key: channel,
                  label: CHANNEL_LABEL[channel],
                })),
              ]}
              onChange={(key) => {
                if (key)
                  onChange({ ...filter, channel: key as ChatChannel | "all" });
              }}
            />
          </label>
        ) : null}
        {/* A filter in words, not a second magnifier: the header's search is
            the app's search (Liquid Glass, 22 Oct 2026). */}
        <button
          data-sx-feature="chats_filter_search_open"
          type="button"
          className={styles.chip}
          aria-label="Filter chats by name"
          onClick={() => setSearching(true)}
        >
          <ListFilter size={13} aria-hidden="true" />
          <span className={styles.chipWord}>Name</span>
        </button>
      </div>
    </div>
  );
}

function ThreadRow({
  phone,
  thread,
  active,
  unread,
  sla,
  showOwner,
  now,
  onOpen,
}: {
  /** A phone's row: two lines, with marks for what the third one says. */
  phone: boolean;
  thread: ChatThread;
  active: boolean;
  unread: boolean;
  sla: Sla | null;
  showOwner: boolean;
  now: Date;
  onOpen: (thread: ChatThread) => void;
}) {
  const since = thread.waiting ? (thread.waitingSince ?? thread.lastAt) : null;
  const gone = !thread.leadId && !thread.waId;
  const failed =
    thread.lastDirection === "out" && thread.lastStatus === "failed";
  // Their messages since this person last read the chat, when the server
  // counts them; a dot when only this phone knows it is unread.
  const count = unread && thread.unread ? thread.unread : 0;
  // How long they have waited. On a phone it stands where the time does (it is
  // the same moment, said as what matters), so the message under it has room.
  const wait = since ? (
    <span
      className={styles.wait}
      data-tone={waitTone(since, sla, now)}
      title="Waiting for a reply"
    >
      <Hourglass size={11} aria-hidden="true" />
      <span className={styles.waitWhole}>{waitedFor(since, now)}</span>
      {/* A narrow row (a phone, or beside an open chat) says the biggest
          part: "1 h", "2 d". */}
      <span className={styles.waitShort} aria-hidden="true">
        {waitedFor(since, now).split(" ").slice(0, 2).join(" ")}
      </span>
    </span>
  ) : null;
  return (
    <li>
      <button
        data-sx-feature="chats_thread_open"
        type="button"
        className={styles.row}
        data-active={active || undefined}
        data-unread={unread || undefined}
        aria-current={active ? "true" : undefined}
        data-row-key={gone ? undefined : thread.key}
        disabled={gone}
        onClick={() => onOpen(thread)}
      >
        <ChatAvatar name={thread.leadName} channel={thread.channel} />
        <span className={styles.rowMain}>
          <span className={styles.rowTop}>
            <strong>
              <SlideText>{thread.leadName}</SlideText>
            </strong>
            {/* Phones: what the line under it said in words, as marks. */}
            {!phone ? null : thread.waId ? (
              <UsersRound
                className={styles.phoneMark}
                size={15}
                strokeWidth={2}
                aria-hidden="true"
              />
            ) : thread.binned ? (
              <Trash2
                className={styles.phoneMark}
                size={15}
                strokeWidth={2}
                aria-hidden="true"
              />
            ) : null}
            {(phone && wait) || (
              <time dateTime={thread.lastAt}>
                {listTime(thread.lastAt, now)}
              </time>
            )}
          </span>
          <span className={styles.rowText}>
            {thread.lastDirection === "out" ? (
              <Ticks status={thread.lastStatus ?? "sent"} size={14} />
            ) : null}
            {/* A phone has a Not sent view of its own (inbox-phone.tsx). */}
            {!phone && failed ? (
              <em className={styles.rowFailed} aria-hidden="true">
                Not sent
              </em>
            ) : null}
            <span>{previewLine(thread)}</span>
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
          <span className={styles.rowMeta}>
            {/* Owner, 22 Oct: which app each chat is on, in words. */}
            <span
              className={styles.channelTag}
              data-channel={thread.channel}
              data-app={thread.waId || gone ? undefined : ""}
            >
              <ChannelMark channel={thread.channel} size={13} />
              {thread.waId
                ? TEAM_CHAT_LABEL
                : gone
                  ? "Lead removed"
                  : CHANNEL_LABEL[thread.channel]}
            </span>
            {thread.binned ? (
              <span className={styles.channelTag}>In the Bin</span>
            ) : null}
            {showOwner && !thread.waId ? (
              <span
                className={styles.owner}
                data-none={!thread.ownerId || undefined}
                title={thread.ownerName ?? undefined}
              >
                <span className={styles.ownerFace} aria-hidden="true">
                  {thread.ownerId ? (
                    <Avatar
                      name={thread.ownerName ?? "?"}
                      photoUrl={`/v1/people/${thread.ownerId}/photo`}
                      size={phone ? 20 : 18}
                    />
                  ) : (
                    <UserRoundX size={phone ? 18 : 14} strokeWidth={2} />
                  )}
                </span>
                <span className={styles.ownerName}>
                  {thread.ownerName
                    ? shortName(thread.ownerName)
                    : "Unassigned"}
                </span>
              </span>
            ) : null}
            {phone ? null : wait}
          </span>
        </span>
      </button>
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

export function ThreadList({
  threads,
  only,
  filter,
  me,
  marks,
  sla,
  activeKey,
  showOwner,
  now,
  onOpen,
  onClear,
  canConnect = false,
}: {
  threads: ChatThread[];
  /** The chats the phone's own views leave (inbox-phone.tsx). */
  only?: ChatThread[];
  filter: ChatFilter;
  me: string | null;
  marks: SeenMarks;
  sla: Sla | null;
  activeKey: string | null;
  showOwner: boolean;
  now: Date;
  onOpen: (thread: ChatThread) => void;
  onClear: () => void;
  /** Owners and admins connect WhatsApp, Messenger and Instagram. */
  canConnect?: boolean;
}) {
  const phone = useOnPhone();
  const shown = filterThreads(only ?? threads, filter, me);
  const { limit, more } = useRowsShown(shown.length);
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
      </div>
    );
  return (
    <ul className={styles.listBody} aria-label="Chats" ref={list}>
      {shown.slice(0, limit).map((thread) => (
        <ThreadRow
          key={thread.key}
          phone={phone}
          thread={thread}
          active={thread.key === activeKey}
          unread={thread.key !== activeKey && isUnread(thread, marks)}
          sla={sla}
          showOwner={showOwner}
          now={now}
          onOpen={onOpen}
        />
      ))}
      {limit < shown.length ? (
        <li ref={more} className={styles.moreRows} aria-hidden="true" />
      ) : null}
    </ul>
  );
}
