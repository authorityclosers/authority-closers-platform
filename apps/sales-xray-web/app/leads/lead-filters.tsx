"use client";

/**
 * Leads → Filter (Leads header, agreed with Liquid Glass, 22 Oct 2026): one chip
 * on the header row says how many filters are on; its sheet holds the name or
 * number, whose leads and the pipeline, applied together. Filters that are on
 * show as removable chips under the row. The header's own search (every screen)
 * finds anything; this only narrows the list.
 *
 * Owner, 24 Oct 2026 ("we can't actually access ... filters and sorting both on
 * mobile as well as PC"): the sheet also filters by the next follow-up, the last
 * contact, when the lead came in and its source, and sorts the whole list, all
 * answered by the server.
 */

import {
  ArrowUpDown,
  CalendarDays,
  FileSpreadsheet,
  FileText,
  Globe,
  GitFork,
  History,
  Image as ImageIcon,
  Layers,
  LayoutList,
  Link2,
  MailQuestion,
  Megaphone,
  Package,
  Target,
  SlidersHorizontal,
  Tag,
  UserRound,
  X,
  MessageCircle,
  Phone,
} from "lucide-react";
import { readSourceOptions } from "./leads-client";
import {
  useEffect,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { dismissNotice, notify } from "../notice-center";
import { Button } from "../ui/kit";
import { one } from "../ui/one/one";
import { Sheet } from "../ui/sheet";
import type {
  FollowUpWhen,
  ListDue,
  ListMade,
  ListMore,
  ListMoved,
  ListSince,
  ListSort,
} from "./leads-client";
import type { Scope } from "./list-view";
import { Picker } from "../ui/picker";
import { CALL_FILTER_WORDS, STATE_WORDS } from "./permission-client";
import styles from "./leads.module.css";
import { rangeWords } from "./arrived-pick";
import { counted, many } from "./lists/lists";

export const SOURCE_FILTERS = {
  interest: "Interested in",
  catalogue: "Catalogue item",
  campaign: "Campaign",
  ad_set: "Ad set",
  ad: "Ad",
  form: "Form",
  page: "Social page",
  import_batch: "Import file",
} as const;

export type LeadFilters = {
  who: Scope;
  pipeline: string | null;
  q: string;
  /** Sort and the other filters, over the whole list. */
  more?: ListMore;
  /** One seller's leads, with who "team" (Leads part 03: "Assigned to"). */
  owner?: string | null;
};

type Pipe = { key: string; name: string };

const WHO: { key: Scope; label: string }[] = [
  { key: "team", label: "All sellers" },
  { key: "mine", label: "Mine" },
  { key: "unassigned", label: "Unassigned" },
];

export const DUE_WORDS: Record<ListDue, string> = {
  late: "Late",
  today: "Due today",
  week: "Due this week",
  none: "No next step",
};
export const WHEN_WORDS: Record<FollowUpWhen, string> = {
  today: "Today",
  overdue: "Overdue",
  upcoming: "Upcoming",
};
export const SINCE_WORDS: Record<ListSince, string> = {
  today: "Talked today",
  week: "Talked this week",
  month: "Talked this month",
  never: "Never talked",
  no_reply: "No reply yet",
};
export const MADE_WORDS: Record<ListMade, string> = {
  today: "Came in today",
  yesterday: "Came in yesterday",
  week: "Came in this week",
  month: "Came in the last 30 days",
  this_month: "Came in this month",
  last_month: "Came in last month",
  // Old leads brought in as history: in no other list (owner, 2 Nov 2026).
  history: "Old leads",
};
export const SORT_WORDS: Record<ListSort, string> = {
  // Says what the order does (Leads part 03), short enough for a 360 px
  // phone's "Sort: …" (v1.96 device polish: "Follow-up soon…" was cut).
  next_action: "Due soonest",
  last_contact: "Last contact",
  name: "Name",
  created: "Newest first",
};
/** Oldest first: the newest-first order, reversed (owner, 31 Oct 2026). */
const OLDEST = "oldest";
const SORT_CHOICES: Record<ListSort | typeof OLDEST, string> = {
  ...SORT_WORDS,
  [OLDEST]: "Oldest first",
};

/**
 * The list's sort in its head, one tap away, in place of the "N leads" line
 * (orchestrator, 3 Nov 2026, bugs 126 and 127): the list's own order first,
 * then the Filter's sort choices.
 */
export function SortPick({
  more,
  defaultLabel,
  same = null,
  onChange,
  mode,
}: {
  more: ListMore;
  /** The list's order when nothing is picked: "Newest", "Next due", "Calling order". */
  defaultLabel: string;
  /** The Filter choice that is the list's own order, listed once (as its own order). */
  same?: ListSort | null;
  onChange: (next: {
    sort: ListSort | null;
    order: "asc" | "desc" | null;
  }) => void;
  /** "inline" inside a sheet: its list opens in place. */
  mode?: "inline";
}) {
  const value = !more.sort
    ? null
    : more.sort === "created" && more.order === "asc"
      ? OLDEST
      : more.sort;
  return (
    <span data-sx-feature="leads_sort" style={{ display: "contents" }}>
      <Picker
        title="Sort"
        label="Sort:"
        mode={mode}
        value={value}
        // Over the list: a small sort mark and the order's words, no "Sort:"
        // (owner, live bench, 15 Dec 2026: "everyone knows it drops down; take
        // out Sort and the colon, compact it"). The mark keeps it from reading
        // as a filter (Redmi QA batch 8); screen readers still hear "Sort".
        display={
          mode === "inline" ? undefined : (
            <span className={styles.sortWords}>
              <ArrowUpDown size={15} strokeWidth={2.2} aria-hidden="true" />
              <span className={styles.srOnly}>Sort: </span>
              {value === null ? defaultLabel : SORT_CHOICES[value]}
            </span>
          )
        }
        all={{ label: defaultLabel }}
        sxKeys={Object.keys(SORT_CHOICES)}
        options={Object.entries(SORT_CHOICES)
          .filter(([key]) => key !== same)
          .map(([key, label]) => ({ key, label }))}
        onChange={(key) =>
          onChange(
            key === null
              ? { sort: null, order: null }
              : key === OLDEST
                ? { sort: "created", order: "asc" }
                : { sort: key as ListSort, order: null },
          )
        }
      />
    </span>
  );
}

/** The sort as its chip's words, said as a sort, never like a filter (Redmi
 *  QA batch 8, 13 Nov 2026: "By name ×" read as one). */
function sortLabel(more: ListMore): string {
  if (!more.sort) return "";
  if (more.sort === "created")
    return `Sort: ${more.order === "asc" ? "Oldest first" : "Newest first"}`;
  return `Sort: ${SORT_WORDS[more.sort]}${more.order === "desc" ? ", reversed" : ""}`;
}
/** Where leads come from, in the page's words (the lead's source key). */
export const SOURCE_WORDS: Record<string, string> = {
  meta: "Meta lead form",
  webhook: "Website form",
  sheet: "Google Sheet",
  csv: "File upload",
  manual: "Added by hand",
  referral: "Referral",
};

/** How many filters narrow the list (whose leads counts when it isn't the default;
 *  a sort doesn't narrow it). */
export function filtersOn(filters: LeadFilters, defaultWho: Scope): number {
  const more = filters.more ?? {};
  return (
    (filters.q.trim() ? 1 : 0) +
    (filters.who !== defaultWho ? 1 : 0) +
    (filters.owner && filters.who === "team" ? 1 : 0) +
    (filters.pipeline ? 1 : 0) +
    Object.keys(SOURCE_FILTERS).filter((key) => more[key as keyof ListMore])
      .length +
    (more.source ? 1 : 0) +
    (more.due ? 1 : 0) +
    (more.when && more.view !== "follow_ups" ? 1 : 0) +
    (more.contact ? 1 : 0) +
    (more.created || more.since || more.until ? 1 : 0) +
    (more.moved ? 1 : 0) +
    (more.call_permit ? 1 : 0) +
    (more.whatsapp_permit ? 1 : 0) +
    (more.test ? 1 : 0)
  );
}

/** Whether anything narrows the list, the page's own picks included: only then
 *  has Clear filters something to do. The sort, the side, the work view and
 *  its Follow-ups split are not filters. */
const narrows = (filters: LeadFilters, defaultWho: Scope): boolean =>
  filtersOn(filters, defaultWho) > 0 ||
  Object.entries(filters.more ?? {}).some(
    ([key, value]) =>
      !!value &&
      (!Array.isArray(value) || value.length > 0) &&
      !["sort", "order", "view", "side", "when"].includes(key),
  );

const MOVED_WORDS: Record<ListMoved, string> = {
  interested: "Interested",
  meetings: "Meeting booked",
  held: "Demo or meeting held",
  won: "Won",
};
const NO_TEST = "No test leads";
const movedWords = (more: ListMore) =>
  more.moved
    ? [MOVED_WORDS[more.moved], rangeWords(more.moved_from, more.moved_to)]
        .filter(Boolean)
        .join(", ")
    : null;

/** What they said to a call and to WhatsApp, in the chips' words. */
const callPermitWords = (more: ListMore) =>
  more.call_permit
    ? `Phone call: ${CALL_FILTER_WORDS[more.call_permit].toLowerCase()}`
    : null;
const whatsappPermitWords = (more: ListMore) =>
  more.whatsapp_permit
    ? `WhatsApp: ${STATE_WORDS[more.whatsapp_permit].toLowerCase()}`
    : null;

/** The sort and filters in a few words, for a saved view's name and its line. */
export function moreWords(more: ListMore | undefined): string[] {
  if (!more) return [];
  return [
    ...Object.entries(SOURCE_FILTERS)
      .filter(([key]) => more[key as keyof ListMore])
      .map(([, label]) => label),
    more.due ? DUE_WORDS[more.due] : null,
    more.contact ? SINCE_WORDS[more.contact] : null,
    more.created ? MADE_WORDS[more.created] : null,
    more.since || more.until
      ? `Came in ${rangeWords(more.since, more.until)}`
      : null,
    movedWords(more),
    callPermitWords(more),
    whatsappPermitWords(more),
    more.test ? NO_TEST : null,
    more.source ? (SOURCE_WORDS[more.source] ?? more.source) : null,
    more.sort ? sortLabel(more) : null,
  ].filter((word): word is string => !!word);
}

export function FilterChip({
  count,
  onOpen,
}: {
  count: number;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className={styles.statusChip}
      data-on={count ? "" : undefined}
      aria-haspopup="dialog"
      aria-label={count ? `Filter leads, ${count} on` : "Filter leads"}
      onClick={onOpen}
    >
      <SlidersHorizontal size={14} aria-hidden="true" />
      <span className={styles.filterWords}>Filter</span>
      {count ? (
        <span className={styles.filterCount} aria-hidden="true">
          {count}
        </span>
      ) : null}
    </button>
  );
}

/** The filters that are on, each in its chip's words and with what clearing it leaves. */
function filterChips(
  filters: LeadFilters,
  defaultWho: Scope,
  pipes: Pipe[],
  sellers: readonly Seller[] = [],
): { key: string; label: string; clear: LeadFilters }[] {
  const more = filters.more ?? {};
  const without = (key: keyof ListMore): LeadFilters => ({
    ...filters,
    more: { ...more, [key]: null, ...(key === "sort" ? { order: null } : {}) },
  });
  const chips: { key: string; label: string; clear: LeadFilters }[] = [];
  if (filters.q.trim())
    chips.push({
      key: "q",
      label: `“${filters.q.trim()}”`,
      clear: { ...filters, q: "" },
    });
  if (filters.who !== defaultWho)
    chips.push({
      key: "who",
      label: WHO.find((item) => item.key === filters.who)?.label ?? "",
      clear: { ...filters, who: defaultWho },
    });
  if (filters.owner && filters.who === "team") {
    const name = sellers.find((seller) => seller.id === filters.owner)?.name;
    chips.push({
      key: "owner",
      label: name ? `Owner: ${name.split(" ")[0]}` : "One seller",
      clear: { ...filters, owner: null },
    });
  }
  if (filters.pipeline)
    chips.push({
      key: "pipeline",
      label:
        pipes.find((item) => item.key === filters.pipeline)?.name ??
        "One pipeline",
      clear: { ...filters, pipeline: null },
    });
  if (more.due)
    chips.push({
      key: "due",
      label: DUE_WORDS[more.due],
      clear: without("due"),
    });
  // In Follow-ups the split is its own row of tabs, not a chip.
  if (more.when && more.view !== "follow_ups")
    chips.push({
      key: "when",
      label: `Follow-up ${WHEN_WORDS[more.when].toLowerCase()}`,
      clear: without("when"),
    });
  if (more.contact)
    chips.push({
      key: "contact",
      label: SINCE_WORDS[more.contact],
      clear: without("contact"),
    });
  if (more.created)
    chips.push({
      key: "created",
      label: MADE_WORDS[more.created],
      clear: without("created"),
    });
  if (more.since || more.until)
    chips.push({
      key: "range",
      label: `Came in ${rangeWords(more.since, more.until)}`,
      clear: { ...filters, more: { ...more, since: null, until: null } },
    });
  if (more.moved)
    chips.push({
      key: "moved",
      label: movedWords(more) ?? "",
      clear: {
        ...filters,
        more: { ...more, moved: null, moved_from: null, moved_to: null },
      },
    });
  if (more.call_permit)
    chips.push({
      key: "call_permit",
      label: callPermitWords(more) ?? "",
      clear: without("call_permit"),
    });
  if (more.whatsapp_permit)
    chips.push({
      key: "whatsapp_permit",
      label: whatsappPermitWords(more) ?? "",
      clear: without("whatsapp_permit"),
    });
  if (more.test)
    chips.push({ key: "test", label: NO_TEST, clear: without("test") });
  if (more.source)
    chips.push({
      key: "source",
      label: SOURCE_WORDS[more.source] ?? more.source,
      clear: without("source"),
    });
  if (more.sort)
    chips.push({
      key: "sort",
      label: sortLabel(more),
      clear: without("sort"),
    });
  for (const [key, label] of Object.entries(SOURCE_FILTERS)) {
    if (more[key as keyof ListMore])
      chips.push({ key, label, clear: without(key as keyof ListMore) });
  }
  return chips;
}

/** The filters that narrow the list, in their chips' words: an empty list says which
 *  hid the leads (robot J181, 2 Nov 2026). A sort hides nothing. */
export function filterNames(
  filters: LeadFilters,
  defaultWho: Scope,
  pipes: Pipe[] = [],
  sellers: readonly Seller[] = [],
): string[] {
  return filterChips(filters, defaultWho, pipes, sellers)
    .filter((chip) => chip.key !== "sort")
    .map((chip) => chip.label);
}

/** The filters that are on, each with its own ×, then Clear (Leads part 03). */
export function ActiveFilters({
  filters,
  defaultWho,
  pipes,
  onChange,
  sellers = [],
  onClear,
}: {
  filters: LeadFilters;
  defaultWho: Scope;
  pipes: Pipe[];
  onChange: (next: LeadFilters) => void;
  /** The sellers, for "Owner: Farah". */
  sellers?: readonly Seller[];
  /** Clears every filter at once (the sort stays). */
  onClear?: () => void;
}) {
  // The sort is not a chip: "Sort: ..." over the list already says it and
  // changes it (owner's review, 17 Nov 2026: sorting added an extra chip on
  // top that took room and broke the layout).
  const chips = filterChips(filters, defaultWho, pipes, sellers).filter(
    (chip) => chip.key !== "sort",
  );
  if (!chips.length) return null;
  return (
    <ul className={styles.activeFilters} aria-label="Filters on">
      {chips.map((chip) => (
        <li key={chip.key}>
          <button
            type="button"
            className={styles.activeFilter}
            aria-label={
              chip.key === "sort"
                ? `Back to the list's own order (${chip.label})`
                : `Remove filter ${chip.label}`
            }
            onClick={() => onChange(chip.clear)}
          >
            <span>{chip.label}</span>
            <X size={14} aria-hidden="true" />
          </button>
        </li>
      ))}
      {onClear && chips.some((chip) => chip.key !== "sort") ? (
        <li>
          <button
            type="button"
            className={styles.activeClear}
            onClick={onClear}
          >
            Clear
          </button>
        </li>
      ) : null}
    </ul>
  );
}

/** One word for "no filter" on every row of the sheet (it said All stages,
 *  Any day, Every source, Any and All, one under the other). */
const ANY = "Any";

/** One summary per question; opening it reveals one answer per 48 px row.
 * Native exclusive details keep choices in this sheet, with no stacked overlay. */
function Choices<T extends string>({
  label,
  words,
  value,
  onChange,
  sxKeys,
}: {
  /** The keys that are code constants (telemetry); others say "custom". */
  sxKeys?: readonly string[];
  label: string;
  words: Record<T, string>;
  value: T | null | undefined;
  onChange: (next: T | null) => void;
}) {
  // The one picker, opening in place inside the sheet (owner, 31 Oct 2026).
  return (
    <Picker
      mode="inline"
      title={label}
      label={label}
      value={value ?? null}
      all={{ label: ANY }}
      sxKeys={sxKeys}
      options={Object.entries<string>(words).map(([key, word]) => ({
        key,
        label: word,
      }))}
      onChange={(next) => onChange(next as T | null)}
    />
  );
}

/** Who we wrote to and have not heard from. */
function ReplyPick({
  more,
  setMore,
}: {
  more: ListMore;
  setMore: (next: ListMore) => void;
}) {
  return (
    <Choices
      label="Reply"
      words={{ no_reply: SINCE_WORDS.no_reply }}
      sxKeys={["no_reply"]}
      value={more.contact === "no_reply" ? "no_reply" : null}
      onChange={(contact) => setMore({ contact })}
    />
  );
}

/** A seller "Assigned to" can name. */
export type Seller = { id: string; name: string };

/** "Assigned to"'s key for one seller. */
const SELLER = "seller:";

export function FilterSheet({
  open,
  onClose,
  filters,
  defaultWho,
  canPickWho,
  replies = false,
  word = "lead",
  pipes,
  onApply,
  sellers = [],
  onClearAll,
  fileSources = [],
  sort,
  sortOnList = false,
  matching = null,
  layoutSlot,
  top,
  index,
  asksFirst = false,
}: {
  /** People are asked before calling here: what they said narrows the list. */
  asksFirst?: boolean;
  /** Picks drawn first in the sheet: on a phone the stage, the day the
   *  leads came in and the tag (Direct tabs, owner, 15 Dec 2026). */
  top?: ReactNode;
  /** On a phone the sheet is one index of every filter, its value beside it
   *  (Codex's "Filter index", owner, 16 Dec 2026: "sorting and filter both
   *  must work properly"): the stage, came-in and tag rows, drawn by the page. */
  index?: {
    stage: ReactNode;
    came: ReactNode;
    tag: ReactNode;
    /** A stage is picked. */
    staged?: boolean;
  };
  open: boolean;
  onClose: () => void;
  filters: LeadFilters;
  /** On a phone, the list's List | Table switch is drawn here, by the list
   *  (Leads L1: no row over the list holds it; owner, 24 Oct 2026: the table
   *  on a phone too). */
  layoutSlot?: (node: HTMLElement | null) => void;
  /** The list's sort, first in the sheet (Leads L1: no sort row over the list):
   *  its own order's words, and the choice that is that order. */
  sort?: { defaultLabel: string; same: ListSort | null };
  /** The list's own row holds the sort (Leads part 03): none in the sheet. */
  sortOnList?: boolean;
  /** The leads the filters leave, once counted: "View 5 leads". */
  matching?: number | null;
  /** The organisation's own lists, from files' Source columns (ph1-18). */
  fileSources?: readonly string[];
  defaultWho: Scope;
  /** Owners and admins pick whose leads; a seller's are always their own. */
  canPickWho: boolean;
  /** Lists beside Sales: who has not answered yet can be asked for. */
  replies?: boolean;
  /** The open list's word for one of its people. */
  word?: string;
  /** Several pipelines: one, or all of them. */
  pipes: Pipe[];
  onApply: (next: LeadFilters) => void;
  /** The sellers "Assigned to" lists, most leads first (Leads part 03: one field
   *  in place of "Whose leads" and "One seller"). */
  sellers?: readonly Seller[];
  onClearAll?: () => void;
}) {
  // A fresh sheet each opening starts from the filters on now. Stage, Came in
  // and Tag apply through the page, so the draft follows what the page has: the
  // next choice took them off again (23 Dec 2026).
  const [draft, setDraft] = useState(filters);
  const given = JSON.stringify(filters);
  const [taken, setTaken] = useState(given);
  if (taken !== given) {
    setTaken(given);
    setDraft(filters);
  }
  const [sourceOptions, setSourceOptions] = useState<
    Record<string, { value: string; label: string }[]>
  >({});
  const [sourceRetry, setSourceRetry] = useState(0);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    readSourceOptions(controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) {
          setSourceOptions(next);
          dismissNotice("lead-source-choices");
        }
      },
      () => {
        if (!controller.signal.aborted)
          notify({
            id: "lead-source-choices",
            tone: "error",
            title: "Source choices did not load",
            message: "Check your connection and try again.",
            action: {
              label: "Retry",
              run: () => setSourceRetry((value) => value + 1),
            },
          });
      },
    );
    return () => controller.abort();
  }, [open, sourceRetry]);
  const more = draft.more ?? {};
  // Every choice applies as it is made (Leads part 03): the list and its counts
  // follow at once, and the sheet's button only goes back to the list.
  const change = (next: LeadFilters) => {
    setDraft(next);
    onApply({ ...next, q: next.q.trim() });
  };
  const setMore = (next: ListMore) =>
    change({ ...draft, more: { ...more, ...next } });
  const apply = (next: LeadFilters) => {
    onApply({ ...next, q: next.q.trim() });
    onClose();
  };
  // Show as applies the sheet and closes it, so the list shows its new look
  // at once (owner, 10 Nov 2026, his OnePlus: tapping Show as "changes
  // everything below, and it's unclear what happened"). The switch is the
  // list's own, portalled here, so its click is heard in the page, once the
  // list has taken it.
  const applyNow = useRef<() => void>(() => undefined);
  useLayoutEffect(() => {
    applyNow.current = () => apply(draft);
  });
  const layoutRow = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const heard = (event: Event) => {
      if ((event.target as Element | null)?.closest?.("button"))
        window.setTimeout(() => applyNow.current(), 0);
    };
    node.addEventListener("click", heard);
    return () => node.removeEventListener("click", heard);
  }, []);
  const assigned =
    draft.who === "team"
      ? draft.owner
        ? `${SELLER}${draft.owner}`
        : null
      : draft.who;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={
        word !== "lead"
          ? `Filter ${many(word)}`
          : index
            ? "Filter leads"
            : "Filter Leads"
      }
      wide="center"
      footer={
        <div {...one(styles.filterActions)}>
          <Button
            variant="ghost"
            className={styles.filterClear}
            // On a phone it comes once there is something to clear, in room
            // that is always its own.
            data-idle={
              index && !index.staged && !narrows(draft, defaultWho)
                ? ""
                : undefined
            }
            onClick={() => {
              if (onClearAll) {
                onClearAll();
                onClose();
              } else
                apply({
                  who: defaultWho,
                  pipeline: null,
                  q: "",
                  // Clear keeps the sort: it hides nothing (Leads part 03).
                  more: more.sort
                    ? { sort: more.sort, order: more.order ?? null }
                    : {},
                });
            }}
          >
            Clear filters
          </Button>
          <Button variant="primary" onClick={onClose}>
            {matching === null
              ? `View ${many(word)}`
              : `View ${counted(matching, word)}`}
          </Button>
        </div>
      }
    >
      <form
        className={styles.filterForm}
        onSubmit={(event) => {
          event.preventDefault();
          onClose();
        }}
      >
        {index ? (
          <FilterIndex
            index={index}
            draft={draft}
            more={more}
            assigned={assigned}
            canPickWho={canPickWho}
            sellers={sellers}
            pipes={pipes}
            fileSources={fileSources}
            sourceOptions={sourceOptions}
            asksFirst={asksFirst}
            replies={replies}
            change={change}
            setMore={setMore}
          />
        ) : null}
        {index ? null : top}
        {index ? null : sort && !sortOnList ? (
          <SortPick
            more={more}
            defaultLabel={sort.defaultLabel}
            same={sort.same}
            mode="inline"
            onChange={(next) => setMore(next)}
          />
        ) : null}
        {index ? null : layoutSlot ? (
          <div className={styles.sheetLayout} ref={layoutRow}>
            <span>Show as</span>
            <span ref={layoutSlot} />
          </div>
        ) : null}
        {index ? null : (
          <>
            {/* Pipeline first: for a team with several, the choice that matters most
            (orchestrator, 25 Oct 2026); then who the leads are assigned to. */}
            {pipes.length > 1 ? (
              <Choices
                label="Pipeline"
                words={Object.fromEntries(
                  pipes.map((pipe) => [pipe.key, pipe.name]),
                )}
                value={draft.pipeline}
                onChange={(pipeline) => change({ ...draft, pipeline })}
              />
            ) : null}
            {canPickWho ? (
              <Choices
                label="Assigned to"
                words={{
                  mine: "Mine",
                  ...Object.fromEntries(
                    sellers.map((seller) => [
                      `${SELLER}${seller.id}`,
                      seller.name,
                    ]),
                  ),
                  unassigned: "Unassigned",
                }}
                value={assigned}
                onChange={(key) =>
                  change(
                    key?.startsWith(SELLER)
                      ? {
                          ...draft,
                          who: "team",
                          owner: key.slice(SELLER.length),
                        }
                      : {
                          ...draft,
                          who: (key as Scope | null) ?? "team",
                          owner: null,
                        },
                  )
                }
              />
            ) : null}
            {/* Dipak's handoff (31 Oct 2026, items 50-52): source, date and
            follow-up; search is on the page. */}
            <Choices
              label="Lead source"
              words={{
                ...SOURCE_WORDS,
                ...Object.fromEntries(fileSources.map((name) => [name, name])),
              }}
              value={more.source}
              onChange={(source) => setMore({ source })}
            />
            {(Object.keys(SOURCE_FILTERS) as SourceKey[]).map((key) => (
              <SourcePick
                key={key}
                field={key}
                more={more}
                options={sourceOptions[key]}
                setMore={setMore}
              />
            ))}
            <Choices
              label="Date"
              words={MADE_WORDS}
              sxKeys={Object.keys(MADE_WORDS)}
              value={more.created}
              onChange={(created) =>
                // Old leads are in no To Call or Follow-ups list: they open in All Leads,
                // so the tabs never read "To Call 0" over them (orchestrator, 3 Nov 2026).
                setMore(
                  created === "history"
                    ? { created, view: "all", when: null }
                    : { created },
                )
              }
            />
            <Choices
              label="Follow-up"
              words={WHEN_WORDS}
              value={more.when}
              onChange={(when) => setMore({ when, due: null })}
            />
            {asksFirst || more.call_permit ? (
              <CallPermitPick more={more} setMore={setMore} />
            ) : null}
            {asksFirst || more.whatsapp_permit ? (
              <WhatsAppPermitPick more={more} setMore={setMore} />
            ) : null}
            {replies ? <ReplyPick more={more} setMore={setMore} /> : null}
            {/* One sort: the list's own (its row, or first in the sheet) when the
            list gives it (Leads L1, part 03); this row only where it doesn't
            (Redmi QA F1, 10 Nov 2026: "Sort: Next due" at the top and "Sort by
            Any" at the foot). */}
            {sort || sortOnList ? null : (
              <Choices
                label="Sort by"
                words={SORT_CHOICES}
                value={
                  more.sort === "created" && more.order === "asc"
                    ? OLDEST
                    : more.sort
                }
                onChange={(sort) =>
                  setMore(
                    sort === OLDEST
                      ? { sort: "created", order: "asc" }
                      : { sort, order: null },
                  )
                }
              />
            )}
          </>
        )}
      </form>
    </Sheet>
  );
}

/** The Meta form's own fields, shown under Lead source once Meta is picked. */
const META_FIELDS = [
  ["campaign", Megaphone],
  ["ad_set", Layers],
  ["ad", ImageIcon],
  ["form", FileText],
  ["page", Globe],
] as const;
type SourceKey = keyof typeof SOURCE_FILTERS;

/** A source's own detail (its campaign, its form, what they want) as one row,
 *  in the phone's index and in a computer's sheet. One that is on but no longer
 *  listed still says so. */
function SourcePick({
  field,
  more,
  options = [],
  setMore,
}: {
  field: SourceKey;
  more: ListMore;
  options?: { value: string; label: string }[];
  setMore: (next: ListMore) => void;
}) {
  const chosen = more[field] ?? null;
  return (
    <Picker
      mode="inline"
      title={SOURCE_FILTERS[field]}
      label={SOURCE_FILTERS[field]}
      value={chosen}
      all={{ label: ANY }}
      options={[
        ...(chosen && !options.some((item) => item.value === chosen)
          ? [
              {
                key: chosen,
                label: `Selected ${SOURCE_FILTERS[field].toLowerCase()}`,
              },
            ]
          : []),
        ...options.map((item) => ({ key: item.value, label: item.label })),
      ]}
      onChange={(next) => setMore({ [field]: next })}
    />
  );
}

type PermitPick = { more: ListMore; setMore: (next: ListMore) => void };

const CallPermitPick = ({ more, setMore }: PermitPick) => (
  <Choices
    label="Phone call"
    words={CALL_FILTER_WORDS}
    sxKeys={Object.keys(CALL_FILTER_WORDS)}
    value={more.call_permit}
    onChange={(call_permit) => setMore({ call_permit })}
  />
);

const WhatsAppPermitPick = ({ more, setMore }: PermitPick) => (
  <Choices
    label="WhatsApp"
    words={STATE_WORDS}
    sxKeys={Object.keys(STATE_WORDS)}
    value={more.whatsapp_permit}
    onChange={(whatsapp_permit) => setMore({ whatsapp_permit })}
  />
);

/** One row of the index: its mark, then the picker (label, value, chevron). */
function IndexRow({
  icon,
  nested = false,
  children,
}: {
  icon: ReactNode;
  nested?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={styles.indexRow} data-nested={nested ? "" : undefined}>
      <span className={styles.indexIcon} aria-hidden="true">
        {icon}
      </span>
      {children}
    </div>
  );
}

/**
 * The phone's Filter sheet as one index (Codex's "Filter index", chosen for
 * the owner, 16 Dec 2026): Essentials (stage, came in, assigned to, source and
 * the source's own details) and Lead details (follow-up, tag, catalogue,
 * pipeline), every row its mark, its name and what is on, opening in place.
 * Meta's campaign, ad and form only show once Meta is the source, and a file
 * only for File upload; picking another source drops them, so no hidden
 * filter stays on.
 */
function FilterIndex({
  index,
  draft,
  more,
  assigned,
  canPickWho,
  sellers,
  pipes,
  fileSources,
  sourceOptions,
  asksFirst,
  replies,
  change,
  setMore,
}: {
  asksFirst: boolean;
  replies: boolean;
  index: { stage: ReactNode; came: ReactNode; tag: ReactNode };
  draft: LeadFilters;
  more: ListMore;
  assigned: string | null;
  canPickWho: boolean;
  sellers: readonly Seller[];
  pipes: Pipe[];
  fileSources: readonly string[];
  sourceOptions: Record<string, { value: string; label: string }[]>;
  change: (next: LeadFilters) => void;
  setMore: (next: ListMore) => void;
}) {
  const metaOn =
    more.source === "meta" || META_FIELDS.some(([key]) => !!more[key]);
  const fileOn = more.source === "csv" || !!more.import_batch;
  const sourcePick = (key: SourceKey) => (
    <SourcePick
      field={key}
      more={more}
      options={sourceOptions[key]}
      setMore={setMore}
    />
  );
  return (
    <div {...one(styles.filterIndex)} data-sx-feature="leads_filter_index">
      <h3 className={styles.indexHead}>Essentials</h3>
      <div className={styles.indexGroup}>
        <IndexRow icon={<Layers />}>{index.stage}</IndexRow>
        <IndexRow icon={<CalendarDays />}>{index.came}</IndexRow>
        {canPickWho ? (
          <IndexRow icon={<UserRound />}>
            <Choices
              label="Assigned to"
              words={{
                mine: "Mine",
                ...Object.fromEntries(
                  sellers.map((seller) => [
                    `${SELLER}${seller.id}`,
                    seller.name,
                  ]),
                ),
                unassigned: "Unassigned",
              }}
              value={assigned}
              sxKeys={["mine", "unassigned"]}
              onChange={(key) =>
                change(
                  key?.startsWith(SELLER)
                    ? { ...draft, who: "team", owner: key.slice(SELLER.length) }
                    : {
                        ...draft,
                        who: (key as Scope | null) ?? "team",
                        owner: null,
                      },
                )
              }
            />
          </IndexRow>
        ) : null}
        <IndexRow icon={<Link2 />}>
          <Choices
            label="Source"
            words={{
              ...SOURCE_WORDS,
              ...Object.fromEntries(fileSources.map((name) => [name, name])),
            }}
            value={more.source}
            sxKeys={Object.keys(SOURCE_WORDS)}
            onChange={(source) =>
              setMore({
                source,
                ...(source === "meta"
                  ? {}
                  : Object.fromEntries(
                      META_FIELDS.map(([key]) => [key, null]),
                    )),
                ...(source === "csv" ? {} : { import_batch: null }),
              })
            }
          />
        </IndexRow>
        {metaOn
          ? META_FIELDS.map(([key, Icon]) => (
              <IndexRow key={key} icon={<Icon />} nested>
                {sourcePick(key)}
              </IndexRow>
            ))
          : null}
        {fileOn ? (
          <IndexRow icon={<FileSpreadsheet />} nested>
            {sourcePick("import_batch")}
          </IndexRow>
        ) : null}
      </div>
      <h3 className={styles.indexHead}>Lead details</h3>
      <div className={styles.indexGroup}>
        <IndexRow icon={<History />}>
          <Choices
            label="Follow-up"
            words={WHEN_WORDS}
            sxKeys={Object.keys(WHEN_WORDS)}
            value={more.when}
            onChange={(when) => setMore({ when, due: null })}
          />
        </IndexRow>
        {asksFirst || more.call_permit ? (
          <IndexRow icon={<Phone />}>
            <CallPermitPick more={more} setMore={setMore} />
          </IndexRow>
        ) : null}
        {asksFirst || more.whatsapp_permit ? (
          <IndexRow icon={<MessageCircle />}>
            <WhatsAppPermitPick more={more} setMore={setMore} />
          </IndexRow>
        ) : null}
        {replies ? (
          <IndexRow icon={<MailQuestion />}>
            <ReplyPick more={more} setMore={setMore} />
          </IndexRow>
        ) : null}
        <IndexRow icon={<Tag />}>{index.tag}</IndexRow>
        <IndexRow icon={<Target />}>{sourcePick("interest")}</IndexRow>
        <IndexRow icon={<Package />}>{sourcePick("catalogue")}</IndexRow>
        {pipes.length > 1 ? (
          <IndexRow icon={<GitFork />}>
            <Choices
              label="Pipeline"
              words={Object.fromEntries(
                pipes.map((pipe) => [pipe.key, pipe.name]),
              )}
              value={draft.pipeline}
              onChange={(pipeline) => change({ ...draft, pipeline })}
            />
          </IndexRow>
        ) : null}
      </div>
    </div>
  );
}

/** The sort choices as the Sort & view sheet lists them, newest first. */
const SORT_ROWS = [
  ["created", "Newest first"],
  [OLDEST, "Oldest first"],
  ["next_action", "Due soonest"],
  ["last_contact", "Last contact"],
  ["name", "Name"],
] as const;

/**
 * Sort & view, the phone's second button beside Filters (owner, 16 Dec 2026:
 * "the two icons do nothing useful; sorted-by and filter both must work").
 * Filters changes which leads show; this changes only their order and the
 * List | Table look. The order applies as it is tapped; Done goes back.
 */
export function SortViewSheet({
  open,
  onClose,
  more,
  onChange,
  layoutSlot,
}: {
  open: boolean;
  onClose: () => void;
  more: ListMore;
  onChange: (next: {
    sort: ListSort | null;
    order: "asc" | "desc" | null;
  }) => void;
  /** The list's own List | Table switch is drawn here, by the list. */
  layoutSlot?: (node: HTMLElement | null) => void;
}) {
  const value =
    !more.sort || (more.sort === "created" && more.order !== "asc")
      ? "created"
      : more.sort === "created"
        ? OLDEST
        : more.sort;
  // The look changes as it is tapped: the sheet closes so the list shows it
  // (owner, 10 Nov 2026: "it's unclear what happened").
  const closeNow = useRef(onClose);
  useLayoutEffect(() => {
    closeNow.current = onClose;
  });
  const layoutRow = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const heard = (event: Event) => {
      if ((event.target as Element | null)?.closest?.("button"))
        window.setTimeout(() => closeNow.current(), 0);
    };
    node.addEventListener("click", heard);
    return () => node.removeEventListener("click", heard);
  }, []);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Sort & view"
      wide="center"
      footer={
        <div {...one(styles.filterActions)}>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </div>
      }
    >
      <div {...one(styles.filterIndex)} data-sx-feature="leads_sortview">
        <h3 className={styles.indexHead}>Sort by</h3>
        <div
          className={styles.indexGroup}
          role="radiogroup"
          aria-label="Sort by"
        >
          {SORT_ROWS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={value === key}
              className={styles.sortRow}
              data-sx-value={key}
              onClick={() =>
                onChange(
                  key === "created"
                    ? { sort: null, order: null }
                    : key === OLDEST
                      ? { sort: "created", order: "asc" }
                      : { sort: key, order: null },
                )
              }
            >
              <span className={styles.sortRadio} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
        {layoutSlot ? (
          <div className={styles.sortView}>
            <h3>
              <LayoutList size={20} strokeWidth={1.75} aria-hidden="true" />
              Show as
            </h3>
            <div className={styles.sortLayout} ref={layoutRow}>
              <span ref={layoutSlot} />
            </div>
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}
