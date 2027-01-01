"use client";

/**
 * Leads in one stage (owner, 22 Oct 2026: stage tabs instead of the
 * Everyone / Mine / No owner bar). The page owns the stage, whose leads and
 * the search; this draws the list for them, says how many, offers Select to
 * owners and admins, and hands the stage counts up for the tabs.
 */

import Link from "next/link";
import {
  CloudOff,
  List,
  ListChecks,
  X,
  SearchX,
  Table2,
  UserPlus,
  Users,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal, flushSync } from "react-dom";

import { inStageList, inWorkView, useLeadMoves, withMoves } from "./lead-moves";
import { OPENING_STAGE } from "./opening";
import { markFirstPaint } from "../shell/after-first-paint";
import { cachedLeadPage, listOpened, readFirstLeads } from "./list-cache";
import { firstPageFor, type ServerLeads } from "./leads-seed";
import { notify } from "../notice-center";
import { useRowKeys } from "../ui/row-keys";
import {
  pagesOnScreen,
  refreshedRows,
  rowsOnScreen,
  withoutRepeats,
} from "./page-merge";
import { useBackClose } from "../ui/back-close";
import { useListLoadWatch } from "./load-watch";
import { triedLately } from "./call-round";
import { Button } from "../ui/kit";
import { late } from "../ui/late";
import { haptic } from "../ui/haptics";
import {
  PhoneDock,
  PhoneSelectTop,
  ScopeBanner,
  ShelfSheet,
  TableBulkBar,
  UNDONE_EVENT,
  filterOf,
  readLoadsSoon,
  selectionCount,
  useDeskSelect,
  useWideList,
  withShelf,
  type ManageActions,
  type Selection,
} from "./manage-bar";
import { LoadingRows, TableWait } from "./leads-skeleton";
import {
  addWords,
  many,
  NO_LISTS,
  type LeadList,
  type ListCount,
} from "./lists/lists";
import { TagSheet } from "./tag-sheet";
import {
  DeleteLeadsSheet,
  SelectBar,
  SelectLine,
  type Doomed,
} from "./delete-leads";
import {
  DayGroups,
  countsToAsk,
  dayCounts,
  dayGroups,
  useDayTotals,
} from "./day-groups";
import { CallsClosedNote } from "./calls-closed-note";
import { InlineEmpty, LeadLine, stepLine, type RowActions } from "./desk-view";
import {
  BULK_JOB_LIMIT,
  DELETE_LIMIT,
  LeadsError,
  readLeads,
  type LeadPage,
  type CallsClosed,
  type LeadRow,
  type LeadsDeleted,
  type ListMore,
  type ListSort,
  type WorkView,
} from "./leads-client";
import {
  FIRST_VIEW,
  ROW_ESTIMATE,
  keepInView,
  rowTops,
  rowWindow,
  scrollParent,
} from "./row-window";
import { forgetPulse } from "./pulse";
import { LEAD_SPLIT_HREF } from "../settings/lead-split-line";
import { useDesk } from "../ui/desk";
import styles from "./leads.module.css";

/** A listed lead as the Call band names it: "Rahul Joshi · New Lead". */
export type LeadFace = { name: string; stage: string };

/** A picked stage with no leads, as the empty card says it (Leads part 05). */
export type StagePickEmpty = {
  title: string;
  text: string;
  onShowAll: () => void;
};

const CachedLeadLine = memo(LeadLine);
/** Stable, so a ticked card draws again only when its tick changes. */
const PICKED = { picked: true } as const;
const NOT_PICKED = { picked: false } as const;
const subscribeHydration = () => () => {};

/**
 * The list's rows near the view, at their tops in a list as tall as all of
 * them (native-feel plan, item 4, 3 Nov 2026: a 400-row fling drew 400 rows,
 * 57% slow frames on dev at the Note 8 Pro's size). The rest is room, so the
 * page's height and what follows the list never move. A row's height is its
 * own, read from it once drawn and again whenever it changes (a resize, the
 * phone's font scale, a line that wraps); a row not drawn yet takes the first
 * drawn height of its kind. Scrolling draws other rows only when they come
 * near; the page around the list isn't drawn again.
 */
type RowSizes = Readonly<{
  /** The width and text size the heights were read at. */
  fit: string;
  /** Each drawn row's height, by its kind and lead. */
  rows: Readonly<Record<string, number>>;
  /** Each kind's first drawn height, for rows not drawn yet. */
  kinds: Readonly<Record<string, number>>;
  /** Each lead's last drawn height, as any kind. */
  leads: Readonly<Record<string, number>>;
}>;
const NO_SIZES: RowSizes = { fit: "", rows: {}, kinds: {}, leads: {} };

function NearRows({
  list,
  rows,
  kinds,
  plain,
  row,
}: {
  list: RefObject<HTMLUListElement | null>;
  rows: readonly LeadRow[];
  kinds: readonly string[];
  /** Each row's kind when no leads are being picked. */
  plain: readonly string[];
  /** One row, at its top in the list, its place and its kind. */
  row: (row: LeadRow, at: number, index: number, kind: string) => ReactNode;
}) {
  const [sizes, setSizes] = useState<RowSizes>(NO_SIZES);
  const tops = useMemo(
    () =>
      rowTops(
        rows.map(
          (item, index) =>
            sizes.rows[`${kinds[index]}:${item.lead_id}`] ??
            // Another kind than when it was drawn (picking starts or ends): as
            // tall as before, so the list keeps its place until it is read.
            sizes.leads[item.lead_id] ??
            sizes.kinds[plain[index]] ??
            sizes.kinds[kinds[index]] ??
            ROW_ESTIMATE,
        ),
      ),
    [rows, kinds, plain, sizes],
  );
  const [view, setView] = useState({ top: 0, height: FIRST_VIEW });
  const { start, end } = rowWindow({
    tops,
    scrollTop: view.top,
    height: view.height,
  });

  // Where the list sits in its scroller, kept on scroll and resize, once a
  // frame; a new view only when it draws other rows. Kept as the frame is
  // drawn, so a height read straight after a draw sees the new tops.
  const shown = useRef({ tops, view });
  useLayoutEffect(() => {
    shown.current = { tops, view };
  });
  useEffect(() => {
    const box = list.current;
    if (!box) return;
    const scroller = scrollParent(box);
    const page = scroller === document.scrollingElement;
    let frame = 0;
    const look = () => {
      frame = 0;
      const edge = page ? 0 : scroller.getBoundingClientRect().top;
      const next = {
        top: Math.round(edge - box.getBoundingClientRect().top),
        height: page ? window.innerHeight : scroller.clientHeight,
      };
      const now = shown.current;
      const was = rowWindow({
        tops: now.tops,
        scrollTop: now.view.top,
        height: now.view.height,
      });
      const will = rowWindow({
        tops: now.tops,
        scrollTop: next.top,
        height: next.height,
      });
      if (was.start === will.start && was.end === will.end) return;
      shown.current = { tops: now.tops, view: next };
      setView(next);
    };
    const ask = () => {
      if (!frame) frame = window.requestAnimationFrame(look);
    };
    ask();
    const target = page ? window : scroller;
    target.addEventListener("scroll", ask, { passive: true });
    window.addEventListener("resize", ask);
    return () => {
      window.cancelAnimationFrame(frame);
      target.removeEventListener("scroll", ask);
      window.removeEventListener("resize", ask);
    };
  }, [list, tops]);

  // Every drawn row is watched, read before the frame paints. The first drawn
  // row has no line above it unless it is the list's first, so it waits until
  // a row is drawn above it. When rows above the view change height, the
  // scroll moves with them, so what's in view holds still.
  const watched = useRef<{
    watch: ResizeObserver;
    drawn: Map<Element, { key: string; kind: string; lead: string }>;
  } | null>(null);
  useLayoutEffect(() => {
    const box = list.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    if (!watched.current) {
      const drawn = new Map<
        Element,
        { key: string; kind: string; lead: string }
      >();
      const watch = new ResizeObserver((entries) => {
        const read: {
          key: string;
          kind: string;
          lead: string;
          height: number;
        }[] = [];
        for (const { target } of entries) {
          const at = drawn.get(target);
          const height = (target as HTMLElement).offsetHeight;
          if (at && height > 0) read.push({ ...at, height });
        }
        if (!read.length) return;
        const fit = `${window.innerWidth}:${getComputedStyle(document.documentElement).fontSize}`;
        const scroller = scrollParent(box);
        const page = scroller === document.scrollingElement;
        const edge = page ? 0 : scroller.getBoundingClientRect().top;
        const y = edge - box.getBoundingClientRect().top;
        const before = shown.current.tops;
        flushSync(() =>
          setSizes((now) => {
            const fresh = now.fit !== fit;
            const own = fresh ? {} : { ...now.rows };
            const first = fresh ? {} : { ...now.kinds };
            const last = fresh ? {} : { ...now.leads };
            let changed = fresh;
            for (const { key, kind, lead, height } of read) {
              if (
                Math.abs((own[key] ?? -1) - height) < 0.5 &&
                last[lead] === own[key]
              )
                continue;
              own[key] = height;
              last[lead] = height;
              first[kind] ??= height;
              changed = true;
            }
            return changed
              ? { fit, rows: own, kinds: first, leads: last }
              : now;
          }),
        );
        const shift = keepInView(before, shown.current.tops, y);
        if (!shift) return;
        if (page) window.scrollBy(0, shift);
        else scroller.scrollTop += shift;
      });
      watched.current = { watch, drawn };
    }
    const { watch, drawn } = watched.current;
    for (const [item] of drawn)
      if (!item.isConnected) {
        watch.unobserve(item);
        drawn.delete(item);
      }
    [...box.children].forEach((item, offset) => {
      const index = start + offset;
      if (index >= rows.length) return;
      if (offset === 0 && index > 0) {
        watch.unobserve(item);
        drawn.delete(item);
        return;
      }
      const kind = kinds[index];
      const lead = rows[index].lead_id;
      const key = `${kind}:${lead}`;
      if (drawn.get(item)?.key === key) return;
      drawn.set(item, { key, kind, lead });
      // A row already watched is told of only when its height changes: when
      // picking starts it is another kind at the same height, so ask afresh.
      watch.unobserve(item);
      watch.observe(item);
    });
  });
  // Unmounted, or hidden and shown again: a fresh watch on the next draw.
  useEffect(
    () => () => {
      watched.current?.watch.disconnect();
      watched.current = null;
    },
    [],
  );

  return (
    <ul
      className={styles.leadList}
      data-has-leads={rows.length ? "" : undefined}
      aria-label="Leads"
      ref={list}
      style={{ position: "relative", height: tops[rows.length] }}
    >
      {rows
        .slice(start, end)
        .map((item, offset) =>
          row(
            item,
            tops[start + offset],
            start + offset,
            kinds[start + offset],
          ),
        )}
    </ul>
  );
}

const MoveListSheet = late(() =>
  import("./lists/move-sheet").then((module) => module.MoveListSheet),
);

const BulkSheet = late(() =>
  import("./bulk-sheet").then((module) => module.BulkSheet),
);

// While its code loads, the table's place shows the table's outline, never an
// empty card under "Show more (50 of 74)" (v1.93: a slow first load at 1440
// showed Sort and the pager with no table between them).
const LeadsTable = late(
  () => import("./leads-table").then((m) => m.LeadsTable),
  () => (
    <div
      className={styles.listSkeleton}
      role="status"
      aria-busy="true"
      aria-label="Loading leads"
    >
      <TableWait />
    </div>
  ),
);

const LoadAssignSheet = late(() =>
  import("./load-assign-sheet").then((m) => m.LoadAssignSheet),
);

/** The lead of the row something happened on. */
const rowOf = (target: EventTarget) =>
  (target as Element).closest?.<HTMLElement>("[data-row-key]")?.dataset
    .rowKey ?? null;

export type Scope = "mine" | "team" | "unassigned";

/** Test and sample leads in every stage, easy to clear (owners and admins). */
export const TEST = "test";
const NONE: ReadonlyMap<string, string> = new Map();

/** List or Table, remembered per person and workspace on this device. */
type Layout = "list" | "table";
const layoutKey = (owner: string) => `sx:leads-layout:${owner}`;
/** The person's own choice, or null: a wide screen opens the table (M2-A). */
function storedLayout(owner: string | undefined): Layout | null {
  if (!owner || typeof window === "undefined") return null;
  try {
    const kept = window.localStorage.getItem(layoutKey(owner));
    return kept === "table" ? "table" : kept === "list" ? "list" : null;
  } catch {
    return null;
  }
}

/** The stage the server is asked for: none for test leads and for the work
 *  views' list (its view and stage pick are in `more`). */
const askedStage = (stage: string) =>
  stage === TEST || stage === OPENING_STAGE ? null : stage;

export function ListView({
  canManage,
  initial = null,
  cacheIdentity,
  stage,
  stageLabel,
  scope,
  owner = null,
  onOwnerCounts,
  query,
  onOpen,
  version,
  minute,
  actions,
  onChanged,
  onCounts,
  onTable,
  besideLead = false,
  onStand,
  openLead = null,
  onStepCounts,
  onViewCounts,
  pipeline = null,
  tools = null,
  filtered = false,
  filterNames = [],
  onClearFilters,
  onAdd,
  onShowOpen,
  onSearchAll,
  layoutOwner,
  pipelineNames = null,
  me = null,
  more: refine = null,
  onSort,
  sortPick = null,
  bare = false,
  layoutSlot = null,
  barSlot = null,
  layoutInSheet = false,
  syncSlot = null,
  onTopLead,
  onOrder,
  onFaces,
  stagePick = null,
  stageWord,
  stageTone,
  quietLate = false,
  heading = null,
  empty = null,
  fresh = null,
  openList = null,
  lists = NO_LISTS,
}: {
  /** The list on screen when it is not Sales: its word on Add. */
  openList?: LeadList | null;
  /** Every list this person may open; with some, a manager moves between them. */
  lists?: readonly ListCount[];
  canManage: boolean;
  /** A lead's stage, named for the side shown (compact rows). */
  stageWord?: (row: LeadRow) => string | undefined;
  /** A lead's stage colour, the dot before its name (compact rows). */
  stageTone?: (row: LeadRow) => string | undefined;
  /** Rows never turn red: Cold Leads for a seller (owner, 31 Oct 2026). */
  quietLate?: boolean;
  /** Leads that just arrived: their rows pulse once (competitor teardown 12). */
  fresh?: ReadonlySet<string> | null;
  /** The list's own line ("Inbound leads to call"), its count beside it. */
  heading?: string | null;
  /** What an empty list says, when the page knows better than its stage. */
  empty?: ListEmpty | null;
  /** The list's first lead, or null: Start calling opens it. */
  onTopLead?: (leadId: string | null) => void;
  /** The leads in the list's order, as shown: Call Next goes through them;
   *  with those tried in the last hour, which a continued round passes over. */
  onOrder?: (leadIds: readonly string[], recent: readonly string[]) => void;
  /** A stage with no leads: what the empty card says, and its way back to
   *  every stage (Leads part 05). */
  stagePick?: StagePickEmpty | null;
  /** Each listed lead's name and stage word, in the list's order: the Call
   *  band names the lead it opens (Leads part 04). */
  onFaces?: (faces: Readonly<Record<string, LeadFace>>) => void;
  initial?: ServerLeads | null;
  cacheIdentity?: string | null;
  /** "open", a stage kind, or "test". */
  stage: string;
  /** The tab's own words, for the count and the empty list. */
  stageLabel: string;
  scope: Scope;
  /** One seller's leads (team scope, owners and admins): the seller chips. */
  owner?: string | null;
  /** Leads per seller for these filters, when the server counts them. */
  onOwnerCounts?: (counts: Record<string, number>) => void;
  /** Search words, already settled (the page waits for typing to stop). */
  query: string;
  onOpen: (leadId: string) => void;
  version: number;
  /** Quiet minutes passed: the rows' times move on, nothing is read. */
  minute?: number;
  actions?: RowActions;
  /** Leads were deleted: the desk's counts read again. */
  onChanged?: () => void;
  /** Every stage's count for this scope and search, for the tabs. */
  onCounts?: (counts: Record<string, number>) => void;
  /** Whether the rows show as the table: the page gives it the whole width. */
  onTable?: (table: boolean) => void;
  /** A lead is open beside the list on a wide screen: rows, not the table. */
  besideLead?: boolean;
  /** A computer's list with nobody open beside it: who it stands at, as J, K
   *  and the mouse move it, for the card there (desk-lead.tsx). */
  onStand?: (row: LeadRow | null) => void;
  /** That lead: its row shows as the current one (v1.93, option C). */
  openLead?: string | null;
  /** Each of the owner's stages' count, for the Pipeline stage picker. */
  onStepCounts?: (counts: Record<string, number>) => void;
  /** Each work view's count for these filters, for the To Call / Follow-ups / All tabs. */
  onViewCounts?: (counts: Partial<Record<WorkView, number>>) => void;
  /** One pipeline's leads; none: every pipeline's. */
  pipeline?: string | null;
  /** Beside Select on the list's head: the saved views. */
  tools?: ReactNode;
  /** A search or whose-leads pick narrows the list (an empty list can clear it). */
  filtered?: boolean;
  /** The filters on, in their chips' words: an empty list names them. */
  filterNames?: readonly string[];
  onClearFilters?: () => void;
  /** An empty Open list offers Add lead; another stage, the open leads. */
  onAdd?: () => void;
  onShowOpen?: () => void;
  /** A search that found nothing in this view runs over All Leads. */
  onSearchAll?: () => void;
  /** Who chose List or Table (person and workspace), for remembering it. */
  layoutOwner?: string;
  /** Several pipelines: each one's name, for the table's Pipeline column. */
  pipelineNames?: ReadonlyMap<string, string> | null;
  /** The viewer: the table lets a seller change their own leads in place. */
  me?: string | null;
  /** Sort and filters over the whole list, answered by the server. */
  more?: ListMore | null;
  /** A table head tapped: sort the whole list by it. */
  onSort?: (sort: ListSort, order: "asc" | "desc") => void;
  /** The head's sort, in place of the "N leads" line (bugs 126 and 127). */
  sortPick?: ReactNode;
  /** The work views (Leads L1): the tab holds the count, so no "N leads"
   *  line; the list's own head shows only while it says something. */
  bare?: boolean;
  /** Where the List | Table switch goes instead of the list's head. */
  layoutSlot?: HTMLElement | null;
  /** Where a computer's bar for the leads picked goes instead of over the list. */
  barSlot?: HTMLElement | null;
  /** A phone: List | Table lives in the Filter sheet, never over the list
   *  (Direct tabs, owner, 15 Dec 2026). */
  layoutInSheet?: boolean;
  /** Where the "Syncing…" sign goes instead of the list's head. */
  syncSlot?: HTMLElement | null;
}) {
  // Table on phones and computers alike (owner, 24 Oct 2026: "we can't actually
  // access table view ... on mobile"); the choice is remembered per person.
  const [layout, setLayout] = useState(() => ({
    owner: layoutOwner,
    value: storedLayout(layoutOwner),
  }));
  const hydrated = useSyncExternalStore(
    subscribeHydration,
    () => true,
    () => false,
  );
  if (layout.owner !== layoutOwner)
    setLayout({ owner: layoutOwner, value: storedLayout(layoutOwner) });
  // Unchosen, a computer wide enough for the table opens it (the owner's pick
  // M2-A, 17 Nov 2026: "a huge requirement for this update"); List stays one
  // click away and is remembered once chosen.
  const wideList = useWideList();
  // A computer's Assign leads list (who=unassigned) says where new leads can
  // go by themselves (IA-fix R4, 11 Dec 2026: rule-changers came here first).
  const onComputer = useDesk();
  const tableChosen =
    hydrated &&
    (layout.value === "table" || (layout.value === null && wideList));
  // A lead open beside the list (round-2 board 3, option C): the list's own
  // rows, whole names and next steps, not a table squeezed to two columns
  // ("4 more columns under each row"); the table comes back when it closes.
  const asTable = tableChosen && !besideLead;
  // The table's code comes while its rows are read, not after them.
  useEffect(() => {
    if (tableChosen) void LeadsTable.load();
  }, [tableChosen]);
  // The page gives a table the whole width until a lead opens (owner, 31 Oct 2026).
  const tableTold = useRef(onTable);
  useLayoutEffect(() => {
    tableTold.current = onTable;
  });
  // Before the first paint: the page never draws the split for a frame.
  useLayoutEffect(() => {
    tableTold.current?.(tableChosen);
  }, [tableChosen]);
  const chooseLayout = (value: Layout) => {
    setLayout({ owner: layoutOwner, value });
    if (!layoutOwner) return;
    try {
      window.localStorage.setItem(layoutKey(layoutOwner), value);
    } catch {
      // Storage blocked: the choice lasts for this visit.
    }
  };
  const tableKeys = useRef<HTMLDivElement>(null);
  // No quick add on the list or the table: the + adds a lead (owner, 10 Nov
  // 2026, his OnePlus: "New lead add", "add or paste" and the phone field at
  // the top "don't work", "don't belong there and cause confusion").
  // Counts and sync update the parent callbacks. Keep unchanged rows reusable,
  // while their next tap always uses the handlers from the latest commit.
  const handlers = useRef({ onOpen, actions });
  useLayoutEffect(() => {
    handlers.current = { onOpen, actions };
  });
  const openRow = useCallback((id: string) => handlers.current.onOpen(id), []);
  const call = !!actions?.onCall;
  const log = !!actions?.onLog;
  const message = !!actions?.onMessage;
  const hold = !!actions?.onHold;
  const tap = !!actions?.onTap;
  const rowActions = useMemo<RowActions>(
    () => ({
      onCall: call
        ? (row) => handlers.current.actions?.onCall?.(row)
        : undefined,
      onLog: log ? (row) => handlers.current.actions?.onLog?.(row) : undefined,
      onMessage: message
        ? (row) => handlers.current.actions?.onMessage?.(row)
        : undefined,
      onHold: hold
        ? (row) => handlers.current.actions?.onHold?.(row)
        : undefined,
      onTap: tap
        ? (row, channel) => handlers.current.actions?.onTap?.(row, channel)
        : undefined,
    }),
    [call, log, message, hold, tap],
  );
  const [loaded, setLoaded] = useState<{
    key: string;
    question: string;
    page: LeadPage;
    rows: LeadRow[];
    /** When the rows were asked for. */
    at?: number;
  } | null>(null);
  const [failed, setFailed] = useState<{
    key: string;
    message: string;
    /** This person may not see these leads: asking again changes nothing. */
    refused?: boolean;
  } | null>(null);
  // "Try again" on a read that failed: the same question, asked once more.
  const [attempt, setAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  // Select (owners and admins): tick leads, then Delete. What is ticked belongs
  // to the question it was ticked in; another filter starts with none.
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<{
    question: string;
    leads: ReadonlyMap<string, string>;
  } | null>(null);
  // The work views manage leads (picks M1, M2, 17 Nov 2026): the laptop bar or
  // the phone's top bar and dock, "all N matching", Archive, the Bin, Undo.
  // Test leads keep their own Select and Delete.
  const managed = canManage && stage === OPENING_STAGE;
  const desk = useDeskSelect();
  // "Select all 522 in To Call": the list's question it was asked in.
  const [everyMatch, setEveryMatch] = useState<string | null>(null);
  const clearPicks = () => {
    setPicked(null);
    setEveryMatch(null);
  };
  // Back clears a selection first and stays on Leads, as Back closes a sheet
  // (orchestrator, 3 Nov 2026: on the Redmi it left Leads for the page before).
  useBackClose(selecting, () => {
    clearPicks();
    setSelecting(false);
  });
  // Taking that step off again, the browser goes back to where picking began:
  // the list stays where it stands now.
  const place = useRef<number | null>(null);
  useEffect(() => {
    if (selecting) {
      const keep = () => {
        place.current = window.scrollY;
      };
      keep();
      window.addEventListener("scroll", keep, { passive: true });
      return () => window.removeEventListener("scroll", keep);
    }
    const y = place.current;
    if (y === null) return;
    place.current = null;
    let frame = 0;
    const stay = () => {
      frame = window.requestAnimationFrame(() =>
        window.scrollTo({ top: y, behavior: "instant" }),
      );
    };
    stay();
    window.addEventListener("popstate", stay, { once: true });
    const over = window.setTimeout(
      () => window.removeEventListener("popstate", stay),
      1_000,
    );
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(over);
      window.removeEventListener("popstate", stay);
    };
  }, [selecting]);
  const [loadingAll, setLoadingAll] = useState(false);
  // Actions on the ticked leads: a fresh sheet each time.
  const [columnsSlot, setColumnsSlot] = useState<HTMLElement | null>(null);
  const [bulk, setBulk] = useState<{
    round: number;
    open: boolean;
    step?: "assign" | "stage" | "whatsapp";
  } | null>(null);
  const [confirm, setConfirm] = useState<{
    round: number;
    open: boolean;
    leads: Doomed[];
  } | null>(null);
  // The managed bars' sheets: Assign with each seller's load, Tag, Archive,
  // the Bin.
  const [manage, setManage] = useState<{
    round: number;
    open: boolean;
    what: "assign" | "tag" | "archive" | "bin" | "list";
  } | null>(null);
  // Results remember the question they answer; until the current one is
  // answered the list shows its skeleton. A refresh of the same question
  // (pull down, back in the app) keeps the rows on screen meanwhile.
  const moreKey = JSON.stringify(refine ?? null);
  const question = JSON.stringify([
    layoutOwner,
    cacheIdentity,
    scope,
    owner,
    stage,
    query,
    pipeline,
    moreKey,
  ]);
  const key = JSON.stringify([
    layoutOwner,
    cacheIdentity,
    scope,
    owner,
    stage,
    query,
    pipeline,
    moreKey,
    version,
    attempt,
  ]);
  const ownerCounts = useRef(onOwnerCounts);
  useEffect(() => {
    ownerCounts.current = onOwnerCounts;
  });
  const remembered = useMemo(
    () =>
      cachedLeadPage(cacheIdentity, {
        scope,
        owner: owner ?? undefined,
        stage: askedStage(stage),
        search: query,
        test: stage === TEST,
        pipeline,
        more: JSON.parse(moreKey) as ListMore | null,
      }),
    [cacheIdentity, scope, owner, stage, query, pipeline, moreKey],
  );
  const [initialRead] = useState(initial);
  const serverPage = firstPageFor(initialRead, cacheIdentity, {
    scope,
    stage,
    query,
    pipeline,
    owner,
    more: refine,
  });
  const page =
    loaded?.question === question ? loaded.page : (serverPage ?? remembered);
  const read = useMemo(
    () => (loaded?.question === question ? loaded.rows : (page?.leads ?? [])),
    [loaded, question, page],
  );
  // The person's moves at once: a lead moved to another stage leaves this
  // list, and joins the top of its new stage's (owner, 30 Oct 2026).
  const moves = useLeadMoves();
  const readAt = loaded?.question === question ? (loaded.at ?? 0) : 0;
  const join = !filtered && !query.trim() && !owner && scope !== "unassigned";
  const rows = useMemo(
    () =>
      withMoves(read, moves, {
        belongs:
          stage === TEST
            ? null
            : (row) => inStageList(row, stage) && inWorkView(row, refine),
        join,
        readAt,
      }),
    [read, moves, stage, join, readAt, refine],
  );
  // ...and the next lead is on top: no scrolling for the next call.
  const panel = useRef<HTMLElement>(null);
  const seenMoves = useRef(moves);
  useEffect(() => {
    if (seenMoves.current === moves) return;
    seenMoves.current = moves;
    const shown = new Set(rows.map((row) => row.lead_id));
    const left = read.some((row) => !shown.has(row.lead_id));
    const top = panel.current?.getBoundingClientRect().top;
    if (left && top !== undefined && top < 0)
      panel.current?.scrollIntoView({ block: "start" });
  }, [moves, read, rows]);
  // Start calling opens this tab's first lead (owner and Dipak, 30 Oct 2026).
  const topLead = useRef(onTopLead);
  useEffect(() => {
    topLead.current = onTopLead;
  });
  // Who said no to calls, or didn't say yes where the company asks first, is
  // read here but never opened by a round (permission/).
  const ringing = rows.filter((row) => row.permit?.may_call !== false);
  const top = ringing[0]?.lead_id ?? null;
  useEffect(() => {
    topLead.current?.(top);
  }, [top]);
  const orderTo = useRef(onOrder);
  useEffect(() => {
    orderTo.current = onOrder;
  });
  const order = ringing.map((row) => row.lead_id).join(" ");
  const lastTries = ringing.map((row) => row.last_contact_at ?? "").join(" ");
  useEffect(() => {
    const ids = order ? order.split(" ") : [];
    const tries = lastTries.split(" ");
    orderTo.current?.(
      ids,
      triedLately(
        ids.map((lead_id, at) => ({
          lead_id,
          last_contact_at: tries[at] || null,
        })),
      ),
    );
  }, [order, lastTries]);
  // Each row's name and stage word, in order, for the Call band's second line.
  const facesTo = useRef(onFaces);
  useEffect(() => {
    facesTo.current = onFaces;
  });
  const facesKey = ringing
    .map((row) =>
      [row.lead_id, row.name, stageWord?.(row) ?? row.stage_label].join(
        "\u0001",
      ),
    )
    .join("\u0002");
  useEffect(() => {
    const faces: Record<string, LeadFace> = {};
    for (const part of facesKey ? facesKey.split("\u0002") : []) {
      const [id, name, stage] = part.split("\u0001");
      faces[id] = { name, stage };
    }
    facesTo.current?.(faces);
  }, [facesKey]);
  // Only the rows near the view are drawn (NearRows): a row's kind (three
  // lines, or two for a closed lead with no next step) gives its height until
  // it is drawn and read.
  const plain = useMemo(
    () =>
      rows.map((row) =>
        stage === OPENING_STAGE
          ? stepLine(row).text
            ? "three"
            : "two"
          : "full",
      ),
    [rows, stage],
  );
  const kinds = useMemo(
    () => (selecting ? rows.map(() => "select") : plain),
    [rows, selecting, plain],
  );
  // Follow-ups in its own order (next due first) is grouped by day, a card a
  // group (Leads L1); another sort, ticking and the table keep one list.
  const grouped =
    bare &&
    stage === OPENING_STAGE &&
    refine?.view === "follow_ups" &&
    !refine.sort &&
    !selecting &&
    !asTable;
  const syncing = loaded?.key !== key;
  const error = failed?.key === key ? failed.message : null;
  // The first rows (kept on this device or just read), an empty list or an
  // error are on screen: the frame's other reads may go now.
  const drawn = page !== null || error !== null;
  useEffect(() => {
    if (drawn) markFirstPaint();
  }, [drawn]);
  useListLoadWatch({
    question: key,
    waiting: syncing,
    failed: error !== null,
    showing: page !== null,
    onRetry: () => setAttempt((count) => count + 1),
  });
  const chosen = picked?.question === question ? picked.leads : NONE;
  // The page's latest counts setter, without reading the list again for it.
  const counts = useRef(onCounts);
  const stepCounts = useRef(onStepCounts);
  const viewCounts = useRef(onViewCounts);
  useEffect(() => {
    counts.current = onCounts;
    stepCounts.current = onStepCounts;
    viewCounts.current = onViewCounts;
  });
  // Counts come with the saved rows (Leads part 05): the remembered first page
  // carries the tabs', stages' and steps' counts, so they paint with its rows
  // and the tabs never sit empty, then widen, while the list reads again.
  useEffect(() => {
    if (!remembered || stage === TEST) return;
    if (remembered.stage_counts) counts.current?.(remembered.stage_counts);
    if (remembered.step_counts) stepCounts.current?.(remembered.step_counts);
    if (remembered.view_counts && Object.keys(remembered.view_counts).length)
      viewCounts.current?.(remembered.view_counts);
  }, [remembered, stage]);
  // Keys on a computer: J/K, Enter, C (asks before calling), L. Not while ticking.
  const list = useRef<HTMLUListElement>(null);
  const days = useRef<HTMLDivElement>(null);
  const byId = (id: string) => rows.find((row) => row.lead_id === id);
  const rowKeys = {
    open: onOpen,
    call: (id: string) => {
      const row = byId(id);
      if (row?.phone_last4) actions?.onCall?.(row);
    },
    log: (id: string) => {
      const row = byId(id);
      if (row) actions?.onLog?.(row);
    },
  };
  // Who the list stands at: where the keys or a resting mouse are, else the first.
  const [standsAt, setStandsAt] = useState<string | null>(null);
  // The lead that was open is where the list stands once it is closed.
  if (besideLead && openLead && standsAt !== openLead) setStandsAt(openLead);
  // A table names its first lead above it, and keeps it there while leads are
  // ticked or the keys move: nothing over a table of rows moves by itself.
  const standing = !onStand
    ? null
    : asTable
      ? (rows[0] ?? null)
      : selecting
        ? null
        : ((standsAt === null ? undefined : byId(standsAt)) ?? rows[0] ?? null);
  const stand = useRef(onStand);
  useEffect(() => {
    stand.current = onStand;
  });
  const known = page !== null;
  useEffect(() => {
    if (known) stand.current?.(standing);
  }, [known, standing]);
  const resting = useRef(0);
  useEffect(() => () => window.clearTimeout(resting.current), []);
  const standKeys =
    onStand && !asTable
      ? {
          onFocus: (event: FocusEvent<HTMLElement>) => {
            const id = rowOf(event.target);
            if (id) setStandsAt(id);
          },
          // A mouse on its way to the card crosses rows: only a rest counts.
          onPointerOver: (event: PointerEvent<HTMLElement>) => {
            window.clearTimeout(resting.current);
            const id = event.pointerType === "mouse" && rowOf(event.target);
            if (id)
              resting.current = window.setTimeout(() => setStandsAt(id), 160);
          },
          onPointerLeave: () => window.clearTimeout(resting.current),
        }
      : {};
  useRowKeys(list, rowKeys, !selecting && !asTable && !grouped);
  useRowKeys(days, rowKeys, grouped);
  const ask = {
    scope,
    owner: owner ?? undefined,
    stage: askedStage(stage),
    search: query,
    test: stage === TEST,
    pipeline,
    more: refine,
  };
  // Each day group's count: from the rows read, else from the server.
  const groupRows = useMemo(
    () => (grouped ? dayGroups(rows) : null),
    [grouped, rows],
  );
  const complete = page?.next_offset == null;
  const firstCounts = groupRows
    ? dayCounts(groupRows, complete, page?.total ?? null)
    : null;
  const dayTotals = useDayTotals(
    key,
    firstCounts ? countsToAsk(firstCounts) : [],
    ask,
  );
  const groupCounts = groupRows
    ? dayCounts(groupRows, complete, page?.total ?? null, dayTotals)
    : null;

  // What is loaded now, for a quiet refresh to keep (the effect below).
  const loadedWindow = useRef({ question, rows: read, page });
  useEffect(() => {
    loadedWindow.current = { question, rows: read, page };
  }, [question, read, page]);
  useEffect(() => {
    const controller = new AbortController();
    const asked = Date.now();
    const parameters = {
      scope,
      owner: owner ?? undefined,
      stage: askedStage(stage),
      search: query,
      test: stage === TEST,
      pipeline,
      more: JSON.parse(moreKey) as ListMore | null,
    };
    const before =
      loadedWindow.current.question === question ? loadedWindow.current : null;
    listOpened(cacheIdentity, parameters);
    readFirstLeads(cacheIdentity, parameters, controller.signal)
      .then(async (first) => {
        if (controller.signal.aborted) return;
        // A minute refresh keeps the pages already scrolled and reads only the
        // first page (new leads, the counts) and the pages on screen; the rest
        // stay as they were read.
        const size = first.next_offset;
        const more = before && size !== null && before.rows.length > size;
        let next = first;
        let fresh = withoutRepeats([], first.leads);
        if (more) {
          const at = (list.current ?? days.current)?.getBoundingClientRect();
          const parts = new Map([[0, first.leads]]);
          for (const part of pagesOnScreen(
            rowsOnScreen(at, before.rows.length, window.innerHeight),
            size,
          )) {
            const again = await readLeads(
              { ...parameters, offset: part * size },
              controller.signal,
            );
            if (controller.signal.aborted) return;
            parts.set(part, again.leads);
          }
          fresh = refreshedRows(before.rows, size, parts);
          // The next page starts where this list ended, less the leads that
          // left it, so none is passed over.
          const end = before.page?.next_offset ?? null;
          const left = Math.min(0, first.total - (before.page?.total ?? 0));
          next = {
            ...first,
            next_offset: end === null ? null : Math.max(size, end + left),
          };
        }
        setLoaded({ key, question, page: next, rows: fresh, at: asked });
        if (first.stage_counts && stage !== TEST)
          counts.current?.(first.stage_counts);
        if (first.step_counts && stage !== TEST)
          stepCounts.current?.(first.step_counts);
        if (
          first.view_counts &&
          Object.keys(first.view_counts).length &&
          stage !== TEST
        )
          viewCounts.current?.(first.view_counts);
        const owners = first.owner_counts;
        if (owners && Object.keys(owners).length) ownerCounts.current?.(owners);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        forgetPulse();
        setFailed({
          key,
          message:
            reason instanceof LeadsError
              ? reason.message
              : "Leads didn't load.",
          refused: reason instanceof LeadsError && reason.status === 403,
        });
      });
    return () => controller.abort();
  }, [
    key,
    question,
    scope,
    owner,
    stage,
    query,
    pipeline,
    moreKey,
    cacheIdentity,
    remembered,
  ]);

  const more = async () => {
    if (!page?.next_offset || loadingMore || syncing) return;
    setLoadingMore(true);
    try {
      const next = await readLeads({ ...ask, offset: page.next_offset });
      setLoaded((current) =>
        current?.key === key
          ? {
              key,
              question,
              page: next,
              rows: withoutRepeats(current.rows, next.leads),
              at: current.at,
            }
          : current,
      );
    } catch (reason) {
      setFailed({
        key,
        message:
          reason instanceof LeadsError
            ? reason.message
            : "More leads didn't load.",
      });
    } finally {
      setLoadingMore(false);
    }
  };

  // The next page loads by itself as the list's end comes near: two or three
  // screens ahead, so its rows arrive below the screen and the end (Show
  // more, the quick add) never jumps down in view (QA robot 64de155b, 9 Nov
  // 2026: on a computer the list scrolls in the content area, which hid the
  // end from a page-wide watch until it was on screen; 0.09 each page at
  // 1440). Watched again after each page, in case the end is still near.
  // Someone at the end by keyboard (Show more, the quick add) keeps it where
  // it is: the next page waits for Show more, so the box they're in doesn't
  // jump off screen (the robot's part 2: focusing the quick add). So does an
  // end already on screen, reached in one jump (End, a scrollbar drag, the
  // robot's scroll into view, 9 Nov 2026: 0.094 as the page came under it);
  // the list looks again once the page moves. The button stays for keyboards
  // and when scrolling can't be watched.
  const end = useRef<HTMLDivElement>(null);
  const loadMore = useRef(more);
  useEffect(() => {
    loadMore.current = more;
  });
  const hasMore = page?.next_offset != null && !syncing;
  useEffect(() => {
    const target = end.current;
    if (!hasMore || !target || typeof IntersectionObserver === "undefined")
      return;
    const scroller = scrollParent(target);
    const root = scroller === document.scrollingElement ? null : scroller;
    const moves: EventTarget = root ?? window;
    let seen: IntersectionObserver | null = null;
    const again = () => {
      seen?.unobserve(target);
      seen?.observe(target);
    };
    seen = new IntersectionObserver(
      (entries) => {
        const near = entries.find((entry) => entry.isIntersecting);
        if (!near) return;
        const active = document.activeElement;
        const typing = !!active && target.contains(active);
        const bottom = root
          ? root.getBoundingClientRect().bottom
          : window.innerHeight;
        if (typing || near.boundingClientRect.top < bottom) {
          moves.addEventListener("scroll", again, {
            once: true,
            passive: true,
          });
          return;
        }
        void loadMore.current();
      },
      { root, rootMargin: "2400px 0px" },
    );
    seen.observe(target);
    return () => {
      moves.removeEventListener("scroll", again);
      seen?.disconnect();
      seen = null;
    };
  }, [hasMore, key, rows.length]);

  // From the latest ticks, so quick taps in a row each count.
  const limit = managed ? BULK_JOB_LIMIT : DELETE_LIMIT;
  const toggle = (row: LeadRow) => {
    setEveryMatch(null);
    setPicked((current) => {
      const next = new Map(
        current?.question === question ? current.leads : NONE,
      );
      if (next.has(row.lead_id)) next.delete(row.lead_id);
      else if (next.size < limit) next.set(row.lead_id, row.name);
      return { question, leads: next };
    });
  };
  // Shift-click in the table: a range, all on or all off.
  const toggleMany = (some: LeadRow[], on: boolean) => {
    setEveryMatch(null);
    setSelecting(true);
    setPicked((current) => {
      const next = new Map(
        current?.question === question ? current.leads : NONE,
      );
      for (const row of some)
        if (!on) next.delete(row.lead_id);
        else if (next.size < limit) next.set(row.lead_id, row.name);
      return { question, leads: next };
    });
  };
  // The table's head tick and the phone's Select all: every lead on screen.
  const toggleAll = (on: boolean) => {
    setEveryMatch(null);
    if (!on) {
      setPicked(null);
      setSelecting(false);
      return;
    }
    setSelecting(true);
    setPicked({
      question,
      leads: new Map(
        rows.slice(0, limit).map((row) => [row.lead_id, row.name]),
      ),
    });
  };
  // Owner, 31 Oct 2026 (bug report 130): a long press on a phone, or the tick
  // beside a row on a computer, starts picking leads for the bulk bar.
  // Sellers keep the long press's quick actions.
  const pickFrom = useRef<(row: LeadRow) => void>(() => undefined);
  // The finger lifting after a long press lands on the row it just picked:
  // that tap doesn't untick it.
  const pickedBy = useRef<{ id: string; at: number } | null>(null);
  useLayoutEffect(() => {
    pickFrom.current = (row) => {
      pickedBy.current = { id: row.lead_id, at: Date.now() };
      // A light tap on entry (study 02 §5 M1), not on every tick after.
      if (!selecting) haptic("tap");
      setSelecting(true);
      toggle(row);
    };
  });
  const tapToggle = (row: LeadRow) => {
    const held = pickedBy.current;
    if (held && held.id === row.lead_id && Date.now() - held.at < 700) return;
    // Unticking the last lead on a phone ends selecting (study 02 §5 M1).
    const last =
      managed &&
      !desk &&
      everyMatch !== question &&
      chosen.size === 1 &&
      chosen.has(row.lead_id);
    toggle(row);
    if (last) setSelecting(false);
  };
  const startPicking = useCallback((row: LeadRow) => pickFrom.current(row), []);
  const ownerActions = useMemo<RowActions>(
    () => ({ ...rowActions, onHold: startPicking }),
    [rowActions, startPicking],
  );
  const picksHere = managed;
  // What the bars act on: the ticked leads, or every lead this list matches.
  const allMatching = managed && everyMatch === question && !!page;
  const selection: Selection =
    allMatching && page
      ? { kind: "filter", filter: filterOf(ask), total: page.total }
      : { kind: "ids", ids: [...chosen.keys()] };
  const selected = selectionCount(selection);
  const side = refine?.side === "cold" ? "cold" : "inbound";
  // The team's loads are read as ticking starts, so Assign opens on them.
  useEffect(() => {
    if (selecting && managed) readLoadsSoon(side).catch(() => undefined);
  }, [selecting, managed, side]);
  // Esc clears the selection on a computer (a sheet's own Esc closes it first).
  const escClear = useRef<() => void>(() => undefined);
  useLayoutEffect(() => {
    escClear.current = () => {
      setPicked(null);
      setEveryMatch(null);
      setSelecting(false);
    };
  });
  useEffect(() => {
    if (!selecting || !managed) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("dialog[open]")) return;
      escClear.current();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [selecting, managed]);
  // A bulk change undone from its notice: the list and its counts read again.
  const changedTo = useRef(onChanged);
  useLayoutEffect(() => {
    changedTo.current = onChanged;
  });
  useEffect(() => {
    const again = () => changedTo.current?.();
    window.addEventListener(UNDONE_EVENT, again);
    return () => window.removeEventListener(UNDONE_EVENT, again);
  }, []);
  const openManage = (what: "assign" | "tag" | "archive" | "bin" | "list") =>
    setManage((current) => ({
      round: (current?.round ?? 0) + 1,
      open: true,
      what,
    }));
  const openBulk = (step: "stage" | "whatsapp") =>
    setBulk((current) => ({
      round: (current?.round ?? 0) + 1,
      open: true,
      step,
    }));
  const closeManage = () =>
    setManage((current) => current && { ...current, open: false });
  const finished = () => {
    closeManage();
    setBulk((current) => current && { ...current, open: false });
    setPicked(null);
    setEveryMatch(null);
    setSelecting(false);
    onChanged?.();
  };
  // Archive and the Bin stay off the bars until Archived and Bin can restore.
  const manageActions: ManageActions = withShelf({
    onAssign: () => openManage("assign"),
    onStage: () => openBulk("stage"),
    onTag: () => openManage("tag"),
    onArchive: () => openManage("archive"),
    onWhatsApp: allMatching ? undefined : () => openBulk("whatsapp"),
    onBin: () => openManage("bin"),
    onList: lists.length ? () => openManage("list") : undefined,
  });
  const owners = useMemo(
    () => new Map(rows.map((row) => [row.lead_id, row.owner_person_id])),
    [rows],
  );
  const stopSelecting = () => {
    clearPicks();
    setSelecting(false);
  };
  const banner =
    managed && selecting && page ? (
      <ScopeBanner
        count={chosen.size}
        loaded={rows.length}
        total={page.total}
        allMatching={allMatching}
        where={stageLabel}
        onAllMatching={() => setEveryMatch(question)}
        onClear={clearPicks}
      />
    ) : null;
  // The table's keys: J/K or arrows, Enter opens the lead beside it, C, L, and
  // Space ticks for an owner (also while leads are picked).
  useRowKeys(
    tableKeys,
    {
      open: onOpen,
      // Space ticks the focused row for an owner; the bar follows.
      tick: canManage
        ? (id) => {
            const row = byId(id);
            if (row) startPicking(row);
          }
        : undefined,
      call: (id) => {
        const row = byId(id);
        if (row?.phone_last4) actions?.onCall?.(row);
      },
      log: (id) => {
        const row = byId(id);
        if (row) actions?.onLog?.(row);
      },
    },
    asTable,
  );

  // Select all: the rest of the list is read first (up to the delete limit).
  const selectAll = async () => {
    if (!page || loadingAll) return;
    let all = rows;
    let last = page;
    if (last.next_offset !== null && all.length < DELETE_LIMIT) {
      setLoadingAll(true);
      try {
        while (last.next_offset !== null && all.length < DELETE_LIMIT) {
          last = await readLeads({ ...ask, offset: last.next_offset });
          all = [...all, ...last.leads];
        }
        setLoaded((current) =>
          current?.key === key
            ? { key, question, page: last, rows: all, at: current.at }
            : current,
        );
      } catch (reason) {
        notify({
          id: "lead-select",
          tone: "error",
          title: "Not every lead loaded",
          message:
            reason instanceof LeadsError
              ? reason.message
              : "Try Select all again.",
        });
        return;
      } finally {
        setLoadingAll(false);
      }
    }
    setPicked({
      question,
      leads: new Map(
        all.slice(0, DELETE_LIMIT).map((row) => [row.lead_id, row.name]),
      ),
    });
  };

  const deleted = (result: LeadsDeleted) => {
    const gone = new Set(result.lead_ids);
    setLoaded((current) =>
      current
        ? {
            ...current,
            page: {
              ...current.page,
              total: Math.max(0, current.page.total - result.deleted),
            },
            rows: current.rows.filter((row) => !gone.has(row.lead_id)),
          }
        : current,
    );
    setPicked(null);
    setSelecting(false);
    setConfirm((current) => current && { ...current, open: false });
    onChanged?.();
  };

  const leadLine = (
    row: LeadRow,
    index: number,
    count: number,
    at?: number,
    kind?: string,
  ) => (
    <CachedLeadLine
      key={row.lead_id}
      row={row}
      minute={minute}
      onOpen={openRow}
      // The owner's name only on someone else's lead.
      showOwner={scope !== "mine" && row.owner_person_id !== me}
      // Beside an open lead the rows are for choosing: the lead's own pane
      // has Call and WhatsApp (round-2 board 3, option C), and the names
      // get the room.
      actions={
        actions && !besideLead
          ? picksHere
            ? ownerActions
            : rowActions
          : undefined
      }
      onPick={picksHere ? startPicking : undefined}
      current={
        besideLead
          ? row.lead_id === openLead
          : row.lead_id === standing?.lead_id
      }
      compact={stage === OPENING_STAGE}
      stageWord={stageWord?.(row)}
      stageTone={stageTone?.(row)}
      quietLate={quietLate}
      fresh={!!fresh?.has(row.lead_id)}
      at={at}
      index={index}
      count={count}
      kind={kind}
    />
  );
  const groupsShown =
    groupRows !== null &&
    groupCounts !== null &&
    page !== null &&
    !!rows.length;
  // Only when it says something (owner, #73): "Updated just now" on every
  // list was noise. Where the page gives it a place (the head's edge), there.
  // In the work views' sort row it is one muted line (Leads part 05: the
  // floating tag sat over the card's edge and said nothing of its age).
  const syncLine = bare && !!sortPick && stage !== TEST;
  const syncSign = syncLine ? (
    <span
      className={styles.syncLine}
      aria-label="Lead sync"
      role="status"
      aria-live="polite"
      data-quiet={error || syncing ? undefined : ""}
      data-bad={error ? "" : undefined}
    >
      {error ? (
        <>
          Couldn’t update ·{" "}
          <button
            type="button"
            className={styles.syncRetry}
            onClick={() => setAttempt((count) => count + 1)}
          >
            Retry
          </button>
        </>
      ) : syncing ? (
        "Updating…"
      ) : (
        ""
      )}
    </span>
  ) : (
    <span
      className={styles.syncChip}
      aria-label="Lead sync"
      role="status"
      aria-live="polite"
      data-quiet={error || syncing ? undefined : ""}
    >
      {error ? "Sync paused" : syncing ? "Syncing…" : ""}
    </span>
  );
  // List and Table as two small icons (owner, 31 Oct 2026), each named on
  // hover and to screen readers; where the page gives it a place (Leads L1:
  // beside Filter on a computer, in the Filter sheet on a phone), it is there.
  const layoutSwitch = (
    <span
      className={styles.layoutSwitch}
      role="group"
      aria-label="Show leads as"
    >
      <button
        type="button"
        aria-pressed={!asTable}
        title="Show as a list"
        aria-label="List"
        onClick={() => chooseLayout("list")}
      >
        <List size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-pressed={asTable}
        title="Show as a table"
        aria-label="Table"
        onClick={() => chooseLayout("table")}
      >
        <Table2 size={16} aria-hidden="true" />
      </button>
    </span>
  );

  return (
    <>
      <section
        ref={panel}
        {...standKeys}
        className={styles.listPanel}
        aria-label={stageLabel}
        // The work views' list sits in one card (Leads L1); Follow-ups' day
        // groups are each their own.
        data-card={bare && stage !== TEST && !groupsShown ? "" : undefined}
      >
        {managed && selecting && desk && page && !barSlot ? (
          <TableBulkBar
            count={selected}
            busy={false}
            actions={manageActions}
            onClear={stopSelecting}
            banner={banner}
          />
        ) : null}
        {managed && selecting && desk && page && barSlot
          ? createPortal(
              <TableBulkBar
                count={selected}
                busy={false}
                actions={manageActions}
                onClear={stopSelecting}
                banner={null}
                inHead
              />,
              barSlot,
            )
          : null}
        {desk && barSlot ? banner : null}
        {heading ? <h2 className={styles.listHeading}>{heading}</h2> : null}
        {onComputer && canManage && scope === "unassigned" && stage !== TEST ? (
          <p className={styles.whoGetsLeads} data-who-gets-leads="">
            Want new leads to go to someone automatically?{" "}
            <Link href={LEAD_SPLIT_HREF}>Who gets new leads ›</Link>
          </p>
        ) : null}
        {layoutSlot && rows.length && !selecting
          ? createPortal(layoutSwitch, layoutSlot)
          : null}
        {syncSlot ? createPortal(syncSign, syncSlot) : null}
        <div
          className={styles.listHead}
          data-bare={bare && stage !== TEST ? "" : undefined}
        >
          {sortPick && stage !== TEST ? (
            <span className={styles.listSort}>{sortPick}</span>
          ) : bare && stage !== TEST ? null : (
            <span className={styles.listTotal} aria-live="polite">
              {page
                ? `${page.total} ${stage === TEST ? "test " : ""}${page.total === 1 ? "lead" : "leads"}`
                : null}
            </span>
          )}
          {syncSlot ? null : syncSign}
          <span className={styles.listTools}>
            {selecting ? null : tools}
            {rows.length && !selecting && !layoutSlot && !layoutInSheet
              ? layoutSwitch
              : null}
            {canManage &&
            (stage === TEST ||
              (selecting && !managed) ||
              (managed && !selecting && !asTable)) ? (
              <button
                type="button"
                className={`${styles.statusChip} ${styles.selectToggle}`}
                // A long press on a row starts picking too: on a phone this
                // one gives way to the sort and List | Table (v1.93).
                data-held={managed && !selecting ? "" : undefined}
                aria-label={selecting ? "Cancel" : "Select"}
                title={selecting ? "Cancel selection" : "Select leads"}
                aria-pressed={selecting}
                onClick={() => {
                  clearPicks();
                  setSelecting((value) => !value);
                }}
              >
                {selecting ? (
                  <>
                    <X size={14} aria-hidden="true" />
                    <span className={styles.controlLabel}>Cancel</span>
                  </>
                ) : (
                  <>
                    <ListChecks size={14} aria-hidden="true" />
                    <span className={styles.controlLabel}>Select</span>
                  </>
                )}
              </button>
            ) : null}
          </span>
        </div>
        {asTable && (!selecting || barSlot) ? (
          // Stays while leads are picked: without it the table draws a row of
          // its own for Columns, and every row moves down on the first tick.
          <div className={styles.listAux}>
            <span className={styles.columnsSlot} ref={setColumnsSlot} />
          </div>
        ) : null}
        {error && !page ? (
          // Calm, with a way on (report #27, 26 Oct 2026): nothing is lost.
          <InlineEmpty
            icon={CloudOff}
            // The button says "Try again": the words don't say it as well.
            title={error.replace(/\s*Try again\.?$/, "")}
            text={
              failed?.refused
                ? "Ask your manager to give you access."
                : "Your leads are safe."
            }
            action={
              failed?.refused ? undefined : (
                <Button
                  onClick={() => setAttempt((count) => count + 1)}
                  className={styles.inlineEmptyAction}
                >
                  Try again
                </Button>
              )
            }
          />
        ) : page === null ? (
          <div
            className={styles.listSkeleton}
            role="status"
            aria-busy="true"
            aria-label="Loading leads"
          >
            {/* The row's own outline (Leads part 05), or the table's. */}
            {asTable ? <TableWait /> : <LoadingRows />}
          </div>
        ) : rows.length === 0 ? (
          <EmptyList
            stage={stage}
            stageLabel={stageLabel}
            manages={canManage}
            empty={empty}
            list={openList}
            query={query}
            filtered={filtered || !!query}
            filterNames={filterNames}
            stagePick={stagePick}
            onClearFilters={onClearFilters}
            onAdd={onAdd}
            onShowOpen={onShowOpen}
            onSearchAll={onSearchAll}
          />
        ) : (
          <>
            {asTable ? (
              <LeadsTable
                rows={rows}
                onOpen={onOpen}
                showOwner={scope !== "mine"}
                pipelineNames={pipeline ? null : pipelineNames}
                sides={false}
                listKey={openList?.key ?? null}
                selecting={selecting}
                ticks={canManage}
                chosen={chosen}
                onToggle={startPicking}
                onToggleMany={canManage ? toggleMany : undefined}
                onToggleAll={canManage ? toggleAll : undefined}
                stageTone={stageTone}
                keysRef={tableKeys}
                columnsSlot={columnsSlot}
                serverSort={
                  onSort
                    ? {
                        by: refine?.sort ?? null,
                        down: refine?.order === "desc",
                        onSort,
                      }
                    : null
                }
                edit={{
                  canManage,
                  me,
                  onSaved: () => onChanged?.(),
                }}
              />
            ) : groupsShown ? (
              <DayGroups
                key={question}
                groups={groupRows}
                counts={groupCounts}
                boxRef={days}
                onShowAll={() => void more()}
                render={(row, index, count) => leadLine(row, index, count)}
              />
            ) : (
              <NearRows
                list={list}
                rows={rows}
                kinds={kinds}
                plain={plain}
                row={(row, at, index, kind) =>
                  selecting && stage === OPENING_STAGE ? (
                    // The phone's work views keep their card in Select: its
                    // face turns into the tick (owner, live bench, 12 Dec 2026).
                    <CachedLeadLine
                      key={row.lead_id}
                      row={row}
                      minute={minute}
                      onOpen={openRow}
                      showOwner={scope !== "mine" && row.owner_person_id !== me}
                      compact
                      picking={chosen.has(row.lead_id) ? PICKED : NOT_PICKED}
                      onToggle={tapToggle}
                      stageWord={stageWord?.(row)}
                      stageTone={stageTone?.(row)}
                      quietLate={quietLate}
                      at={at}
                      index={index}
                      count={Math.max(rows.length, page?.total ?? 0)}
                      kind={kind}
                    />
                  ) : selecting ? (
                    <SelectLine
                      key={row.lead_id}
                      row={row}
                      selected={chosen.has(row.lead_id)}
                      onToggle={tapToggle}
                      stageWord={stageWord?.(row)}
                      stageTone={stageTone?.(row)}
                      at={at}
                      index={index}
                      count={Math.max(rows.length, page?.total ?? 0)}
                      kind={kind}
                    />
                  ) : (
                    leadLine(
                      row,
                      index,
                      Math.max(rows.length, page?.total ?? 0),
                      at,
                      kind,
                    )
                  )
                }
              />
            )}
            {page.next_offset !== null ? (
              <div
                className={styles.more}
                ref={end}
                data-sx-feature="leads_more"
                data-more-leads=""
              >
                <Button onClick={more} disabled={loadingMore || syncing}>
                  {syncing
                    ? "Syncing…"
                    : loadingMore
                      ? "Loading…"
                      : `Show more (${rows.length} of ${page.total})`}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </section>
      {managed && selecting && !desk && page ? (
        <>
          <PhoneSelectTop
            count={selected}
            busy={false}
            allOnScreen={
              allMatching ||
              (rows.length > 0 && chosen.size >= Math.min(rows.length, limit))
            }
            onClose={stopSelecting}
            onSelectAll={() => toggleAll(true)}
            banner={banner}
          />
          <PhoneDock count={selected} busy={false} actions={manageActions} />
        </>
      ) : null}
      {selecting && !managed && page && rows.length ? (
        <SelectBar
          count={chosen.size}
          total={page.total}
          loaded={rows.length}
          busy={loadingAll}
          onAll={() => void selectAll()}
          onClear={() => setPicked(null)}
          onDelete={() =>
            setConfirm((current) => ({
              round: (current?.round ?? 0) + 1,
              open: true,
              leads: [...chosen].map(([lead_id, name]) => ({ lead_id, name })),
            }))
          }
          onActions={() =>
            setBulk((current) => ({
              round: (current?.round ?? 0) + 1,
              open: true,
            }))
          }
          onAssign={() =>
            setBulk((current) => ({
              round: (current?.round ?? 0) + 1,
              open: true,
              step: "assign",
            }))
          }
          onMove={() =>
            setBulk((current) => ({
              round: (current?.round ?? 0) + 1,
              open: true,
              step: "stage",
            }))
          }
        />
      ) : null}
      {bulk ? (
        <BulkSheet
          key={bulk.round}
          open={bulk.open}
          leadIds={[...chosen.keys()]}
          selection={managed ? selection : undefined}
          pipeline={pipeline}
          initialStep={bulk.step ?? "menu"}
          onClose={() =>
            setBulk((current) => current && { ...current, open: false })
          }
          onDone={() => {
            setBulk((current) => current && { ...current, open: false });
            setPicked(null);
            setSelecting(false);
            onChanged?.();
          }}
        />
      ) : null}
      {manage ? (
        manage.what === "assign" ? (
          <LoadAssignSheet
            key={manage.round}
            open={manage.open}
            selection={selection}
            side={side}
            owners={owners}
            onClose={closeManage}
            onDone={finished}
          />
        ) : manage.what === "tag" ? (
          <TagSheet
            key={manage.round}
            open={manage.open}
            target={{ kind: "many", selection }}
            onClose={closeManage}
            onDone={finished}
          />
        ) : manage.what === "list" ? (
          <MoveListSheet
            key={manage.round}
            open={manage.open}
            selection={selection}
            lists={lists}
            from={openList?.key ?? null}
            onClose={closeManage}
            onDone={finished}
          />
        ) : (
          <ShelfSheet
            key={manage.round}
            open={manage.open}
            action={manage.what}
            selection={selection}
            onClose={closeManage}
            onDone={finished}
          />
        )
      ) : null}
      {confirm ? (
        <DeleteLeadsSheet
          key={confirm.round}
          open={confirm.open}
          leads={confirm.leads}
          onClose={() =>
            setConfirm((current) => current && { ...current, open: false })
          }
          onDeleted={deleted}
        />
      ) : null}
    </>
  );
}

/** What an empty list says, when the page knows better than its stage. */
export type ListEmpty = {
  title: string;
  text: string;
  /** A new seller may not call yet: only that is said (permission/). */
  closed?: CallsClosed;
};

/**
 * An empty list says what goes here and offers one way on (ease-of-use wave #9,
 * 22 Oct 2026): a narrowed list clears its filters, an empty Open list adds a lead,
 * any other stage goes back to the open leads.
 */
function EmptyList({
  stage,
  stageLabel,
  manages,
  empty,
  query,
  filtered,
  filterNames = [],
  stagePick = null,
  onClearFilters,
  onAdd,
  onShowOpen,
  onSearchAll,
  list,
}: {
  list: LeadList | null;
  stage: string;
  stageLabel: string;
  manages: boolean;
  empty?: ListEmpty | null;
  query: string;
  filtered: boolean;
  filterNames?: readonly string[];
  stagePick?: StagePickEmpty | null;
  onClearFilters?: () => void;
  onAdd?: () => void;
  onShowOpen?: () => void;
  onSearchAll?: () => void;
}) {
  const action = (label: string, run?: () => void) =>
    run ? (
      <Button onClick={run} className={styles.inlineEmptyAction}>
        {label}
      </Button>
    ) : null;
  if (empty?.closed) return <CallsClosedNote closed={empty.closed} />;
  const people = many(list?.word || "lead");
  // Empty says why, and undoes only that (Leads part 05): a search, then a
  // stage with none, then the other filters.
  if (query)
    return (
      <InlineEmpty
        icon={SearchX}
        title={`No ${people} called “${query}”`}
        text={
          onSearchAll
            ? "Not in this list. It may be in All Leads."
            : "Try a name or a phone number."
        }
        action={
          onSearchAll
            ? action("Search All Leads", onSearchAll)
            : action("Clear filters", onClearFilters)
        }
      />
    );
  if (stagePick && !filterNames.length)
    return (
      <InlineEmpty
        icon={Users}
        title={stagePick.title}
        text={stagePick.text}
        action={action("Show all stages", stagePick.onShowAll)}
      />
    );
  if (filtered)
    return (
      <InlineEmpty
        icon={SearchX}
        title={`No ${people} match these filters`}
        text={
          query && onSearchAll
            ? "Not in this list. It may be in All Leads."
            : query
              ? "Try another name, city or the last digits of a number."
              : // Which filters hid the leads (robot J181, 2 Nov 2026: it said
                // "Nobody here for whose leads you picked" for any filter).
                filterNames.length
                ? `Filters on: ${filterNames.join(" · ")}.`
                : "Remove a filter to see more."
        }
        action={
          query && onSearchAll
            ? action("Search All Leads", onSearchAll)
            : action("Clear filters", onClearFilters)
        }
      />
    );
  if (stage === TEST)
    return (
      <InlineEmpty
        icon={Users}
        title="No test leads"
        text="Test and sample leads show here, ready to clear."
        action={action("See open leads", onShowOpen)}
      />
    );
  if (empty)
    return (
      <InlineEmpty
        icon={Users}
        title={empty.title}
        text={empty.text}
        action={stage === OPENING_STAGE ? action(addWords(list), onAdd) : null}
      />
    );
  if (stage === "open")
    return (
      <InlineEmpty
        icon={UserPlus}
        title="No leads yet"
        text={
          manages
            ? "Add your first lead, or connect your ad form in Lead sources."
            : "Leads given to you show here."
        }
        action={action("Add lead", onAdd)}
      />
    );
  return (
    <InlineEmpty
      icon={Users}
      title={`No leads in ${stageLabel}`}
      text="A lead moves here from its own page, after a call."
      action={action("See open leads", onShowOpen)}
    />
  );
}
