"use client";

/**
 * How sales are going, as tiles (owner Home v3, 28 Oct 2026: "B's tiles"; the
 * owner's #54 asked for cards and widgets, every pixel used). Won and
 * Interested carry the period's days as small bars; New leads its first-call
 * time; Connected a share ring. Every tile opens its detail: the days in full,
 * who did it, and the leads behind it. The numbers mean what they meant in the
 * list before (leads-client Outcomes); nothing is estimated.
 */

import {
  ArrowDownRight,
  ArrowUpRight,
  ChevronRight,
  Clock,
  Heart,
  Minus,
  Phone,
  Plus,
  Target,
  Timer,
  Trophy,
  UserX,
} from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import type {
  DayOutcome,
  Outcomes,
  Performance,
  Period,
  SellerOutcome,
} from "../leads/leads-client";
import { Avatar, Segmented } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { countedTo } from "./metric-pager";
import { OutcomesSkeleton } from "./sales-home-skeleton";
import styles from "./outcome-tiles.module.css";

export const PERIODS: { key: "1" | "7" | "30"; label: string }[] = [
  { key: "1", label: "Today" },
  { key: "7", label: "7 days" },
  { key: "30", label: "30 days" },
];

/** A share; under 10 % with one decimal, so 2 of 729 reads 0.3 %, never 0 %. */
const percent = (part: number, whole: number) => {
  if (!whole) return "–";
  const share = (part / whole) * 100;
  return share > 0 && share < 10
    ? `${share.toFixed(1)}%`
    : `${Math.round(share)}%`;
};

export function minutesWords(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 6) / 10;
  return hours < 24 ? `${hours} h` : `${Math.round(hours / 24)} days`;
}

/** The tile's own window: "Today", "Last 7 days", "Last 30 days". */
export const windowWords = (period: Period) =>
  period === 1 ? "Today" : `Last ${period} days`;

/** "the previous 7 days", or "yesterday" for today. */
export const beforeWords = (period: Period) =>
  period === 1 ? "all of yesterday" : `the previous ${period} days`;

const reduced = () =>
  typeof window.matchMedia !== "function" ||
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Counts from the last number shown to the real one; instant under reduced motion. */
function useCountUp(value: number): number {
  // Drawn once data is in, in the browser: it starts from 0 unless motion is reduced.
  const [shown, setShown] = useState(() =>
    typeof window === "undefined" || reduced() ? value : 0,
  );
  const from = useRef(shown);
  useEffect(() => {
    let frame = 0;
    const start = from.current;
    if (reduced() || start === value) {
      frame = requestAnimationFrame(() => setShown(value));
      from.current = value;
      return () => cancelAnimationFrame(frame);
    }
    const began = performance.now();
    const tick = (now: number) => {
      const next = countedTo(start, value, now - began, 600);
      setShown(next);
      from.current = next;
      if (now - began < 600) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return shown;
}

function Count({ value }: { value: number }) {
  return <>{useCountUp(value)}</>;
}

/** The change against the period before, in counts: "2 more", "1 fewer". */
export function changeWords(value: number, previous: number): string {
  const diff = value - previous;
  if (diff === 0) return "Same as before";
  return diff > 0 ? `${diff} more` : `${-diff} fewer`;
}

function Change({
  value,
  previous,
  before = true,
  unit,
  neutral = false,
}: {
  value: number;
  previous: number;
  /** "than before" after it; off where the period is named next to it. */
  before?: boolean;
  /** The change as a signed count with this unit ("+2 won"), piece 06. */
  unit?: string;
  /** A count beside a rate: no good or bad colour. */
  neutral?: boolean;
}) {
  const diff = value - previous;
  const Icon = diff > 0 ? ArrowUpRight : diff < 0 ? ArrowDownRight : Minus;
  // On a narrow tile at large text the word steps aside and the chip hugs
  // "↗ +7" (Dipak's phone, 17 Dec 2026: "+7 connected" broke onto a second
  // line under the + button). Measured, so it comes back when there is room.
  const chip = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = chip.current;
    const foot = node?.parentElement;
    if (!node || !foot || typeof ResizeObserver === "undefined") return;
    let full = 0;
    const fit = () => {
      if (!node.querySelector("[data-unit]")) return;
      const short = "short" in node.dataset;
      if (!short) full = node.scrollWidth;
      const tooWide = full > foot.clientWidth;
      if (tooWide === short) return;
      if (tooWide) node.dataset.short = "";
      else delete node.dataset.short;
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(foot);
    void document.fonts?.ready.then(() => {
      delete node.dataset.short;
      fit();
    });
    return () => watch.disconnect();
  }, [unit, diff]);
  return (
    <span
      ref={chip}
      className={styles.change}
      data-trend={neutral || !diff ? "flat" : diff > 0 ? "up" : "down"}
    >
      <Icon size={13} aria-hidden="true" />
      {/* More than what? The period before, as the line above says (QA, 31 Oct). */}
      {unit ? (
        diff ? (
          <>
            {`${diff > 0 ? "+" : "−"}${Math.abs(diff)}`}
            {/* On a narrow tile the word steps aside and the count stays on
                one line (Dipak's phone, 17 Dec 2026: "+7 connected" broke
                under the + button). Screen readers still hear it. */}{" "}
            <span className={styles.changeUnit} data-unit="">
              {unit}
            </span>
          </>
        ) : (
          "No change"
        )
      ) : (
        `${changeWords(value, previous)}${diff && before ? " than before" : ""}`
      )}
    </span>
  );
}

const dayLabel = (iso: string, long = false) =>
  new Date(`${iso}T12:00:00+05:30`).toLocaleDateString("en-IN", {
    weekday: "short",
    ...(long ? { day: "numeric", month: "short" } : {}),
    timeZone: "Asia/Kolkata",
  });

/**
 * The period's days, oldest first. Seven bars for a week (a phone shows seven
 * at most); a line for 30 days; nothing for one day.
 */
function DayChart({
  days,
  pick,
  label,
  large = false,
}: {
  days: readonly DayOutcome[];
  pick: (day: DayOutcome) => number;
  label: string;
  large?: boolean;
}) {
  if (days.length < 2) return null;
  const values = days.map(pick);
  // A period of nothing draws no row of zeros on its tile: its 0 and its words
  // say so (owner, 10 Nov 2026, item 10: with no data it looked "as if no work
  // was ever done on it"). The tile's detail keeps every day.
  if (!large && values.every((value) => value === 0)) return null;
  const most = Math.max(1, ...values);
  const summary = `${label} by day: ${days.map((day, index) => `${dayLabel(day.day, true)} ${values[index]}`).join(", ")}`;
  if (days.length <= 7)
    return (
      <span className={styles.chart} data-large={large || undefined}>
        <span className={styles.bars} role="img" aria-label={summary}>
          {values.map((value, index) => (
            <span key={days[index].day} className={styles.barSlot}>
              {/* Each day's number on its bar (skill rule 13: label the values). */}
              <small>{value}</small>
              <span
                className={styles.bar}
                data-zero={value === 0 || undefined}
                style={{
                  height: value ? `${(value / most) * 100}%` : undefined,
                }}
              />
            </span>
          ))}
        </span>
        <span className={styles.axis} aria-hidden="true">
          {large ? (
            days.map((day) => <span key={day.day}>{dayLabel(day.day)}</span>)
          ) : (
            <>
              <span>{dayLabel(days[0].day)}</span>
              <span>{dayLabel(days[days.length - 1].day)}</span>
            </>
          )}
        </span>
      </span>
    );
  const width = 100;
  const height = 32;
  const points = values
    .map(
      (value, index) =>
        `${((index / (values.length - 1)) * width).toFixed(2)},${(height - (value / most) * (height - 2) - 1).toFixed(2)}`,
    )
    .join(" ");
  return (
    <span className={styles.chart} data-large={large || undefined}>
      <svg
        className={styles.line}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={summary}
      >
        <polyline points={points} vectorEffect="non-scaling-stroke" />
      </svg>
      <span className={styles.axis} aria-hidden="true">
        <span>{dayLabel(days[0].day, true)}</span>
        <span>{dayLabel(days[days.length - 1].day, true)}</span>
      </span>
    </span>
  );
}

/** The four tiles and their line while they load, at their own height. */
function WavesSkeleton({ count }: { count: number }) {
  return (
    <>
      <p className={styles.window} aria-hidden="true">
        &nbsp;
      </p>
      <div
        className={styles.waves}
        role="status"
        aria-busy="true"
        aria-label="Loading sales"
      >
        {Array.from({ length: count }, (_, index) => (
          <span key={index} className={styles.waveGhost} />
        ))}
      </div>
    </>
  );
}

/** A number's days as one soft wave along the foot of its tile. */
function DayWave({ values }: { values: readonly number[] }) {
  const paint = useId();
  const days = values.length > 1 ? values : [0, 0];
  const most = Math.max(1, ...days);
  const at = (index: number) => [
    (index / (days.length - 1)) * 160,
    36 - (days[index]! / most) * 30,
  ];
  const line = days
    .map((_, index) => {
      const [x, y] = at(index) as [number, number];
      if (!index) return `M${x} ${y}`;
      const [was, from] = at(index - 1) as [number, number];
      const bend = (was + x) / 2;
      return `C${bend} ${from} ${bend} ${y} ${x} ${y}`;
    })
    .join("");
  return (
    <svg
      className={styles.dayWave}
      viewBox="0 0 160 40"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={paint} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" />
          <stop offset="1" data-deep="" />
        </linearGradient>
      </defs>
      <path d={`${line}V40H0Z`} fill={`url(#${paint})`} />
      <path d={line} data-crest="" />
    </svg>
  );
}

/** What a tile reads: the period's report. */
export type TileData = {
  now: Outcomes;
  before: Outcomes;
  days: readonly DayOutcome[];
  sellers: readonly SellerOutcome[];
  /** Open leads by stage, right now. */
  pipeline: Record<string, number>;
  period: Period;
  words?: PeriodWords;
};

/** A month's own words where the period is one: "October" and "September". */
export type PeriodWords = { window: string; before: string };

/**
 * One tile, as configuration (orchestrator, 28 Oct 2026: the set must switch
 * between the owner's outcomes and an operations-first set without layout
 * work). A tile without `compare` is a right-now count, not the period's.
 */
export type TileSpec = {
  label: string;
  tone: "good" | "violet" | "teal" | "slate" | "warn";
  /** The figure. */
  shown: (data: TileData) => ReactNode;
  /** The same figure for the period before, for the change. */
  compare?: (outcomes: Outcomes) => number;
  note: (data: TileData) => string;
  /** The days as small bars on the tile (the detail draws them whenever `day` is set). */
  bars?: boolean;
  /** A share ring beside the figure: [part, whole]. */
  ring?: (data: TileData) => [number, number];
  day?: (day: DayOutcome) => number;
  /** Who did it, for the detail, highest first. */
  seller?: (seller: SellerOutcome) => number;
  sellerWords?: (seller: SellerOutcome) => string;
  link: { href: string; label: string };
  explain: string;
};

const count = (value: number) => <Count value={value} />;

/** Each tile's change says its own unit (piece 06): "+2 won", "−1 interested". */
const UNITS: Partial<Record<string, string>> = {
  won: "won",
  interested: "interested",
  new_leads: "new",
  connected: "connected",
};

export const TILES = {
  won: {
    label: "Won",
    tone: "good",
    shown: ({ now }) => count(now.won),
    compare: (outcomes) => outcomes.won,
    note: ({ now }) =>
      now.leads_called
        ? `${percent(now.won, now.leads_called)} of ${now.leads_called} leads called`
        : "No leads called yet",
    bars: true,
    day: (day) => day.won,
    seller: (seller) => seller.won,
    sellerWords: (seller) => `${seller.won} won`,
    link: { href: "/leads?tab=all&stage=won", label: "See won leads" },
    explain: "Different leads moved to a won stage.",
  },
  interested: {
    label: "Interested",
    tone: "violet",
    shown: ({ now }) => count(now.interested),
    compare: (outcomes) => outcomes.interested,
    note: ({ now }) =>
      now.leads_called
        ? `${percent(now.interested, now.leads_called)} of ${now.leads_called} leads called`
        : "No leads called yet",
    bars: true,
    day: (day) => day.interested,
    seller: (seller) => seller.interested,
    sellerWords: (seller) => `${seller.interested} interested`,
    link: {
      href: "/leads?tab=all&stage=interested",
      label: "See interested leads",
    },
    explain: "Different leads moved to an interested or a won stage.",
  },
  new_leads: {
    label: "New leads",
    tone: "teal",
    shown: ({ now }) => count(now.new_leads),
    compare: (outcomes) => outcomes.new_leads,
    note: ({ now }) =>
      now.first_call_minutes !== null
        ? `First call in ${minutesWords(now.first_call_minutes)}`
        : now.new_leads
          ? "None called yet"
          : "None came in",
    day: (day) => day.new_leads,
    link: { href: "/leads?tab=all&stage=new", label: "See new leads" },
    explain:
      "Leads that came in. First call is the middle time from a lead arriving to its first call.",
  },
  connected: {
    label: "Connected",
    tone: "slate",
    shown: ({ now }) =>
      now.calls ? (
        <>
          <Count value={Math.round((now.connected / now.calls) * 100)} />%
        </>
      ) : (
        "–"
      ),
    compare: (outcomes) => outcomes.connected,
    note: ({ now }) =>
      `${now.connected} of ${now.calls} ${now.calls === 1 ? "call" : "calls"}`,
    ring: ({ now }) => [now.connected, now.calls],
    day: (day) => day.connected,
    seller: (seller) => seller.connected,
    sellerWords: (seller) =>
      `${seller.connected} of ${seller.calls} ${seller.calls === 1 ? "call" : "calls"}`,
    link: { href: "/analysis/calls", label: "See calls" },
    explain: "Calls that got through, of all calls the team made.",
  },
  // Operations first (Dipak's brief, 28 Oct 2026): shown only when a set names them.
  untouched: {
    label: "Not yet contacted",
    tone: "teal",
    shown: ({ pipeline }) => count(pipeline.new ?? 0),
    note: () => "Open leads with no call yet",
    link: { href: "/leads?tab=all&stage=new", label: "See them" },
    explain:
      "Open leads still in the new stage, right now, whatever the period.",
  },
  first_call: {
    label: "First call",
    tone: "slate",
    shown: ({ now }) =>
      now.first_call_minutes !== null
        ? minutesWords(now.first_call_minutes)
        : "–",
    note: ({ before, period }) =>
      before.first_call_minutes !== null
        ? `${minutesWords(before.first_call_minutes)} ${period === 1 ? "yesterday" : "the period before"}`
        : "Middle time to the first call",
    link: { href: "/leads?tab=all&stage=new", label: "See new leads" },
    explain: "The middle time from a lead arriving to its first call.",
  },
  calls: {
    label: "Calls made",
    tone: "teal",
    shown: ({ now }) => count(now.calls),
    compare: (outcomes) => outcomes.calls,
    note: ({ now }) => `${now.connected} connected`,
    bars: true,
    day: (day) => day.calls,
    seller: (seller) => seller.calls,
    sellerWords: (seller) =>
      `${seller.calls} ${seller.calls === 1 ? "call" : "calls"}`,
    link: { href: "/analysis/calls", label: "See calls" },
    explain: "Calls the team made, counted the way My day counts them.",
  },
  late: {
    label: "Overdue",
    tone: "warn",
    shown: ({ sellers }) =>
      count(sellers.reduce((sum, seller) => sum + seller.late, 0)),
    note: () => "Calls more than an hour late",
    seller: (seller) => seller.late,
    sellerWords: (seller) => `${seller.late} late`,
    link: { href: "/leads?tab=all&due=late", label: "See late leads" },
    explain: "Open leads whose next call is more than an hour late, right now.",
  },
} satisfies Record<string, TileSpec>;

export type TileKey = keyof typeof TILES;

/** Which tiles Home shows, in order. */
/** Each tile's icon and colour on Home (owner's chosen lower Home, 07, 14 Nov
 *  2026): Won green, Interested violet, New leads orange, Connected blue,
 *  so no two side by side share a colour (owner, 15 Nov 2026). */
const TILE_LOOK: Record<
  TileKey,
  {
    icon: typeof Trophy;
    tone: "emerald" | "violet" | "orange" | "rose" | "sky";
  }
> = {
  won: { icon: Trophy, tone: "emerald" },
  interested: { icon: Heart, tone: "violet" },
  new_leads: { icon: Plus, tone: "orange" },
  connected: { icon: Target, tone: "sky" },
  untouched: { icon: UserX, tone: "rose" },
  first_call: { icon: Timer, tone: "violet" },
  calls: { icon: Phone, tone: "emerald" },
  late: { icon: Clock, tone: "orange" },
};

export const TILE_SETS = {
  /** The owner's choice, 28 Oct 2026: outcomes first (B). */
  outcomes: ["won", "interested", "new_leads", "connected"],
  /** Operations first (Dipak's brief): not shown until chosen. */
  operations: ["new_leads", "untouched", "first_call", "calls", "late"],
  /** Home's second figures, in the sideways slider (owner, 28 Oct 2026). */
  slider: ["won", "interested", "connected", "calls", "new_leads"],
} as const satisfies Record<string, readonly TileKey[]>;

/**
 * The period switch and the outcome tiles. `performance` is the period's
 * report (null while it loads); `failed` when it didn't load.
 */
export function OutcomeTiles({
  period,
  onPeriod,
  performance,
  failed,
  tiles = TILE_SETS.outcomes,
  layout = "grid",
  shape,
  words,
  links,
}: {
  period: Period;
  /** Where the period is a month: how it and the one before are named. */
  words?: PeriodWords;
  /** The lists that hold exactly what a tile counts, where the page knows its
   *  days. */
  links?: Partial<Record<TileKey, string>>;
  /** Left out where the page has its own period switch (Growth). */
  onPeriod?: (next: Period) => void;
  performance: Performance | null;
  failed: boolean;
  /** Which tiles, in order (TILE_SETS). */
  tiles?: readonly TileKey[];
  /** "slider": one sideways row of small cards, no note lines (Home, #71). */
  /** "waves": two by two, each number on the wave of its days (Growth on a
   *  phone; owner, 18 Dec 2026). */
  layout?: "grid" | "slider" | "waves";
  /** The days drawn behind the numbers; the period's own when left out. */
  shape?: readonly DayOutcome[];
}) {
  const [open, setOpen] = useState<TileKey | null>(null);
  const data: TileData | null =
    performance?.current && performance.previous
      ? {
          now: performance.current,
          before: performance.previous,
          days: performance.daily ?? [],
          sellers: performance.sellers,
          pipeline: performance.pipeline,
          period,
          words,
        }
      : null;
  const opened: TileSpec | undefined = open ? TILES[open] : undefined;
  const named = words?.window ?? windowWords(period);
  const compareTo = words?.before ?? beforeWords(period);
  const compared = tiles.some((key) => "compare" in TILES[key]);
  return (
    <>
      {onPeriod ? (
        <div className={styles.periods}>
          <Segmented
            data-sx-feature="home_outcome_tiles_period"
            telemetryValues={{ "1": "days_1", "7": "days_7", "30": "days_30" }}
            label="Period"
            value={String(period) as "1" | "7" | "30"}
            onChange={(next) => onPeriod(Number(next) as Period)}
            items={PERIODS}
          />
        </div>
      ) : null}
      {/* The window and what it is compared with, said once above the
          tiles (07_Sales_Period). */}
      {data && compared ? (
        <p className={styles.window}>
          {layout === "waves"
            ? `${named} vs ${compareTo}`
            : `${named} · All leads · vs ${compareTo}`}
        </p>
      ) : null}
      {data && layout === "waves" ? (
        <div className={styles.waves}>
          {tiles.map((key) => {
            const tile: TileSpec = TILES[key];
            const now = tile.compare?.(data.now) ?? 0;
            const before = tile.compare?.(data.before) ?? 0;
            const Icon = TILE_LOOK[key].icon;
            return (
              <button
                key={key}
                data-sx-feature="home_outcome_tiles_waves"
                type="button"
                aria-haspopup="dialog"
                data-look={TILE_LOOK[key].tone}
                onClick={() => setOpen(key)}
              >
                <span className={styles.waveName}>
                  <Icon size={18} strokeWidth={2} aria-hidden="true" />
                  {tile.label}
                </span>
                <span className={styles.waveFigure}>
                  <strong>{now.toLocaleString("en-IN")}</strong>
                  <Change value={now} previous={before} before={false} />
                </span>
                <DayWave
                  values={tile.day ? (shape ?? data.days).map(tile.day) : []}
                />
              </button>
            );
          })}
        </div>
      ) : data ? (
        <div
          className={layout === "slider" ? styles.slider : styles.tiles}
          data-layout={layout}
        >
          {tiles.map((key) => {
            const tile: TileSpec = TILES[key];
            const Icon = TILE_LOOK[key].icon;
            return (
              <button
                data-sx-feature="home_outcome_tiles_slider"
                key={key}
                type="button"
                className={styles.tile}
                data-tile={key}
                data-tone={tile.tone}
                data-look={TILE_LOOK[key].tone}
                aria-haspopup="dialog"
                onClick={() => setOpen(key)}
              >
                <span className={styles.label}>
                  <span className={styles.tileIcon} aria-hidden="true">
                    <Icon size={16} strokeWidth={2} />
                  </span>
                  {tile.label}
                </span>
                <strong className={styles.value}>{tile.shown(data)}</strong>
                {layout === "slider" ? null : (
                  <span className={styles.note}>
                    {/* The window, said on the tile (ph1-20, 1 Nov 2026:
                        "Connected 86%" read as today's beside today's 0). */}
                    <span>{tile.note(data)}</span>
                  </span>
                )}
                <span className={styles.tileFoot}>
                  {tile.compare ? (
                    <Change
                      value={tile.compare(data.now)}
                      previous={tile.compare(data.before)}
                      unit={UNITS[key]}
                      neutral={key === "connected"}
                    />
                  ) : (
                    <span className={styles.change} data-trend="flat">
                      Right now
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      ) : failed ? (
        <p className={styles.quiet} role="status">
          Sales numbers didn&apos;t load. Pull down or come back in a moment.
        </p>
      ) : layout === "waves" ? (
        <WavesSkeleton count={tiles.length} />
      ) : (
        <OutcomesSkeleton />
      )}
      <Sheet
        data-sx-feature="home_outcomes_detail_sheet"
        open={opened !== undefined}
        onClose={() => setOpen(null)}
        title={opened?.label ?? "Outcome"}
        description={
          words
            ? words.window
            : period === 1
              ? "Today"
              : `The last ${period} days, India time`
        }
        footer={
          opened ? (
            <Link
              data-sx-feature="home_outcomes_detail_open"
              className={styles.sheetAction}
              href={(open && links?.[open]) || opened.link.href}
            >
              {opened.link.label}
              <ChevronRight size={16} aria-hidden="true" />
            </Link>
          ) : null
        }
      >
        {opened && data ? <TileDetail tile={opened} data={data} /> : null}
      </Sheet>
    </>
  );
}

function TileDetail({ tile, data }: { tile: TileSpec; data: TileData }) {
  const { seller, sellerWords } = tile;
  const ranked =
    seller && sellerWords
      ? data.sellers
          .filter((each) => seller(each) > 0)
          .sort((a, b) => seller(b) - seller(a))
      : [];
  const was = tile.compare?.(data.before);
  return (
    <div className={styles.detail} data-tone={tile.tone}>
      <p className={styles.detailFigure}>
        <strong>{tile.shown(data)}</strong>
        <span>{tile.note(data)}</span>
      </p>
      {tile.compare && was !== undefined ? (
        <p className={styles.detailChange}>
          <Change
            value={tile.compare(data.now)}
            previous={was}
            before={false}
          />
          {` than ${data.words?.before ?? beforeWords(data.period)} (${was})`}
        </p>
      ) : null}
      {tile.day ? (
        <DayChart days={data.days} pick={tile.day} label={tile.label} large />
      ) : null}
      <p className={styles.explain}>{tile.explain}</p>
      {seller && sellerWords ? (
        <section aria-label="By seller">
          <h3 className={styles.detailHead}>By seller</h3>
          {ranked.length ? (
            <ol className={styles.sellers}>
              {ranked.map((each) => (
                <li key={each.person_id}>
                  <Link
                    data-sx-feature="home_outcome_tiles_organisation_open"
                    href={`/organisation/people/${each.person_id}`}
                  >
                    <Avatar name={each.name} size={30} />
                    <span>{each.name}</span>
                    <strong>{sellerWords(each)}</strong>
                    <ChevronRight size={15} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ol>
          ) : (
            <p className={styles.explain}>None yet in this period.</p>
          )}
        </section>
      ) : null}
    </div>
  );
}
