"use client";

/**
 * To call (the desk): the due-now list (overdue first, then call now, then
 * later today), what's coming up and my day. Plain words only; nothing
 * internal on screen (owner, 16 Oct).
 *
 * Owner, 22 Oct 2026: no big green card, no wide switches, no big "All
 * clear" panel and no list of links at the bottom. The page's stage tabs
 * carry the counts, Start calling sits in the bar above the tab bar, an
 * empty list is one line with one action, and Leads' settings live in its
 * ⋯ menu. Rows still swipe right to call and left to WhatsApp (now with the
 * apps' own marks), and a long hold opens quick actions.
 */

import {
  RotateCcw,
  CalendarClock,
  AlarmClock,
  Check,
  ChevronRight,
  Clock3,
  Hand,
  Inbox,
  Mail,
  Phone,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  createContext,
  useContext,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { ChannelMark } from "../chats/channel-mark";
import { haptic } from "../ui/haptics";
import { Avatar, Badge, Button, Kpi, Panel, Tiles, type Tone } from "../ui/kit";
import { Slide } from "../ui/one/one";
import { useRowKeys } from "../ui/row-keys";
import {
  arrivedAt,
  arrivedShort,
  fullTime,
  isNewSince,
  useSeenAt,
} from "./arrival";
import { firstTap } from "./first-tap";
import { useRowGestures } from "./gestures";
import {
  ago,
  deskSections,
  minutesLabel,
  when,
  type Desk,
  type LeadRow,
  noCallsTo,
} from "./leads-client";
import styles from "./leads.module.css";
import { reportCallPress } from "./phone-call-steps";
import { placed } from "./row-window";
import { StageGlyph } from "./journey/stage-glyph";
import { noReplyYet, stageInRow } from "./lists/lists";
import { LeadPeek, type PeekPart } from "./lead-peek";
import { shortSource, sourceKind, SourceMark, sourceText } from "./source-mark";
import { TagChips } from "./tag-chips";
import { CallGlyph, WhatsAppLogo } from "./brand-glyphs";

const WHY_TONE: Record<LeadRow["why_kind"], Tone> = {
  due: "warn",
  new: "accent",
  retry: "neutral",
  later: "neutral",
  open: "neutral",
  closed: "good",
  waiting: "bad",
};

/**
 * An older enquiry: a Facebook Page's lead sent before the Page was connected,
 * brought in on purpose and kept on Cold (owner, 2 Nov 2026). It says so, with
 * the day the person sent it, never "New lead · just now". Null for any other.
 */

export function olderEnquiry(row: LeadRow): string | null {
  if (row.source !== "meta" || row.side !== "cold") return null;
  const sent = new Date(row.received_at ?? row.created_at);
  return `Older enquiry · ${sent.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`;
}

/** "Why now" plus the time that makes it urgent, in the seller's own clock. */
export function whyLine(row: LeadRow, now: Date = new Date()): string {
  if (row.missed_at)
    return `Missed call ${ago(row.missed_at, now)}${
      (row.missed_calls ?? 0) > 1 ? ` · ${row.missed_calls} calls` : ""
    } · call back`;
  if (row.why_kind === "new")
    return olderEnquiry(row) ?? `${row.why} · ${ago(row.created_at, now)}`;
  if (
    row.next_action_at &&
    (row.why_kind === "due" || row.why_kind === "retry")
  )
    return `${row.why} · was ${when(row.next_action_at, now)}`;
  if (
    row.next_action_at &&
    (row.why_kind === "later" || row.why_kind === "open")
  )
    return `${row.why} · ${when(row.next_action_at, now)}`;
  return row.why;
}

/** The server's why when it only names the stage ("Won", "Open Leads",
 *  "Meeting Done due"), which the line above already says. */
const stageAgain = (row: LeadRow) =>
  row.why === row.stage_label || row.why === `${row.stage_label} due`;

/** A compact row's third line: the next action and its time, never the stage
 *  again (owner, 31 Oct 2026: "New lead" twice on one row; phone personas,
 *  1 Nov 2026: "Won Won", "Interested twice"). Nothing for a closed lead. */
export function nextLine(row: LeadRow, now: Date = new Date()): string {
  const wait = waiting(row, now);
  if (!row.missed_at && wait !== null) return `Waiting ${waitWords(wait)}`;
  if (!row.missed_at && row.why_kind === "new")
    return olderEnquiry(row) ?? `Added ${ago(row.created_at, now)}`;
  if (!row.missed_at && row.why_kind === "closed") return "";
  const why = !stageAgain(row)
    ? row.why
    : row.why_kind === "due"
      ? "Due"
      : row.next_action_at
        ? "Next call"
        : "No next call yet";
  // Late is said by its colour, so the time stays short and is never cut.
  if (
    row.next_action_at &&
    (row.why_kind === "due" || row.why_kind === "retry")
  )
    return `${why} · ${when(row.next_action_at, now)}`;
  return whyLine({ ...row, why }, now);
}

/** A passed time, short enough for one line: today's time alone, "yesterday
 *  6:00 pm", else the day without its time ("31 Oct"). */
export function dueWords(iso: string, now: Date): string {
  const said = when(iso, now);
  if (said.startsWith("today ")) return said.slice("today ".length);
  if (said.startsWith("yesterday ")) return said;
  return new Date(iso).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
  });
}

/** A work-view row's last line, only when someone needs to act (bug 156, 3 Nov
 *  2026; the Leads L1 judge, 8 Nov 2026: other rows are two lines): a follow-up
 *  late, reading "Late · today 2:00 pm" or "Late · yesterday 7:36 pm" (the
 *  word saying it as well as the colour; v1.93: short enough for one line at
 *  390, "was due" went); one due today; a missed call to return; no owner yet;
 *  or a new enquiry's wait. Empty otherwise. */
export function stepLine(
  row: LeadRow,
  now: Date = new Date(),
): { text: string; late: boolean } {
  if (
    !row.missed_at &&
    row.why_kind !== "closed" &&
    row.next_action_at &&
    late(row, now.getTime())
  )
    return {
      late: true,
      text: when(row.next_action_at, now).startsWith("today ")
        ? when(row.next_action_at, now)
        : dueWords(row.next_action_at, now),
    };
  const today =
    !!row.next_action_at &&
    row.why_kind !== "closed" &&
    when(row.next_action_at, now).startsWith("today ");
  const act =
    !!row.missed_at ||
    row.why_kind === "waiting" ||
    row.why_kind === "due" ||
    today ||
    waiting(row, now) !== null;
  return { late: false, text: act ? nextLine(row, now) : "" };
}

/**
 * Speed to lead (competitor teardown 4, 1 Nov 2026; Privyr's Uncontacted): a
 * new Inbound enquiry nobody has contacted yet counts its minutes, amber from
 * 5 and red from 15, for its first day; the first real contact stops it. A
 * Cold list never waits on anyone. Minutes, or null when it doesn't apply.
 */
export function waiting(row: LeadRow, now: Date = new Date()): number | null {
  if (row.why_kind !== "new" || row.side === "cold") return null;
  if (row.last_contact_at || (row.attempts ?? 0) > 0) return null;
  const minutes = Math.floor(
    (now.getTime() - Date.parse(row.created_at)) / 60_000,
  );
  return minutes >= 0 && minutes < 24 * 60 ? minutes : null;
}

/** "12 min", "3 h". */
export const waitWords = (minutes: number) =>
  minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`;

/** The waiting line's colour: amber from 5 minutes, red from 15. */
export function waitTone(minutes: number | null): Tone | undefined {
  if (minutes === null || minutes < 5) return undefined;
  return minutes < 15 ? "warn" : "bad";
}

/** Truly late: its follow-up time has passed. */
const late = (row: LeadRow, now: number = Date.now()) =>
  !!row.next_action_at && Date.parse(row.next_action_at) < now;

/** How many calls are due right now: late ones, new leads and retries due. */
export function dueNow(desk: Pick<Desk, "queue">): number {
  return desk.queue.filter(
    (row) => row.overdue || !["later", "open", "closed"].includes(row.why_kind),
  ).length;
}

/**
 * Leads to call now, each once: those who called and weren't reached (Call back), and
 * those due now. The To call tab and the app's badge say this one number (Redmi, 23 Oct
 * 2026: the tab said 0 over a Call back row; the server's badge counts the same).
 */
export function toCallNow(desk: Pick<Desk, "queue" | "call_back">): number {
  const leads = new Set((desk.call_back ?? []).map((row) => row.lead_id));
  for (const row of desk.queue)
    if (row.overdue || !["later", "open", "closed"].includes(row.why_kind))
      leads.add(row.lead_id);
  return leads.size;
}

// Where the lead came from: its words live beside its mark (source-mark.tsx).
export { sourceText } from "./source-mark";

/** What a list row can do beyond opening: swipe and hold (fingers only). */
export type RowActions = {
  onCall?: (row: LeadRow) => void;
  /** L on a computer: the lead opens on "How did the call go?". */
  onLog?: (row: LeadRow) => void;
  onMessage?: (row: LeadRow) => void;
  onHold?: (row: LeadRow) => void;
  /** The card's own buttons: one tap to call, WhatsApp or email (owner, 24 Oct 2026). */
  onTap?: (row: LeadRow, channel: QuickChannel) => void;
};

export type QuickChannel = "call" | "whatsapp" | "email";

/** A meeting stage by its name, for its mark (as Home's follow-ups do). */
export function stageMilestone(label?: string | null): string | undefined {
  const words = (label ?? "").toLowerCase();
  if (/meeting (done|held)/.test(words)) return "appointment_done";
  if (/meeting/.test(words)) return "appointment_booked";
  return undefined;
}

const upFirst = (words: string) =>
  words ? words[0].toLocaleUpperCase() + words.slice(1) : words;

/** The next step's word as a small mark on a phone's strip, its time in full
 *  (owner, live bench, 12 Dec 2026: "Try again or the time makes it a bit
 *  long and it crunches; make Try again a small icon"). The word stays for a
 *  screen reader, and on a wider screen it shows. */
const STEP_MARKS: Record<string, typeof RotateCcw> = {
  "Try again": RotateCcw,
  "Follow-up": CalendarClock,
  "Next call": CalendarClock,
  Due: AlarmClock,
};

function StepWords({ line }: { line: string }) {
  const cut = line.indexOf(" · ");
  const word = cut > 0 ? line.slice(0, cut) : "";
  const Mark = STEP_MARKS[word];
  if (!Mark) return <>{line}</>;
  return (
    <>
      <Mark
        size={14}
        strokeWidth={2.25}
        className={styles.stepMark}
        aria-hidden="true"
      />
      <span className={styles.stepWord}>{`${word} · `}</span>
      {line.slice(cut + 3)}
    </>
  );
}

/** "today, 6:02 pm", "yesterday, 10:19 pm", "10 Dec, 9:05 am". */
export function cameWords(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const time = at
    .toLocaleTimeString("en-IN", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    })
    .replace(/\s?(am|pm)$/i, (_, half: string) => ` ${half.toLowerCase()}`);
  const start = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(now) - start(at)) / 86_400_000);
  const day =
    days === 0
      ? "today"
      : days === 1
        ? "yesterday"
        : at.toLocaleDateString("en-IN", {
            day: "numeric",
            month: "short",
            ...(at.getFullYear() === now.getFullYear()
              ? {}
              : { year: "numeric" }),
          });
  return `${day}, ${time}`;
}

/**
 * The time the server drew the rows at, for the browser's first draw only: a
 * minute that turns between the two ("Waiting 5 min", then "6 min") made React
 * redraw the page and report a glitch (18 Dec 2026). Null: this phone's clock.
 */
export const DrawnAt = createContext<string | null>(null);

/** A source's words up to "Added by hand" keep their room on a phone's row; a
 *  longer one (a file's own list name) gives way to the time and the owner. */
const LONG_SOURCE = 13;

export function LeadLine({
  row,
  onOpen,
  showOwner = false,
  actions,
  compact = false,
  stageWord,
  stageTone,
  quietLate = false,
  onPick,
  picking,
  onToggle,
  fresh = false,
  current = false,
  at,
  index,
  count,
  kind,
}: {
  row: LeadRow;
  onOpen: (leadId: string) => void;
  showOwner?: boolean;
  actions?: RowActions;
  /** In a long list drawn near the view only (row-window.ts): the row's top
   *  in the list, its place, the list's length, and its kind for the list's
   *  row heights. */
  at?: number;
  index?: number;
  count?: number;
  kind?: string;
  /** Moves on in a minute without news, so a kept row's "5 min ago" does too. */
  minute?: number;
  /** Dipak's handoff (31 Oct 2026, items 74-79): the name, "Stage · Source",
   *  the next action, Call and WhatsApp (bug 156, 3 Nov 2026). */
  compact?: boolean;
  /** The stage's name on the side shown (the first is Unworked on Cold Leads). */
  stageWord?: string;
  /** The stage's colour (journey/stage-look.ts), the dot before its name. */
  stageTone?: string;
  /** Never red, even when late: Cold Leads for a seller (owner, 31 Oct 2026). */
  quietLate?: boolean;
  /** An owner's tick beside the row on a computer: start picking (bug report 130). */
  onPick?: (row: LeadRow) => void;
  /** Select is on, and whether this lead is ticked: the same card, its face
   *  the tick, a tap ticks it (owner, live bench, 12 Dec 2026: "in select
   *  the cards go back to the old layout"). */
  picking?: { picked: boolean } | null;
  onToggle?: (row: LeadRow) => void;
  /** Just arrived: the row pulses once as it joins the list (competitor teardown 12). */
  fresh?: boolean;
  /** The lead open beside the list (round-2 board 3, option C): marked as
   *  the current row. */
  current?: boolean;
}) {
  const reachable = !!row.phone_last4;
  const mayCall = reachable && !noCallsTo(row.permit?.call);
  const {
    row: rowRef,
    face,
    bind,
  } = useRowGestures({
    onSwipeRight:
      !picking && mayCall && actions?.onCall
        ? () => actions.onCall?.(row)
        : undefined,
    onSwipeLeft:
      !picking && reachable && actions?.onMessage
        ? () => actions.onMessage?.(row)
        : undefined,
    onHold:
      !picking && actions?.onHold ? () => actions.onHold?.(row) : undefined,
  });
  // A work-view row (Leads L1): the name; the stage's dot, its name and the
  // source, and an older enquiry's day; then, when someone needs to act, the
  // next step (a new enquiry's wait among them).
  const drawnAt = useContext(DrawnAt);
  const now = drawnAt ? new Date(drawnAt) : new Date();
  const step = compact ? stepLine(row, now) : null;
  const [peek, setPeek] = useState<{ part: PeekPart; open: boolean } | null>(
    null,
  );
  // An owner's row for a lead nobody has (owner, 16 Nov 2026: "new meta ad ·
  // no owner yet · waiting for an owner" read lopsided): one status line,
  // "New · Meta ad · No owner", and no owner or waiting line under it.
  const unowned = compact && showOwner && !row.owner_name;
  const line = step
    ? unowned && !step.late && row.why_kind === "waiting"
      ? ""
      : step.text
    : whyLine(row, now);
  const older = compact ? olderEnquiry(row) : null;
  // When it came in, short, at the name's end; New since the last visit.
  const seenAt = useSeenAt();
  const arrived = arrivedAt(row);
  const isNew = isNewSince(row, seenAt);
  // The source's kind only; the programme is the lead page's (part 01).
  const from = shortSource(row).split(" · ")[0];
  const sub = compact ? (
    <>
      {/* The stage's own drawn mark, not a dot (owner, live bench, 12 Dec
          2026: "no dots on new leads, special specific icons"). */}
      <StageGlyph
        kind={noReplyYet(row) ? "follow_up" : row.stage}
        milestone={
          noReplyYet(row) ? undefined : stageMilestone(row.stage_label)
        }
        color={stageTone}
        size={18}
        className={styles.stageGlyph}
      />
      <span className={styles.leadStage}>
        {stageWord ?? stageInRow(row, row.stage_label)}
      </span>{" "}
      {/* One part, its "·" leading it, so a wrap never splits "Meta Ads" or
          ends a line on "·" (v1.93 judge, round 3). */}
      {/* The source and what follows it ("Meta Ads · Sneha"), as one line
          on a phone (v1.96 device polish: "· Venkatesh" and "· Meta Ads"
          wrapped onto lines of their own at 360). */}
      <span
        className={styles.leadMeta}
        data-long={from.length > LONG_SOURCE || undefined}
      >
        <span
          className={`${styles.leadPart} ${styles.leadSourcePart}`}
          data-peek="source"
        >
          <span className={styles.leadSep}>· </span>
          <span className={styles.leadSourceMark}>
            <SourceMark kind={sourceKind(row)} />
          </span>
          <span
            className={styles.leadSource}
            title={row.source_label || undefined}
          >
            {from}
          </span>
        </span>
        {showOwner && row.owner_name ? (
          <>
            {" "}
            <span
              className={`${styles.leadPart} ${styles.leadOwnerWord}`}
              data-peek="owner"
            >
              <span className={styles.leadSep}>· </span>
              {/* The seller's own small face, the size of the words: their
                  photo when they have set one, else their initials (owner,
                  live bench, 15 Dec 2026: "use the seller's profile icon,
                  small as the font, but use it"; this replaces 12 Dec's
                  photo-only rule). */}
              <span className={styles.ownerFace} aria-hidden="true">
                <Avatar
                  key={row.owner_photo_url ?? row.owner_name}
                  name={row.owner_name}
                  photoUrl={row.owner_photo_url ?? undefined}
                  size={16}
                />
              </span>
              {/* The name steps aside for the face when large text leaves
                  no room (leads.module.css, lead-card container). */}
              <span className={styles.ownerName}>
                <Slide>{row.owner_name.trim().split(/\s+/)[0]}</Slide>
              </span>
            </span>
          </>
        ) : null}
        {older ? (
          <>
            {" "}
            <span className={styles.leadPart}>
              <span className={styles.leadSep}>· </span>
              {older}
            </span>
          </>
        ) : null}
        {unowned ? (
          <>
            {" "}
            <span className={styles.leadPart}>
              <span className={styles.leadSep}>· </span>
              No owner
            </span>
          </>
        ) : null}{" "}
        <span
          className={`${styles.leadPart} ${styles.leadSubAge}`}
          title={`Came in ${fullTime(arrived)}`}
          data-lead-age=""
          data-peek="time"
        >
          <span className={styles.leadSep}>· </span>
          {/* A phone says when it came, to the minute (owner, live bench, 12
              Dec 2026: "when it was generated is very important"); a
              computer keeps the short age. */}
          <Clock3 size={13} className={styles.metaIcon} aria-hidden="true" />
          <span
            className={styles.ageShort}
            data-full={upFirst(cameWords(arrived, now))}
          >
            {arrivedShort(arrived, now)}
          </span>
        </span>
      </span>
    </>
  ) : (
    [row.interest, row.company, row.city].filter(Boolean).join(" · ")
  );
  // Tags (0165, v1.94): one small chip and "+N" on line 3, after the next
  // step, so line 2 never grows a line (L1); with no next step, line 3 is
  // the tags alone.
  const chips = row.tags?.length ? (
    <TagChips tags={row.tags} max={1} inline={!!line} />
  ) : null;
  const red = !!step?.late && !quietLate;
  const tap = actions?.onTap;
  // A tap felt at once, while the lead opens to call or message (friction
  // report, 25 Oct 2026: Call showed nothing for about a second).
  const press: NonNullable<typeof tap> = (...args) => {
    haptic("tap");
    tap?.(...args);
  };
  const tags = (
    <>
      <Badge
        tone={
          row.stage === "won"
            ? "good"
            : row.stage === "lost"
              ? "bad"
              : "neutral"
        }
      >
        {row.stage_label}
      </Badge>
      <span className={styles.leadOwner}>
        {showOwner ? (row.owner_name ?? "No owner yet") : sourceText(row)}
      </span>
    </>
  );
  return (
    <li
      ref={rowRef}
      className={styles.leadLine}
      style={placed(at)}
      aria-setsize={count}
      aria-posinset={index === undefined ? undefined : index + 1}
      data-row-kind={kind}
      data-lead-row=""
      data-row-key={row.lead_id}
      data-overdue={(compact ? red : row.overdue) || undefined}
      data-fresh={fresh || undefined}
      aria-current={current ? "true" : undefined}
      {...bind}
    >
      {reachable && actions ? (
        // Owner, 22 Oct: the swipes show what they do, with the apps' marks.
        <span className={styles.swipeBack} aria-hidden="true">
          {mayCall ? (
            <span data-side="right">
              <span className={styles.swipeIcon}>
                <Phone size={18} />
              </span>
              Call
            </span>
          ) : null}
          <span data-side="left">
            <span className={styles.swipeIcon}>
              <ChannelMark channel="whatsapp" size={22} />
            </span>
            WhatsApp
          </span>
        </span>
      ) : null}
      <div
        ref={face}
        className={styles.leadFace}
        data-quick={tap ? "" : undefined}
        data-compact={compact ? "" : undefined}
        data-picking={picking ? "" : undefined}
        data-picked={picking?.picked ? "" : undefined}
        // The stage's colour, for the phone card's status strip.
        style={
          compact && stageTone
            ? ({ "--stage-tone": stageTone } as CSSProperties)
            : undefined
        }
      >
        {onPick ? (
          <button
            type="button"
            className={styles.hoverPick}
            aria-label={`Select ${row.name}`}
            onClick={() => onPick(row)}
          />
        ) : null}
        <button
          type="button"
          className={styles.leadButton}
          {...(picking
            ? {
                role: "checkbox",
                "aria-checked": picking.picked,
                "aria-label": `Select ${row.name}`,
              }
            : {})}
          onClick={(event) => {
            if (picking) {
              onToggle?.(row);
              return;
            }
            // A tapped source, time, owner or next step opens its quick
            // look; the rest of the card opens the lead (owner, live bench,
            // 12 Dec 2026).
            const part = compact
              ? (event.target as HTMLElement).closest<HTMLElement>(
                  "[data-peek]",
                )?.dataset.peek
              : undefined;
            if (part) {
              setPeek({ part: part as PeekPart, open: true });
              return;
            }
            // The face picks the lead and opens its menu, as a long press
            // does (owner, live bench, 12 Dec 2026: "click to select and
            // open the selector menu").
            if (
              compact &&
              actions?.onHold &&
              (event.target as HTMLElement).closest("[data-face-menu]")
            ) {
              haptic("tap");
              actions.onHold(row);
              return;
            }
            onOpen(row.lead_id);
          }}
          {...(picking ? {} : { "aria-label": `Open ${row.name}` })}
        >
          {compact ? (
            <span
              className={styles.leadAvatar}
              data-face-menu={actions?.onHold ? "" : undefined}
            >
              {picking?.picked ? (
                <span className={styles.leadTick} aria-hidden="true">
                  <Check size={20} strokeWidth={3} />
                </span>
              ) : (
                <Avatar name={row.name} size={40} />
              )}
              {picking && !picking.picked ? (
                <span className={styles.leadTickRing} aria-hidden="true" />
              ) : null}
            </span>
          ) : (
            <Avatar name={row.name} size={34} />
          )}
          <span className={styles.leadMain}>
            <span className={styles.leadName}>
              <span
                className={styles.leadNameText}
                // A long name steps down a size before it takes two lines
                // (owner, live bench, 12 Dec 2026).
                data-long={compact && row.name.length > 22 ? "" : undefined}
              >
                {compact ? <Slide>{row.name}</Slide> : row.name}
              </span>
              {/* When it came in, at the line's end; New since the last
                visit (owner, 16 Nov 2026). A work-view row keeps the name
                line for the whole name (v1.93): its age ends line 2. */}
              <span className={styles.leadWhen}>
                {isNew ? (
                  <span className={styles.leadNew} data-lead-new="">
                    New
                  </span>
                ) : null}
                {compact ? null : (
                  <span
                    className={styles.leadAge}
                    title={`Came in ${fullTime(arrived)}`}
                    data-lead-age=""
                  >
                    {arrivedShort(arrived, now)}
                  </span>
                )}
              </span>
            </span>
            {sub && compact ? (
              // Lines 2 and 3 (v1.93), in parts that wrap whole: "● Interested
              // · Website · Sneha · 5 d", then the next step on its own line.
              // On a phone an owner's row reads "● Meeting Scheduled", then
              // "Meta Ads · Sneha  Late · 1 Nov" (round-3 judge: three lines);
              // the age stays on the lead's page there.
              <span
                className={styles.leadSub}
                data-aged=""
                data-owned={showOwner ? "" : undefined}
              >
                <span className={styles.leadSubWords}>{sub}</span>
                {line ? (
                  <>
                    {" "}
                    <span
                      className={styles.leadWhy}
                      data-tagged={chips ? "" : undefined}
                      data-peek={line ? "step" : undefined}
                      data-tone={
                        // Red only for Late (part 01; L1): a wait is quiet.
                        row.missed_at || red
                          ? "bad"
                          : step
                            ? undefined
                            : WHY_TONE[row.why_kind]
                      }
                    >
                      {/* One box, so the words keep their spaces when the
                          tags sit beside them (v1.94). */}
                      <span>
                        {step?.late ? (
                          <>
                            <span className={styles.lateWord}>Late</span>
                            {` · ${line}`}
                          </>
                        ) : (
                          <StepWords line={line} />
                        )}
                      </span>
                      {chips}
                    </span>
                  </>
                ) : chips ? (
                  <>
                    {" "}
                    <span className={styles.leadWhy} data-tagged="">
                      {chips}
                    </span>
                  </>
                ) : (
                  // No next step: the strip's right end says the card opens,
                  // so it is never half empty (owner, live bench, 12 Dec 2026).
                  <ChevronRight
                    size={16}
                    className={styles.leadStripEnd}
                    aria-hidden="true"
                  />
                )}
              </span>
            ) : sub ? (
              <span className={styles.leadSub}>{sub}</span>
            ) : null}
            {/* The owner's view: who owns the lead, on its own line (part 01). */}
            {compact && showOwner && !unowned ? (
              <span className={styles.leadOwnerLine}>
                {row.owner_name ? `Owner: ${row.owner_name}` : "No owner yet"}
              </span>
            ) : null}
            {line && !compact ? (
              <span
                className={styles.leadWhy}
                data-tone={
                  // Red only for Late (part 01; L1): a wait is quiet.
                  row.missed_at || red
                    ? "bad"
                    : step
                      ? undefined
                      : WHY_TONE[row.why_kind]
                }
              >
                {step?.late ? (
                  <>
                    <span className={styles.lateWord}>Late</span>
                    {` · ${line}`}
                  </>
                ) : (
                  line
                )}
              </span>
            ) : null}
          </span>
          {tap || compact ? null : (
            <span className={styles.leadEnd}>{tags}</span>
          )}
        </button>
        {peek ? (
          <LeadPeek
            row={row}
            part={peek.part}
            open={peek.open}
            onClose={() => setPeek({ ...peek, open: false })}
            onOpen={() => {
              setPeek({ ...peek, open: false });
              onOpen(row.lead_id);
            }}
            stageWord={stageWord ?? row.stage_label}
            stageTone={stageTone}
            stageMilestone={stageMilestone(row.stage_label)}
            nextWords={step?.late ? `Late · ${line}` : line}
            late={!!step?.late}
          />
        ) : null}
        {tap ? (
          // Beside the card's tap area, never inside it: the stage above the
          // buttons on a phone. A lead with no number shows them greyed, with why.
          <span className={styles.leadEnd} data-quick="">
            {/* The stage and owner beside the card open it too (friction
                report, 25 Oct 2026: rage taps on this text). Keyboards use the
                card's own button. A compact row has them in its own lines. */}
            {compact ? null : (
              <button
                type="button"
                className={styles.leadTags}
                tabIndex={-1}
                aria-label={`Open ${row.name}`}
                onClick={() => onOpen(row.lead_id)}
              >
                {tags}
              </button>
            )}
            <span className={styles.leadQuick}>
              {/* Call acts on the first touch, even while the list still
                  glides (27 Oct 2026); a mouse, keys and screen readers click. */}
              {/* None after a no or a stop to calls. */}
              {reachable && !mayCall ? null : (
                <button
                  type="button"
                  className={styles.quickAct}
                  data-channel="call"
                  data-sx-feature="leads_row_call"
                  data-sx-call=""
                  aria-label={
                    reachable
                      ? `Call ${row.name}`
                      : `No number to call ${row.name}`
                  }
                  disabled={!reachable}
                  {...(reachable
                    ? firstTap(() => press(row, "call"), reportCallPress)
                    : {})}
                >
                  <CallGlyph size={compact ? 22 : 16} />
                </button>
              )}
              {/* WhatsApp beside Call on a compact row, its mark in one
                  colour (Leads L1); none without a number. */}
              {compact && reachable ? (
                <button
                  type="button"
                  className={styles.quickAct}
                  data-channel="whatsapp"
                  data-sx-feature="leads_row_whatsapp"
                  aria-label={`WhatsApp ${row.name}`}
                  onClick={() => press(row, "whatsapp")}
                >
                  <WhatsAppLogo size={32} />
                </button>
              ) : null}
              {compact ? null : (
                <>
                  <button
                    type="button"
                    className={styles.quickAct}
                    data-channel="whatsapp"
                    data-sx-feature="leads_row_whatsapp"
                    aria-label={
                      reachable
                        ? `WhatsApp ${row.name}`
                        : `No number to WhatsApp ${row.name}`
                    }
                    disabled={!reachable}
                    onClick={() => press(row, "whatsapp")}
                  >
                    <WhatsAppLogo size={32} />
                  </button>
                  {row.has_email ? (
                    <button
                      type="button"
                      className={styles.quickAct}
                      data-channel="email"
                      data-sx-feature="leads_row_email"
                      aria-label={`Email ${row.name}`}
                      onClick={() => press(row, "email")}
                    >
                      <Mail size={16} aria-hidden="true" />
                    </button>
                  ) : null}
                </>
              )}
            </span>
          </span>
        ) : null}
      </div>
    </li>
  );
}

/** An empty list in one line: what goes here, and at most one way to start. */
export function InlineEmpty({
  icon: Icon,
  title,
  text,
  action,
}: {
  icon: LucideIcon;
  title: string;
  text: string;
  action?: ReactNode;
}) {
  return (
    <div className={styles.inlineEmpty} role="status">
      <span className={styles.inlineEmptyIcon} aria-hidden="true">
        <Icon size={18} />
      </span>
      <span className={styles.inlineEmptyWords}>
        <strong>{title}</strong>
        <small>{text}</small>
      </span>
      {action}
    </div>
  );
}

const HINT_KEY = "sx-leads-swipe-hint";

/** Once, above the list: what a swipe does (owner, 22 Oct: "need icons"). */
function SwipeHint() {
  const [shown, setShown] = useState(() => {
    try {
      return localStorage.getItem(HINT_KEY) !== "seen";
    } catch {
      return true;
    }
  });
  if (!shown) return null;
  return (
    <p className={styles.swipeHint}>
      <Hand size={15} aria-hidden="true" />
      <span>
        Swipe a lead right to <Phone size={13} aria-label="call" /> call, left
        to <ChannelMark channel="whatsapp" size={14} labelled /> WhatsApp. Hold
        it for more.
      </span>
      <button
        type="button"
        className={styles.swipeHintClose}
        aria-label="Got it"
        onClick={() => {
          try {
            localStorage.setItem(HINT_KEY, "seen");
          } catch {
            // Storage blocked: hidden for this visit only.
          }
          setShown(false);
        }}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </p>
  );
}

function Sections({
  desk,
  onOpen,
  actions,
}: {
  desk: Desk;
  onOpen: (leadId: string) => void;
  actions: RowActions;
}) {
  const sections = deskSections(desk.queue, desk.call_back ?? []);
  return (
    <div className={styles.sections}>
      {sections.map((section) => (
        <section
          key={section.key}
          className={styles.dueSection}
          data-section={section.key}
          aria-label={section.title}
        >
          <h3 className={styles.sectionTitle}>
            {section.title}
            <small>{section.rows.length}</small>
          </h3>
          <ul
            className={styles.leadList}
            data-has-leads={section.rows.length ? "" : undefined}
            aria-label={section.title}
          >
            {section.rows.map((row) => (
              <LeadLine
                key={row.lead_id}
                row={row}
                onOpen={onOpen}
                actions={actions}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function DeskView({
  desk,
  onOpen,
  onAdd,
  actions,
  afterHero,
}: {
  desk: Desk;
  onOpen: (leadId: string) => void;
  /** The empty list's one action: add a lead. */
  onAdd: () => void;
  actions: RowActions;
  /** One-time offers above the list (the app banner, alerts, call logging). */
  afterHero?: ReactNode;
}) {
  const { counts, numbers } = desk;
  const upcoming = desk.upcoming ?? [];
  const callBack = desk.call_back ?? [];
  const next = upcoming[0];
  const lists = useRef<HTMLDivElement>(null);
  const byId = (id: string) =>
    [...callBack, ...desk.queue, ...upcoming].find((row) => row.lead_id === id);
  useRowKeys(lists, {
    open: onOpen,
    call: (id) => {
      const row = byId(id);
      if (row?.phone_last4) actions.onCall?.(row);
    },
    log: (id) => {
      const row = byId(id);
      if (row) actions.onLog?.(row);
    },
  });
  return (
    <>
      <div className={styles.compactStack}>{afterHero}</div>
      <div className={styles.wideOnly}>
        <Tiles label="My leads">
          <Kpi
            label="New"
            tone="accent"
            value={counts.new}
            note="Not called yet"
            href="/leads?tab=all&stage=new"
          />
          <Kpi
            label="Follow-ups due"
            tone="warn"
            value={counts.follow_up_due}
            note="Due now"
            href="/leads?tab=all&stage=follow_up"
          />
          <Kpi
            label="Not connected"
            value={counts.not_connected}
            note="Try again"
            href="/leads?tab=all&stage=not_connected"
          />
          <Kpi
            label="Later today"
            value={counts.later_today}
            note={`${counts.open} open in all`}
            href="/leads?tab=all&stage=open"
          />
        </Tiles>
      </div>
      <div className={styles.deskGrid}>
        <div className={styles.deskMain} ref={lists}>
          {callBack.length ? (
            <Panel title="Call back" sub={`${callBack.length}`}>
              <ul
                className={styles.leadList}
                data-has-leads=""
                aria-label="Call back"
              >
                {callBack.map((row) => (
                  <LeadLine
                    key={row.lead_id}
                    row={row}
                    onOpen={onOpen}
                    actions={actions}
                  />
                ))}
              </ul>
            </Panel>
          ) : null}
          {desk.queue.length ? (
            <Panel
              title="Today"
              sub={`${desk.queue.length}`}
              tools={
                counts.overdue ? (
                  <Badge tone="bad">{`${counts.overdue} late`}</Badge>
                ) : undefined
              }
            >
              <SwipeHint />
              <Sections desk={desk} onOpen={onOpen} actions={actions} />
            </Panel>
          ) : (
            <InlineEmpty
              icon={Inbox}
              title={counts.open ? "All caught up" : "No leads yet"}
              text={
                next?.next_action_at
                  ? `Next call ${when(next.next_action_at)}: ${next.name}.`
                  : counts.open
                    ? "Your follow-ups are later. New leads land here first."
                    : "New leads land here the moment they come in."
              }
              action={
                <Button onClick={onAdd} className={styles.inlineEmptyAction}>
                  Add lead
                </Button>
              }
            />
          )}
          {upcoming.length ? (
            <Panel title="Coming up" sub={`${upcoming.length}`}>
              <ul
                className={styles.leadList}
                data-has-leads=""
                aria-label="Coming up"
              >
                {upcoming.map((row) => (
                  <LeadLine
                    key={row.lead_id}
                    row={row}
                    onOpen={onOpen}
                    actions={actions}
                  />
                ))}
              </ul>
            </Panel>
          ) : null}
        </div>
        <aside className={styles.deskSide} aria-label="My day">
          <Panel title="My day">
            <dl className={styles.dayNumbers}>
              <div>
                <dt>Calls</dt>
                <dd>{numbers.calls}</dd>
              </div>
              <div>
                <dt>Connected</dt>
                <dd>
                  {numbers.connected}
                  {numbers.calls ? (
                    <small>
                      {Math.round((numbers.connected / numbers.calls) * 100)}%
                    </small>
                  ) : null}
                </dd>
              </div>
              <div>
                <dt>Talk time</dt>
                <dd>{minutesLabel(numbers.talk_seconds)}</dd>
              </div>
              <div>
                <dt>Follow-ups done</dt>
                <dd>{numbers.follow_ups_done}</dd>
              </div>
            </dl>
          </Panel>
        </aside>
      </div>
    </>
  );
}
