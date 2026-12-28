"use client";

/**
 * Leads as a table on a computer (owner P0, 23 Oct 2026: "a Notion-like table"):
 * one lead per line with its stage, pipeline, owner, source, next step and last
 * call, sortable by any column. The list's own rows, paging, Select and row keys
 * (J/K, Enter) carry over. Phones keep the two-line rows: nothing scrolls sideways.
 * Cells change in place (table-edit.tsx); arrow keys move between them.
 * Lead OS (24 Oct 2026): how long each lead has sat in its stage, its last
 * contact, its Lost or Junk reason and when it came in; a column picker that
 * this browser remembers; a stage that asks for something opens the stage sheet.
 * Phones and narrow panes (owner, 25 Oct 2026: "sideways scrolling is hard"):
 * nothing scrolls sideways. Name and as many key columns as the pane holds
 * stay in the row; the rest open under it from the row's chevron.
 */

import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Columns3,
  Pencil,
} from "lucide-react";
import {
  Fragment,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import { arrivedAt, cameInAt, fullTime } from "./arrival";
import { cameWords, stageMilestone, waiting, waitWords } from "./desk-view";
import { StageGlyph } from "./journey/stage-glyph";
import { LeadSignals } from "./lead-signals";
import { noReplyYet, stageAside, stageInRow } from "./lists/lists";
import { displayName } from "../display-name";
import { Avatar } from "../ui/kit";
import {
  displayPhone,
  ago,
  readLead,
  when,
  type LeadRow,
  type ListSort,
  type PermitState,
} from "./leads-client";
import type { MoveOption } from "./pipeline/pipeline-client";
import { StageSheet } from "./pipeline/stage-sheet";
import { QuickAddBar, QuickAddRow, type PasteRows } from "./quick-add";
import {
  EDIT_COLUMNS,
  PickEditor,
  TextEditor,
  useLeadEdits,
  type EditColumn,
  type EditRights,
  type Move,
} from "./table-edit";
import { SourceMark, shortSource, sourceKind } from "./source-mark";
import { STATE_WORDS } from "./permission-client";
import { TagChips } from "./tag-chips";
import { sideStage } from "./work-views";
import styles from "./leads-table.module.css";

// Wide enough beside the sidebar for every column to read (1000 px left
// names at "Asha F…"); narrower screens keep the list.
const WIDE = "(min-width: 1100px)";
const onWidth = (change: () => void) => {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
};

/** A computer-wide screen: only there is the table offered. */
export function useWideScreen(): boolean {
  return useSyncExternalStore(
    onWidth,
    () =>
      typeof window.matchMedia === "function" &&
      window.matchMedia(WIDE).matches,
    () => false,
  );
}

type Column =
  | "name"
  | "phone"
  | "stage"
  | "pipeline"
  | "owner"
  | "source"
  | "next"
  | "last"
  | "age"
  | "contact"
  | "reason"
  | "may_call"
  | "may_write"
  | "created";

const LABELS: Record<Column, string> = {
  name: "Name",
  phone: "Phone",
  stage: "Stage",
  pipeline: "Pipeline",
  owner: "Owner",
  source: "Source",
  next: "Next step",
  last: "Last call",
  age: "In stage",
  contact: "Last contact",
  reason: "Reason",
  may_call: "Phone call",
  may_write: "WhatsApp",
  created: "Came in",
};

/** Heads whose sort the server answers over the whole list. */
const SERVER_SORT: Partial<Record<Column, ListSort>> = {
  name: "name",
  next: "next_action",
  contact: "last_contact",
  created: "created",
};

/** Columns a person can show or hide (Name and Stage always show). */
export const OPTIONAL: Column[] = [
  "phone",
  "source",
  "next",
  "last",
  "age",
  "contact",
  "reason",
  "may_call",
  "may_write",
  "created",
];
// In stage starts hidden: an owner's table had no room for the name (25 Oct 2026).
// The owner's pick M2-A (17 Nov 2026) adds Created to the first columns.
const SHOWN_AT_FIRST: ReadonlySet<Column> = new Set([
  "phone",
  "source",
  "next",
  "last",
  "created",
]);
const COLUMNS_KEY = "sx-leads-table-columns";

function readShown(): ReadonlySet<Column> {
  try {
    const raw = window.localStorage.getItem(COLUMNS_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : null;
    if (Array.isArray(list))
      return new Set(
        list.filter((item): item is Column =>
          OPTIONAL.includes(item as Column),
        ),
      );
  } catch {
    /* private window: the first columns */
  }
  return SHOWN_AT_FIRST;
}

function keepShown(shown: ReadonlySet<Column>) {
  try {
    window.localStorage.setItem(COLUMNS_KEY, JSON.stringify([...shown]));
  } catch {
    /* not kept: this browser stores nothing */
  }
}

/* Fitting the pane (owner, 25 Oct 2026). Below FIT_BELOW px the table keeps
   Name, then the key columns that fit at KEY_MIN each beside NAME_MIN for the
   name, a 44 px chevron and the tick column while selecting. Widths include
   the cells' padding. A narrow row's Stage cell carries the next action under
   it; with no room for a column, both go under the name. */
// A computer's pane above this keeps whole names and drops its lowest-value
// columns instead (wideColumns); 640 keeps a 1100 px screen's 700 px pane wide
// (17 Nov 2026).
const FIT_BELOW = 640;
const NAME_MIN = 132;
const KEY_MIN = 116;
// "tomorrow 12:00 AM" under a stage is 124 px at 12.5 px: 144 with the cell's padding.
const KEY_MAX = 144;
const TAP = 44;
/** Which columns earn a place in a narrow row first. */
const KEY_ORDER: Column[] = [
  "stage",
  "next",
  "owner",
  "last",
  "source",
  "contact",
  "age",
  "phone",
  "reason",
  "may_call",
  "may_write",
  "created",
  "pipeline",
];

/** The pane's width in CSS px, or 0 before it is known (a test, the server). */
const PHONE = "(max-width: 767.98px)";
const watchPhone = (change: () => void) => {
  const query = window.matchMedia?.(PHONE);
  query?.addEventListener?.("change", change);
  return () => query?.removeEventListener?.("change", change);
};

/** A phone's screen: its table scrolls sideways rather than fitting the pane. */
function usePhone(): boolean {
  return useSyncExternalStore(
    watchPhone,
    () => window.matchMedia?.(PHONE).matches ?? false,
    () => false,
  );
}

/** Where a phone's sideways table snaps its columns: the pinned tick and name's
 *  right edge, measured into --pinned-w, so a swipe stops on a whole column
 *  there, never half under the name (Redmi QA batch 8, 13 Nov 2026: "ast
 *  call", "ot called" beside it). */
function usePinnedEdge(pane: RefObject<HTMLElement | null>, on: boolean) {
  useLayoutEffect(() => {
    const wrap = pane.current;
    if (!wrap || !on) return;
    const measure = () => {
      const name = wrap.querySelector<HTMLElement>(
        'thead [data-column="name"]',
      );
      if (!name) return;
      const edge =
        name.getBoundingClientRect().right -
        wrap.getBoundingClientRect().left -
        wrap.clientLeft;
      wrap.style.setProperty(
        "--pinned-w",
        `${Math.max(0, Math.round(edge))}px`,
      );
      // Snapping starts once the edge is known, so the table opens at its
      // start, not snapped to a guess.
      if (!wrap.hasAttribute("data-snap")) {
        wrap.scrollTo({ left: 0 });
        wrap.setAttribute("data-snap", "");
      }
    };
    measure();
    const sized =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    sized?.observe(wrap);
    const name = wrap.querySelector('thead [data-column="name"]');
    if (name) sized?.observe(name);
    return () => {
      sized?.disconnect();
      wrap.style.removeProperty("--pinned-w");
      wrap.removeAttribute("data-snap");
    };
  }, [pane, on]);
}

/** The pane's width counted at the 16 px text the columns are measured for: at
 *  larger text the columns grow with their words (rem below), so fewer fit and
 *  none is cut ("•• 32…" at 130%). */
function usePaneWidth(pane: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  // Measured before the first paint, so a phone never sees the wide table.
  useLayoutEffect(() => {
    const node = pane.current;
    if (!node) return;
    const read = () => {
      const text = parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      );
      setWidth(Math.round(node.clientWidth / (text > 0 ? text / 16 : 1)));
    };
    read();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, [pane]);
  return width;
}

/** The narrow layout: the key columns in the row and each one's width. */
export function fitColumns<C extends string>(
  width: number,
  shown: readonly C[],
  order: readonly C[],
  ticks: boolean,
): { keys: C[]; keyWidth: number } | null {
  if (!width || width >= FIT_BELOW) return null;
  const room = width - NAME_MIN - TAP - (ticks ? TAP : 0);
  const ranked = order.filter((column) => shown.includes(column));
  const count = Math.max(
    0,
    Math.min(ranked.length, Math.floor(room / KEY_MIN)),
  );
  const keys = ranked.slice(0, count);
  return {
    keys: shown.filter((column) => keys.includes(column)),
    keyWidth: Math.max(
      KEY_MIN,
      Math.min(KEY_MAX, Math.floor(room / Math.max(1, keys.length))),
    ),
  };
}

/* A computer's table (owner's pick M2-A, 17 Nov 2026: "Ravi Samp", "New Lea"
   were cut at 1280): each column a fixed width with its padding, the name what
   is left and never under NAME_FULL (a 22-letter name beside its avatar), so
   every name and stage word reads whole. Where the pane is short the
   lowest-value columns go first; nothing scrolls sideways. */
// Widths are the text measured on dev plus the cells' 10 px padding each side:
// 164 px of name at 22 letters beside its 44 px avatar (the rename pencil
// stands on the line under the name and takes none of it).
const NAME_FULL = 228;
const WIDE_WIDTH: Record<Exclude<Column, "name">, number> = {
  // "•• 0332" whole (it read "•• 10…" at 72; v1.93).
  phone: 80,
  // "Meeting Scheduled" (130 px at 14 px, 150 at the table's 15) after its
  // dot, whole (v1.93: "Meeting Schedul…" at 1440).
  stage: 184,
  pipeline: 120,
  // An avatar and a first name whole: "Venkatesh" (73 px in the table's 15 px
  // words) beside its 20 px avatar and their gap.
  owner: 124,
  // "WhatsApp" beside its mark.
  source: 108,
  // "Yesterday" in bold (69 px).
  next: 100,
  // "Did not pick · 10 calls" on one line, a longer answer on two (v1.94
  // judge: 40 px went to the name, whose tags squeezed the place to "Ko…" at
  // 1440; it was 208 for "Out of coverage · 6 calls" on one line, v1.93).
  last: 168,
  age: 84,
  contact: 108,
  reason: 124,
  may_call: 104,
  may_write: 104,
  // "15 Dec 2025" over "12:45 pm", whole (it read "15 De…" at 68).
  created: 104,
};
/** A whole number ("+91 98765 43210") rather than its last four digits. */
const WIDE_PHONE_FULL = 128;
// Created goes before Last call (v1.93: an owner's 1440 table lost Last call,
// the column a caller reads, to keep Created).
const DROP_FIRST: Column[] = [
  "created",
  "last",
  "contact",
  "age",
  "reason",
  "may_write",
  "may_call",
  "pipeline",
  "source",
  "phone",
  "owner",
  "next",
];

/** A wide column's width in px, its padding included. */
export function wideWidth(column: Column, fullPhone: boolean): number | null {
  if (column === "name") return null;
  return column === "phone" && fullPhone ? WIDE_PHONE_FULL : WIDE_WIDTH[column];
}

/** The name's own room; past it a big screen's spare width goes to every
 *  column in its share (at 1920 the name stood 630 px wide beside 80 px of
 *  phone, so a row was hard to follow across). */
const NAME_ROOM = 320;

/** How much wider than its measured width each column stands: 1 while the name
 *  has no more than its own room, or the width is unknown. */
export function wideStretch(
  width: number,
  columns: readonly Column[],
  ticks: boolean,
  fullPhone = false,
): number {
  const others = columns.reduce(
    (sum, column) => sum + (wideWidth(column, fullPhone) ?? 0),
    0,
  );
  return Math.max(1, (width - (ticks ? TAP : 0)) / (NAME_ROOM + others));
}

/** The columns a computer's pane holds beside a whole name, lowest-value
 *  dropped first; all of them while the width is unknown. */
export function wideColumns<C extends Column>(
  width: number,
  columns: readonly C[],
  ticks: boolean,
  fullPhone = false,
): C[] {
  if (!width) return [...columns];
  const kept = new Set<C>(columns);
  const used = () =>
    (ticks ? TAP : 0) +
    NAME_FULL +
    [...kept].reduce(
      (sum, column) => sum + (wideWidth(column, fullPhone) ?? 0),
      0,
    );
  for (const column of DROP_FIRST) {
    if (used() <= width) break;
    kept.delete(column as C);
  }
  return columns.filter((column) => kept.has(column));
}

/** A next step's day, short ("Today", "1 Nov"); its time is in the tooltip. */
export function stepDay(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const shift = (days: number) => {
    const day = new Date(now);
    day.setDate(now.getDate() + days);
    return day.toDateString();
  };
  const day = at.toDateString();
  if (day === shift(0)) return "Today";
  if (day === shift(1)) return "Tomorrow";
  if (day === shift(-1)) return "Yesterday";
  return at.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

/** A moment's time alone ("4:30 pm"). */
const clockOf = (iso: string) =>
  new Date(iso)
    .toLocaleTimeString("en-IN", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    })
    .toLowerCase();

/** A source in a word beside its mark ("Meta", "Google", "Website"). */
const SOURCE_WORD: Partial<Record<ReturnType<typeof sourceKind>, string>> = {
  meta: "Meta",
  google: "Google",
  website: "Website",
};
/** Longer source names, whole in the column's width. */
const SOURCE_SHORT: Record<string, string> = {
  "Added by hand": "By hand",
  "File upload": "File",
};

/** How long a lead has sat in its stage, in words ("3 days"). */
export function inStage(
  row: Pick<LeadRow, "stage_at">,
  now = new Date(),
): string | null {
  return row.stage_at ? ago(row.stage_at, now).replace(" ago", "") : null;
}

/** A wide cell in two lines, as the name has: the word, then what belongs to it. */
function TwoLines({
  first,
  second,
  join = " ",
  late = false,
  title,
}: {
  first: string;
  second: string;
  /** What a reader hears between the two. */
  join?: string;
  late?: boolean;
  title?: string;
}) {
  return (
    <span className={styles.lines} title={title}>
      <span data-late={late ? "" : undefined}>{first}</span>
      <span className={styles.srOnly}>{join}</span>
      <small>{second}</small>
    </span>
  );
}

/** "15 Dec, 12:45 pm": the day over its time on a wide table. */
function CameIn({
  at,
  wide,
  title,
}: {
  at: string;
  wide: boolean;
  title: string;
}) {
  const [day, clock] = at.split(", ");
  return wide && clock ? (
    <TwoLines first={day} second={clock} join=", " title={title} />
  ) : (
    <span title={title}>{at}</span>
  );
}

/** Stages in the order a lead moves through them, for sorting. */
const STAGE_ORDER = [
  "new",
  "not_connected",
  "follow_up",
  "interested",
  "won",
  "lost",
];

const callCount = (row: LeadRow) =>
  `${row.calls} ${row.calls === 1 ? "call" : "calls"}`;

const lastCall = (row: LeadRow) =>
  row.last_result_label
    ? row.calls
      ? `${row.last_result_label} · ${callCount(row)}`
      : row.last_result_label
    : row.calls
      ? callCount(row)
      : "Not called";

/** An answer longer than this keeps the running text, which takes two lines. */
const ONE_LINE = 22;

/** A yes first, a stop last. */
const PERMIT_ORDER: PermitState[] = ["yes", "asked", "not_asked", "no", "stop"];
/** Only where people are asked before calling. */
const PERMIT_COLUMNS: readonly Column[] = ["may_call", "may_write"];

/** A column's sort key: text sorts by words, times and stages by their order. */
function sortKey(row: LeadRow, by: Column): string | number {
  switch (by) {
    case "name":
      return displayName(row.name).toLowerCase();
    case "phone":
      return row.phone ?? row.phone_last4 ?? "";
    case "stage":
      return STAGE_ORDER.indexOf(row.stage);
    case "pipeline":
      return row.pipeline ?? "";
    case "owner":
      return row.owner_name ? displayName(row.owner_name).toLowerCase() : "~";
    case "source":
      return (row.source_label ?? "").toLowerCase();
    case "next":
      // No next step sorts last either way round.
      return row.next_action_at
        ? new Date(row.next_action_at).getTime()
        : Number.MAX_SAFE_INTEGER;
    case "last":
      return row.calls;
    case "age":
      // Longest in its stage first when sorted down; unknown last.
      return row.stage_at
        ? -new Date(row.stage_at).getTime()
        : Number.MIN_SAFE_INTEGER;
    case "contact":
      return row.last_contact_at ? new Date(row.last_contact_at).getTime() : 0;
    case "reason":
      return (row.outcome_reason_label ?? "~").toLowerCase();
    case "may_call":
      return PERMIT_ORDER.indexOf(row.permit?.call ?? "not_asked");
    case "may_write":
      return PERMIT_ORDER.indexOf(row.permit?.whatsapp ?? "not_asked");
    case "created":
      // When it was generated (the source's time), not when it was filed here.
      return new Date(arrivedAt(row)).getTime();
  }
}

export function LeadsTable({
  rows,
  onOpen,
  showOwner,
  pipelineNames = null,
  selecting = false,
  ticks = false,
  chosen,
  onToggle,
  onToggleMany,
  onToggleAll,
  stageTone,
  keysRef,
  columnsSlot = null,
  quickAdd = null,
  edit = null,
  serverSort = null,
  sides = false,
  listKey = null,
}: {
  rows: LeadRow[];
  /** All Leads lists both sides: a Cold row's stage says so. */
  sides?: boolean;
  /** The list on screen when it is not Sales: its rows need not name it. */
  listKey?: string | null;
  onOpen: (leadId: string) => void;
  /** Whose leads: everyone's or no owner's lists show the Owner column. */
  showOwner: boolean;
  /** Several pipelines: each one's name, and the Pipeline column. */
  pipelineNames?: ReadonlyMap<string, string> | null;
  /** Select (owners and admins): a tick column, and a line's tap ticks it. */
  selecting?: boolean;
  /** An owner's tick column before a lead is picked (owner, 31 Oct 2026). */
  ticks?: boolean;
  chosen?: ReadonlyMap<string, string>;
  onToggle?: (row: LeadRow) => void;
  /** Shift-click: every lead from the last ticked to this one, on or off. */
  onToggleMany?: (rows: LeadRow[], on: boolean) => void;
  /** The head's tick: every lead on screen, or none (M2-A, 17 Nov 2026). */
  onToggleAll?: (on: boolean) => void;
  /** A lead's stage colour, the dot before its stage word. */
  stageTone?: (row: LeadRow) => string | undefined;
  /** The list's row keys (J/K, Enter) read the table's rows here. */
  keysRef?: RefObject<HTMLDivElement | null>;
  /** The list's toolbar: Columns shows there instead of a row of its own. */
  columnsSlot?: HTMLElement | null;
  /** Quick add as the last line: the pipeline it adds to, and after adding. */
  quickAdd?: {
    /** The list's own word for one of its people ("creator"). */
    word?: string;
    pipeline: string | null;
    onAdded: () => void;
    onPasteRows?: PasteRows;
  } | null;
  /** Who may change what in place; none while selecting. */
  edit?: EditRights | null;
  /** Heads that sort the whole list on the server (name, next action, last
   *  contact, added); the other heads sort the rows loaded. */
  serverSort?: {
    by: ListSort | null;
    down: boolean;
    onSort: (sort: ListSort, order: "asc" | "desc") => void;
  } | null;
}) {
  const [sort, setSort] = useState<{ by: Column; down: boolean } | null>(null);
  const grid = useRef<HTMLTableElement>(null);
  const pane = useRef<HTMLDivElement | null>(null);
  const paneWidth = usePaneWidth(pane);
  // A phone scrolls the whole table sideways, every column in its row and no
  // chevron to open under it (owner, 10 Nov 2026, his OnePlus: "In Table
  // format the table should scroll sideways", no drop-down); a computer still
  // fits a narrow pane.
  const phone = usePhone();
  usePinnedEdge(pane, phone);
  // Narrow rows opened to show the columns that don't fit.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  // A stage that asks for something (a reason, a follow-up, the meeting).
  const [asking, setAsking] = useState<{
    lead: LeadRow;
    moves: MoveOption[];
    step: string;
  } | null>(null);
  const rights: EditRights | null = edit
    ? {
        ...edit,
        onNeeds: (row: LeadRow, step: string) =>
          void readLead(row.lead_id).then(
            (detail) =>
              setAsking({ lead: detail.lead, moves: detail.moves ?? [], step }),
            () => undefined,
          ),
      }
    : null;
  const edits = useLeadEdits(rows, selecting ? null : rights, pipelineNames);
  const [picking, setPicking] = useState(false);
  const [chosenColumns, setChosenColumns] =
    useState<ReadonlySet<Column> | null>(null);
  const visible =
    chosenColumns ??
    (typeof window === "undefined" ? SHOWN_AT_FIRST : readShown());
  const toggleColumn = (column: Column) => {
    const next = new Set(visible);
    if (next.has(column)) next.delete(column);
    else next.add(column);
    keepShown(next);
    setChosenColumns(next);
  };
  const asks = rows.some((row) => !!row.permit);
  const columns: Column[] = [
    "name",
    ...(visible.has("phone") ? (["phone"] as const) : []),
    "stage",
    ...(pipelineNames ? (["pipeline"] as const) : []),
    ...(showOwner ? (["owner"] as const) : []),
    ...(
      [
        "source",
        "next",
        "last",
        "may_call",
        "may_write",
        "age",
        "contact",
        "reason",
        "created",
      ] as const
    ).filter(
      (column) =>
        visible.has(column) && (asks || !PERMIT_COLUMNS.includes(column)),
    ),
  ];
  const fit = phone
    ? null
    : fitColumns(
        paneWidth,
        columns.filter((column) => column !== "name"),
        KEY_ORDER,
        selecting || ticks,
      );
  // A computer's wide table: fixed widths, the name whole (pick M2-A).
  const wide = !phone && !fit;
  const fullPhone = rows.some((row) => !!row.phone);
  // In a narrow pane: Name and the key columns in the row, the rest under it.
  const rowColumns: Column[] = fit
    ? ["name", ...fit.keys]
    : wide
      ? wideColumns(paneWidth, columns, selecting || ticks, fullPhone)
      : columns;
  const stretch = wide
    ? wideStretch(paneWidth, rowColumns, selecting || ticks, fullPhone)
    : 1;
  // The next action rides under the stage (or under the name, with no room
  // for a column) rather than waiting in the opened row.
  const nextWithStage =
    !!fit &&
    rowColumns.includes("stage") &&
    !rowColumns.includes("next") &&
    columns.includes("next");
  const statusUnderName = !!fit && fit.keys.length === 0;
  const underColumns: Column[] = fit
    ? columns.filter(
        (column) =>
          !rowColumns.includes(column) &&
          !(column === "next" && (nextWithStage || statusUnderName)) &&
          !(column === "stage" && statusUnderName),
      )
    : [];
  const toggleOpen = (leadId: string) =>
    setOpened((current) => {
      const next = new Set(current);
      if (next.has(leadId)) next.delete(leadId);
      else next.add(leadId);
      return next;
    });
  const shown = useMemo(() => {
    if (!sort) return edits.shown;
    const sign = sort.down ? -1 : 1;
    return [...edits.shown].sort((a, b) => {
      const x = sortKey(a, sort.by);
      const y = sortKey(b, sort.by);
      if (x === y) return 0;
      return (x < y ? -1 : 1) * sign;
    });
  }, [edits.shown, sort]);
  const now = new Date();
  // Shift-click ticks a range from the last lead ticked (study 02 §5 M2).
  const anchor = useRef<string | null>(null);
  const tickRow = (row: LeadRow, range: boolean) => {
    const on = !chosen?.has(row.lead_id);
    const from = anchor.current
      ? shown.findIndex((item) => item.lead_id === anchor.current)
      : -1;
    const to = shown.findIndex((item) => item.lead_id === row.lead_id);
    anchor.current = row.lead_id;
    if (range && onToggleMany && from >= 0 && to >= 0 && from !== to) {
      const [a, b] = from < to ? [from, to] : [to, from];
      onToggleMany(shown.slice(a, b + 1), on);
      return;
    }
    onToggle?.(row);
  };
  const tickedHere = chosen
    ? shown.filter((row) => chosen.has(row.lead_id)).length
    : 0;
  const allTicked = shown.length > 0 && tickedHere === shown.length;
  const editColumns = columns.filter((column): column is EditColumn =>
    EDIT_COLUMNS.has(column),
  );
  const cellKey = (leadId: string, column: Column) => `${leadId}:${column}`;
  const focusCell = (leadId: string, column: Column) =>
    window.setTimeout(() =>
      grid.current
        ?.querySelector<HTMLElement>(`[data-cell="${cellKey(leadId, column)}"]`)
        ?.focus(),
    );

  /** The next cell to edit: down the column, or along the row and on. */
  const after = (leadId: string, column: EditColumn, move: Move) => {
    const at = shown.findIndex((row) => row.lead_id === leadId);
    if (move === "down") {
      const row = shown.slice(at + 1).find((next) => edits.can(next, column));
      return row ? { row, column } : null;
    }
    const step = move === "next" ? 1 : -1;
    let index = editColumns.indexOf(column) + step;
    for (let line = at; line >= 0 && line < shown.length; line += step) {
      for (; index >= 0 && index < editColumns.length; index += step)
        if (edits.can(shown[line], editColumns[index]))
          return { row: shown[line], column: editColumns[index] };
      index = step > 0 ? 0 : editColumns.length - 1;
    }
    return null;
  };

  const done =
    (row: LeadRow, column: EditColumn) =>
    (value: string | null, move: Move, refocus: boolean) => {
      if (value !== null) edits.commit(row, column, value);
      const next = move ? after(row.lead_id, column, move) : null;
      if (next) edits.start(next.row, next.column);
      else {
        edits.stop();
        if (refocus) focusCell(row.lead_id, column);
      }
    };

  const editor = (row: LeadRow, column: EditColumn) => {
    const label = `${LABELS[column]} of ${displayName(row.name)}`;
    if (column === "name" || column === "phone")
      return (
        <TextEditor
          initial={column === "name" ? row.name : ""}
          phoneOf={column === "phone" ? row.lead_id : undefined}
          label={label}
          onDone={done(row, column)}
        />
      );
    return (
      <PickEditor
        value={edits.current(row, column)}
        options={edits.choices(row, column)}
        open={edits.editing?.open ?? false}
        label={label}
        onDone={done(row, column)}
      />
    );
  };

  /** Arrow keys between cells (not while typing in one). */
  const onGridKey = (event: KeyboardEvent<HTMLTableElement>) => {
    if (!event.key.startsWith("Arrow")) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    const target = event.target as HTMLElement;
    if (target.closest("input, select, textarea")) return;
    const here = target.closest<HTMLElement>("[data-cell]")?.dataset.cell;
    if (!here) return;
    const [leadId, from] = here.split(":");
    let line = shown.findIndex((row) => row.lead_id === leadId);
    let index = rowColumns.indexOf(from as Column);
    const down =
      event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    const across =
      event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    event.preventDefault();
    for (;;) {
      line += down;
      index += across;
      if (line < 0 || line >= shown.length) return;
      if (index < 0 || index >= rowColumns.length) return;
      const next = grid.current?.querySelector<HTMLElement>(
        `[data-cell="${cellKey(shown[line].lead_id, rowColumns[index])}"]`,
      );
      if (next) {
        next.focus();
        next.scrollIntoView?.({ block: "nearest" });
        return;
      }
    }
  };

  const stageOf = (row: LeadRow) =>
    sides ? sideStage(row, row.stage_label) : row.stage_label;
  const stageSaid = (row: LeadRow) => stageInRow(row, stageOf(row), listKey);
  const cell = (row: LeadRow, column: Column) => {
    switch (column) {
      case "name":
        return (
          <span className={styles.nameCell}>
            {phone || fit ? null : (
              <span className={styles.face} aria-hidden="true">
                <Avatar name={row.name} size={32} />
              </span>
            )}
            <button
              type="button"
              className={styles.name}
              data-row-key={row.lead_id}
              data-cell={cellKey(row.lead_id, "name")}
              onClick={(event) => {
                event.stopPropagation();
                if (selecting) onToggle?.(row);
                else onOpen(row.lead_id);
              }}
            >
              <strong title={displayName(row.name)}>
                {displayName(row.name)}
              </strong>
              {/* A computer keeps every row at two lines: how often they were
                  tried and where they are share the second. */}
              <span className={styles.nameUnder}>
                <LeadSignals
                  lead={row}
                  // Last call says it already ("Did not pick · 2 calls").
                  tries={!wide || !rowColumns.includes("last")}
                />
                {statusUnderName ? (
                  <small>
                    {sides ? sideStage(row, row.stage_label) : row.stage_label}
                    {columns.includes("next") && row.next_action_at ? (
                      <span data-late={row.overdue ? "" : undefined}>
                        {` · ${when(row.next_action_at, now)}`}
                      </span>
                    ) : null}
                  </small>
                ) : row.company || row.city || row.tags?.length ? (
                  <small data-tagged={row.tags?.length ? "" : undefined}>
                    {row.tags?.length ? (
                      <>
                        {/* Tags (0165, v1.94): the place gives way, and one
                          chip and "+N" stay whole on this line. */}
                        {row.company || row.city ? (
                          <span className={styles.nameWhere}>
                            {row.company ?? row.city}
                          </span>
                        ) : null}
                        <TagChips
                          tags={row.tags}
                          max={1}
                          inline={!!(row.company || row.city)}
                          className={styles.nameTags}
                        />
                      </>
                    ) : (
                      (row.company ?? row.city)
                    )}
                  </small>
                ) : null}
              </span>
            </button>
            {/* A narrow row keeps its width for the name: rename on the lead page. */}
            {!fit && edits.can(row, "name") ? (
              <button
                type="button"
                className={styles.rename}
                aria-label={`Rename ${displayName(row.name)}`}
                onClick={(event) => {
                  event.stopPropagation();
                  edits.start(row, "name");
                }}
              >
                <Pencil size={13} aria-hidden="true" />
              </button>
            ) : null}
          </span>
        );
      case "phone":
        // The whole number when the organisation shows full numbers (owner,
        // 25 Oct 2026); else its last four digits.
        return row.phone ? (
          <span className={styles.phone} title={displayPhone(row.phone)}>
            {displayPhone(row.phone)}
          </span>
        ) : row.phone_last4 ? (
          <span className={styles.phone}>{`•• ${row.phone_last4}`}</span>
        ) : (
          <span className={styles.quiet} title="No number">
            None
          </span>
        );
      case "stage":
        return nextWithStage ? (
          <span className={styles.stageStack}>
            <span className={styles.stage}>{stageSaid(row)}</span>
            {row.next_action_at ? (
              <small data-late={row.overdue ? "" : undefined}>
                {when(row.next_action_at, now)}
              </small>
            ) : (
              <small className={styles.quiet}>No next step</small>
            )}
          </span>
        ) : (
          <span className={styles.stage} title={stageSaid(row)}>
            {/* The stage's own mark, as on its card on a phone. */}
            {stageTone ? (
              <StageGlyph
                kind={noReplyYet(row) ? "follow_up" : row.stage}
                milestone={
                  noReplyYet(row) ? undefined : stageMilestone(row.stage_label)
                }
                color={stageTone(row)}
                size={18}
                className={styles.stageMark}
              />
            ) : null}
            {stageAside(row, listKey) ? (
              <span className={styles.stageTwo}>
                <span className={styles.stageWord}>{stageOf(row)}</span>
                <small>{stageAside(row, listKey)}</small>
              </span>
            ) : (
              <span className={styles.stageWord}>{stageOf(row)}</span>
            )}
          </span>
        );
      case "pipeline":
        return pipelineNames?.get(row.pipeline ?? "main") ?? row.pipeline;
      case "owner":
        return row.owner_name ? (
          <span className={styles.owner} title={displayName(row.owner_name)}>
            <Avatar
              key={row.owner_photo_url ?? row.owner_name}
              name={row.owner_name}
              photoUrl={row.owner_photo_url ?? undefined}
              size={20}
            />
            <span className={styles.ownerWord}>
              {displayName(row.owner_name).split(" ")[0]}
            </span>
          </span>
        ) : (
          <span className={styles.quiet}>No owner</span>
        );
      case "source":
        // Its mark and short name; the full source in the tooltip.
        return (
          <span className={styles.source} title={row.source_label || undefined}>
            <SourceMark kind={sourceKind(row)} />
            {(wide &&
              (SOURCE_WORD[sourceKind(row)] ??
                SOURCE_SHORT[shortSource(row)])) ||
              shortSource(row)}
          </span>
        );
      case "next":
        // A wide table: the day ("1 Nov") over its time; "Today" alone never
        // said which of two to call first.
        if (!row.next_action_at) {
          // A new lead nobody has called says how long it has waited.
          const minutes = waiting(row, now);
          if (minutes === null)
            return <span className={styles.quiet}>None</span>;
          return wide ? (
            <TwoLines first="Waiting" second={waitWords(minutes)} />
          ) : (
            `Waiting ${waitWords(minutes)}`
          );
        }
        return wide ? (
          <TwoLines
            first={stepDay(row.next_action_at, now)}
            second={clockOf(row.next_action_at)}
            late={row.overdue}
            title={when(row.next_action_at, now)}
          />
        ) : (
          <span data-late={row.overdue ? "" : undefined}>
            {when(row.next_action_at, now)}
          </span>
        );
      case "last":
        // The answer over how many calls it took, on a wide table.
        if (
          wide &&
          row.calls &&
          row.last_result_label &&
          row.last_result_label.length <= ONE_LINE
        )
          return (
            <TwoLines
              first={row.last_result_label}
              second={callCount(row)}
              join=" · "
            />
          );
        return row.calls || row.last_result_label ? (
          <span title={lastCall(row)}>{lastCall(row)}</span>
        ) : wide && !rowColumns.includes("created") ? (
          // Without room for "Came in", an uncalled lead still says when.
          <TwoLines
            first="Not called"
            second={`Came ${cameWords(arrivedAt(row), now)}`}
          />
        ) : (
          <span className={styles.quiet}>Not called</span>
        );
      case "age":
        return inStage(row, now) ?? <span className={styles.quiet}>–</span>;
      case "contact":
        return row.last_contact_at ? (
          ago(row.last_contact_at, now)
        ) : (
          <span className={styles.quiet}>Never</span>
        );
      case "reason":
        return (
          row.outcome_reason_label ?? <span className={styles.quiet}>–</span>
        );
      case "may_call":
      case "may_write": {
        const said =
          column === "may_call" ? row.permit?.call : row.permit?.whatsapp;
        return said && said !== "not_asked" ? (
          STATE_WORDS[said]
        ) : (
          <span className={styles.quiet}>Not asked</span>
        );
      }
      case "created":
        // When it was originally generated ("14 Nov, 2:31 pm"); when Sales
        // X-Ray filed it is on hover (Bipin, 9 Dec 2026).
        return (
          <CameIn
            at={cameInAt(row, now)}
            wide={wide}
            title={`Came in ${fullTime(arrivedAt(row))}. Added to Sales XRay ${fullTime(row.created_at)}.`}
          />
        );
    }
  };

  const editing = (row: LeadRow, column: Column) =>
    EDIT_COLUMNS.has(column) &&
    edits.can(row, column as EditColumn) &&
    edits.editing?.leadId === row.lead_id &&
    edits.editing.column === column;

  /** A cell's inside: its editor, a quiet button that starts one, or text. */
  const body = (row: LeadRow, column: Column): ReactNode => {
    if (editing(row, column)) return editor(row, column as EditColumn);
    const editable =
      EDIT_COLUMNS.has(column) && edits.can(row, column as EditColumn);
    return editable && column !== "name" ? (
      <button
        type="button"
        className={styles.cell}
        data-cell={cellKey(row.lead_id, column)}
        onClick={(event) => {
          event.stopPropagation();
          edits.start(row, column as EditColumn, true);
        }}
      >
        {cell(row, column)}
        <span className={styles.srOnly}>
          {`, change ${LABELS[column].toLowerCase()}`}
        </span>
      </button>
    ) : (
      cell(row, column)
    );
  };

  const across =
    rowColumns.length + (selecting || ticks ? 1 : 0) + (fit ? 1 : 0);

  // Columns: in the list's toolbar on a computer, or in its own bar.
  const columnsControl = (
    <>
      <button
        type="button"
        className={styles.columnsButton}
        aria-expanded={picking}
        onClick={() => setPicking((open) => !open)}
      >
        <Columns3 size={16} aria-hidden="true" />
        Columns
      </button>
      {picking ? (
        <fieldset className={styles.columnsMenu}>
          <legend className={styles.srOnly}>Columns to show</legend>
          {fit ? (
            <p className={styles.columnsHint}>
              {`${rowColumns.map((column) => LABELS[column]).join(", ")} fit in each row. The rest open from the row's arrow.`}
            </p>
          ) : null}
          {OPTIONAL.filter(
            (column) => asks || !PERMIT_COLUMNS.includes(column),
          ).map((column) => (
            <label key={column}>
              <input
                type="checkbox"
                checked={visible.has(column)}
                onChange={() => toggleColumn(column)}
              />
              {LABELS[column]}
            </label>
          ))}
        </fieldset>
      ) : null}
    </>
  );

  return (
    <div
      className={styles.wrap}
      data-fit={fit ? "" : undefined}
      data-scroll={phone ? "" : undefined}
      data-wide-table={phone ? undefined : ""}
      ref={(node) => {
        pane.current = node;
        if (keysRef) keysRef.current = node;
      }}
    >
      {columnsSlot && !fit ? (
        createPortal(columnsControl, columnsSlot)
      ) : (
        <div className={styles.columnsBar}>
          {fit && underColumns.length ? (
            <small className={styles.columnsNote}>
              {underColumns.length === 1
                ? "1 more column under each row"
                : `${underColumns.length} more columns under each row`}
            </small>
          ) : null}
          {columnsControl}
        </div>
      )}
      {fit && quickAdd ? (
        <div className={styles.quickAbove}>
          <QuickAddBar
            word={quickAdd.word}
            pipeline={quickAdd.pipeline}
            onAdded={quickAdd.onAdded}
            onPasteRows={quickAdd.onPasteRows}
          />
        </div>
      ) : null}
      <table
        ref={grid}
        className={styles.table}
        aria-label="Leads"
        onKeyDown={onGridKey}
        style={
          fit
            ? ({ "--key-width": `${fit.keyWidth / 16}rem` } as CSSProperties)
            : undefined
        }
      >
        <thead>
          <tr>
            {selecting || ticks ? (
              <th scope="col" className={styles.pick}>
                {onToggleAll && shown.length ? (
                  <input
                    type="checkbox"
                    checked={allTicked}
                    ref={(box) => {
                      if (box) box.indeterminate = tickedHere > 0 && !allTicked;
                    }}
                    onChange={() => onToggleAll(!allTicked)}
                    aria-label={
                      allTicked
                        ? "Clear the leads on screen"
                        : "Select every lead on screen"
                    }
                  />
                ) : (
                  <span className={styles.srOnly}>Select</span>
                )}
              </th>
            ) : null}
            {rowColumns.map((column) => {
              const server = serverSort ? SERVER_SORT[column] : undefined;
              const sorted = server
                ? serverSort?.by === server
                : sort?.by === column;
              const down = server ? !!serverSort?.down : !!sort?.down;
              return (
                <th
                  key={column}
                  scope="col"
                  data-column={column}
                  style={
                    wide && wideWidth(column, fullPhone)
                      ? {
                          width: `${Math.floor((wideWidth(column, fullPhone) ?? 0) * stretch) / 16}rem`,
                        }
                      : undefined
                  }
                  aria-sort={
                    sorted ? (down ? "descending" : "ascending") : "none"
                  }
                >
                  <button
                    type="button"
                    className={styles.sort}
                    onClick={() => {
                      if (server && serverSort) {
                        // The whole list, by the server: a second tap turns it round.
                        setSort(null);
                        serverSort.onSort(
                          server,
                          sorted ? (down ? "asc" : "desc") : "asc",
                        );
                        return;
                      }
                      setSort((current) =>
                        current?.by === column
                          ? current.down
                            ? null
                            : { by: column, down: true }
                          : { by: column, down: false },
                      );
                    }}
                  >
                    {column === "stage" && nextWithStage
                      ? "Stage · next"
                      : LABELS[column]}
                    {sorted ? (
                      down ? (
                        <ArrowDown size={13} aria-hidden="true" />
                      ) : (
                        <ArrowUp size={13} aria-hidden="true" />
                      )
                    ) : null}
                  </button>
                </th>
              );
            })}
            {fit ? (
              <th scope="col" className={styles.more}>
                <span className={styles.srOnly}>More</span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => {
            const open = fit !== null && opened.has(row.lead_id);
            const name = displayName(row.name);
            return (
              <Fragment key={row.lead_id}>
                <tr
                  data-selected={chosen?.has(row.lead_id) ? "" : undefined}
                  data-open={open ? "" : undefined}
                  onClick={(event) => {
                    // Ctrl/Cmd-click ticks instead of opening; Shift-click a range.
                    if (
                      ticks &&
                      (event.ctrlKey || event.metaKey || event.shiftKey)
                    ) {
                      event.preventDefault();
                      tickRow(row, event.shiftKey);
                      return;
                    }
                    if (selecting) tickRow(row, false);
                    else onOpen(row.lead_id);
                  }}
                >
                  {selecting || ticks ? (
                    <td className={styles.pick}>
                      <input
                        type="checkbox"
                        checked={chosen?.has(row.lead_id) ?? false}
                        onChange={() => undefined}
                        onClick={(event) => {
                          event.stopPropagation();
                          tickRow(row, event.shiftKey);
                        }}
                        aria-label={`Select ${name}`}
                      />
                    </td>
                  ) : null}
                  {rowColumns.map((column) =>
                    editing(row, column) ? (
                      <td
                        key={column}
                        data-column={column}
                        data-editing=""
                        onClick={(event) => event.stopPropagation()}
                      >
                        {body(row, column)}
                      </td>
                    ) : (
                      <td key={column} data-column={column}>
                        {column === "name" ? (
                          body(row, column)
                        ) : (
                          <span className={styles.text}>
                            {body(row, column)}
                          </span>
                        )}
                      </td>
                    ),
                  )}
                  {fit ? (
                    <td className={styles.more}>
                      {underColumns.length ? (
                        <button
                          type="button"
                          className={styles.moreButton}
                          aria-expanded={open}
                          aria-controls={`more-${row.lead_id}`}
                          aria-label={`${open ? "Hide" : "Show"} more about ${name}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleOpen(row.lead_id);
                          }}
                        >
                          <ChevronDown size={18} aria-hidden="true" />
                        </button>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
                {open ? (
                  <tr id={`more-${row.lead_id}`} className={styles.moreRow}>
                    <td colSpan={across}>
                      <dl className={styles.moreList}>
                        {underColumns.map((column) => (
                          <div
                            key={column}
                            data-column={column}
                            data-editing={editing(row, column) ? "" : undefined}
                          >
                            <dt>{LABELS[column]}</dt>
                            <dd>{body(row, column)}</dd>
                          </div>
                        ))}
                      </dl>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
        {quickAdd && !fit ? (
          <tfoot>
            <QuickAddRow
              word={quickAdd.word}
              pipeline={quickAdd.pipeline}
              onAdded={quickAdd.onAdded}
              onPasteRows={quickAdd.onPasteRows}
              before={selecting || ticks ? 1 : 0}
              after={Math.max(1, rowColumns.length - 3)}
            />
          </tfoot>
        ) : null}
      </table>
      {asking ? (
        <StageSheet
          open
          lead={asking.lead}
          moves={asking.moves}
          initial={asking.step}
          via="table"
          onClose={() => setAsking(null)}
          onMoved={() => {
            setAsking(null);
            edit?.onSaved();
          }}
        />
      ) : null}
    </div>
  );
}
