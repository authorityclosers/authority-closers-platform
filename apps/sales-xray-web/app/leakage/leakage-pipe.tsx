"use client";

/**
 * The leaking pipe: the strongest reasons of the revenue leakage report as the
 * picture they are. Sales flow through a glass pipe; at each reason a part of
 * them leaves it, as thick as that reason's share, and runs to its amount; what
 * is left in the pipe gets thinner. The picture is the list: every row draws
 * its own piece of pipe, which grows with the row, so no text size can break
 * it. On a phone the pipe runs down the side; on a computer it lies across and
 * the leaks fall into one column each.
 *
 * The widths are the server's figures against each other. Nothing here is
 * added up for a number on screen.
 */
import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { useId, useState, type CSSProperties } from "react";

import { keepOnEntry, onEntry } from "../leads/notes/left-at";
import { tick } from "../ui/haptics";
import {
  figureText,
  leadsText,
  leakageHref,
  money,
  OPEN_KEPT,
  wholeNumber,
  type LeakageFilterValues,
} from "./leakage-client";
import { LeakIcon } from "./leakage-pipe-icons";
import type { LeakageReason } from "./leakage-types";
import { noAmountWords, reasonWords } from "./leakage-words";
import styles from "./leakage-pipe.module.css";

/* ---------- The picture's sizes ---------- */

/** The water in a full pipe, and the least that still runs out of it. */
const FULL = 34;
const LEFT = 7;
/** A leak you can still see. */
const THIN = 2.5;
/** The glass around the water. */
const WALL = 5;
const TUBE = FULL + WALL * 2;
/** The room a leak needs to turn out of the pipe. */
const TURN = 42;
const ROUND = 7;

/** How wide the water is before and after each leak, and each leak. */
export function flowOf(values: readonly number[], all: number) {
  const total = Math.max(
    all,
    values.reduce((sum, value) => sum + value, 0),
    1,
  );
  const wished = values.map((value) =>
    Math.max(THIN, (value / total) * (FULL - LEFT)),
  );
  const sum = wished.reduce((first, value) => first + value, 0);
  const fit = Math.min(1, (FULL - LEFT) / Math.max(sum, 1));
  let water = FULL;
  return wished.map((value) => {
    const leak = value * fit;
    const before = water;
    water -= leak;
    return { before, after: water, leak };
  });
}
type Flow = ReturnType<typeof flowOf>[number];

const at = (value: number) => Number(value.toFixed(2));

/** How far a piece lies over the one it joins: no seam at any screen's pixels. */
const LAP = 0.5;

/** The part that leaves a pipe running down: down, round, out to the right. */
function turnRight({ after, before, leak }: Flow): string {
  const [left, right, foot] = [WALL + after - LAP, WALL + before, -6];
  const wide = ROUND + leak;
  return [
    `M${at(left)} ${-TURN - LAP}V${at(foot - wide)}`,
    `A${at(wide)} ${at(wide)} 0 0 0 ${at(left + wide)} ${foot}`,
    `H${TUBE + 12}V${at(foot - leak)}H${at(right + ROUND)}`,
    `A${ROUND} ${ROUND} 0 0 1 ${at(right)} ${at(foot - leak - ROUND)}`,
    `V${-TURN - LAP}Z`,
  ].join("");
}

/** The part that leaves a pipe lying across: along, round, down. */
function turnDown({ after, before, leak }: Flow): string {
  const [top, bottom] = [WALL + after - LAP, WALL + before];
  const wide = ROUND + leak;
  const [left, right] = [-leak / 2, leak / 2];
  return [
    `M${-TURN - LAP} ${at(top)}H${at(right - wide)}`,
    `A${at(wide)} ${at(wide)} 0 0 1 ${at(right)} ${at(top + wide)}`,
    `V${TUBE + 34}H${at(left)}V${at(bottom + ROUND)}`,
    `A${ROUND} ${ROUND} 0 0 0 ${at(left - ROUND)} ${at(bottom)}`,
    `H${-TURN - LAP}Z`,
  ].join("");
}

/** The round of the pipe's own body: lit in the middle, darker at the walls,
 *  the same through every row. */
function Body({ id, across }: { id: string; across: boolean }) {
  const [from, to] = [String(WALL), String(WALL + FULL)];
  return (
    <linearGradient
      id={id}
      gradientUnits="userSpaceOnUse"
      x1={across ? "0" : from}
      x2={across ? "0" : to}
      y1={across ? from : "0"}
      y2={across ? to : "0"}
    >
      <stop offset="0" className={styles.deep} />
      <stop offset="0.38" className={styles.lit} />
      <stop offset="1" className={styles.deep} />
    </linearGradient>
  );
}

/** One reason's piece of the pipe, as tall (or as wide) as its row. */
function Piece({ flow }: { flow: Flow }) {
  const id = useId();
  const [body, out] = [`${id}b`, `${id}o`];
  const gone = TUBE + 12;
  return (
    <>
      <svg className={styles.down} width="100%" height="100%">
        <defs>
          <Body id={body} across={false} />
          <linearGradient
            id={out}
            gradientUnits="userSpaceOnUse"
            x1={at(WALL + flow.before)}
            x2={gone}
            y1="0"
            y2="0"
          >
            <stop offset="0" className={styles.clear} />
            <stop offset="0.9" className={styles.leaving} />
          </linearGradient>
          <linearGradient id={`${id}r`}>
            <stop offset="0" className={styles.leaving} />
            <stop offset="1" className={styles.gone} />
          </linearGradient>
        </defs>
        <rect
          x={WALL}
          y="-1%"
          width={at(flow.after)}
          height="102%"
          fill={`url(#${body})`}
        />
        <rect
          x={at(WALL + flow.after - LAP)}
          y={-TURN}
          width={at(flow.leak + LAP)}
          height="100%"
          fill={`url(#${body})`}
        />
        <svg y="100%" overflow="visible">
          <rect
            className={styles.run}
            x={gone - 7}
            y={at(-6 - flow.leak)}
            width="80%"
            height={at(flow.leak)}
            rx={at(flow.leak / 2)}
            fill={`url(#${id}r)`}
          />
          {/* Water first, then its own colour: no edge where it leaves. */}
          <path d={turnRight(flow)} fill={`url(#${body})`} />
          <path d={turnRight(flow)} fill={`url(#${out})`} />
        </svg>
      </svg>
      <svg className={styles.across} width="100%" height={TUBE + 34}>
        <defs>
          <Body id={`${body}a`} across />
          <linearGradient
            id={`${out}a`}
            gradientUnits="userSpaceOnUse"
            x1="0"
            x2="0"
            y1={at(WALL + flow.before)}
            y2={TUBE + 10}
          >
            <stop offset="0" className={styles.clear} />
            <stop offset="0.9" className={styles.leaving} />
          </linearGradient>
        </defs>
        <rect
          x="-1%"
          y={WALL}
          width="102%"
          height={at(flow.after)}
          fill={`url(#${body}a)`}
        />
        <svg x={-TURN} overflow="visible">
          <rect
            x="-50%"
            y={at(WALL + flow.after - LAP)}
            width="100%"
            height={at(flow.leak + LAP)}
            fill={`url(#${body}a)`}
          />
        </svg>
        <svg x="50%" overflow="visible">
          <path d={turnDown(flow)} fill={`url(#${body}a)`} />
          <path d={turnDown(flow)} fill={`url(#${out}a)`} />
        </svg>
      </svg>
    </>
  );
}

/* ---------- The rows ---------- */

/** How long, how late or how many, said the way each reason is felt. That
 *  nobody called, or that nothing was planned, is the whole story already. */
const FIGURES: Record<string, (figure: string) => string | null> = {
  never_called: () => null,
  no_next_step: () => null,
  unassigned: (figure) => `usually for ${figure}`,
  gone_quiet: (figure) => `usually for ${figure}`,
  late_first_call: (figure) => `usually after ${figure}`,
  routine_incomplete: (figure) => `usually after ${figure}`,
  missed_promise: (figure) => `usually ${figure} late`,
};

/** "387 leads · usually after 7 h", or how a call was: "121 leads · scored 2 of 5". */
function factLine(
  reason: LeakageReason,
  withLeads: boolean,
  workDay?: number,
): string {
  // A figure stays in one piece where the line breaks.
  const figure = figureText(reason, workDay)?.replace(/ /gu, "\u00a0") ?? null;
  const usual =
    figure === null
      ? null
      : reason.figure_kind === "score"
        ? `scored ${figure}`
        : (FIGURES[reason.key] ?? ((said) => `usually ${said}`))(figure);
  return [withLeads ? leadsText(reason.leads) : null, usual]
    .filter(Boolean)
    .join(" · ");
}

function Leak({
  reason,
  flow,
  index,
  filters,
  workDay,
}: {
  reason: LeakageReason;
  flow: Flow;
  index: number;
  filters: LeakageFilterValues;
  workDay?: number;
}) {
  const words = reasonWords(reason.key)!;
  const line = factLine(reason, reason.amount !== null, workDay);
  return (
    <li
      className={styles.leak}
      data-tone={reason.category}
      style={
        {
          "--leak": `${at(flow.leak)}px`,
          "--in": `${index * 55}ms`,
        } as CSSProperties
      }
    >
      <Link
        href={leakageHref({ reason: reason.key }, filters)}
        data-sx-feature="leakage_pipe_reason"
        onClick={() => tick()}
      >
        <span className={styles.piece} aria-hidden="true">
          <Piece flow={flow} />
        </span>
        <span className={styles.stream} aria-hidden="true" />
        <span className={styles.valve} aria-hidden="true">
          <LeakIcon name={reason.key} />
        </span>
        <span className={styles.words}>
          <strong>{words.name}</strong>
          {line ? <small>{line}</small> : null}
        </span>
        <span className={styles.worth}>
          {reason.amount === null ? (
            <>
              <strong>{wholeNumber(reason.leads)}</strong>
              <small>{reason.leads === 1 ? "lead" : "leads"}</small>
            </>
          ) : (
            <strong>{money(reason.amount)}</strong>
          )}
        </span>
      </Link>
    </li>
  );
}

function Quiet({
  reason,
  index,
  filters,
  amounts,
  workDay,
}: {
  reason: LeakageReason;
  index: number;
  filters: LeakageFilterValues;
  workDay?: number;
  /** Others in this list have an amount, so this one says why it has none. */
  amounts: boolean;
}) {
  const words = reasonWords(reason.key)!;
  const shown = reason.amount !== null;
  const line = shown
    ? factLine(reason, true, workDay)
    : (amounts ? noAmountWords(reason) : null) ||
      factLine(reason, false, workDay);
  return (
    <li
      className={styles.quiet}
      data-tone={reason.category}
      style={{ "--in": `${Math.min(index, 10) * 30}ms` } as CSSProperties}
    >
      <Link
        href={leakageHref({ reason: reason.key }, filters)}
        data-sx-feature="leakage_all_reason"
        onClick={() => tick()}
      >
        <span className={styles.mark} aria-hidden="true">
          <LeakIcon name={reason.key} size={20} />
        </span>
        <span className={styles.words}>
          <strong>{words.name}</strong>
          {line ? <small>{line}</small> : null}
        </span>
        <span className={styles.worth}>
          {shown ? (
            <strong>{money(reason.amount!)}</strong>
          ) : (
            <>
              <strong>{wholeNumber(reason.leads)}</strong>
              <small>{reason.leads === 1 ? "lead" : "leads"}</small>
            </>
          )}
        </span>
      </Link>
    </li>
  );
}

/** How many leaks the pipe has room for. */
export const STRONGEST = 5;

/** The reasons the pipe shows, and the ones behind "See all". With amounts in
 *  the list only those run through the pipe: one pipe has one unit. */
export function splitReasons(reasons: readonly LeakageReason[]) {
  const priced = reasons.filter((reason) => reason.amount !== null);
  const known = (priced.length ? priced : reasons).filter(
    (reason) => reason.leads > 0,
  );
  const strongest = known.slice(0, STRONGEST);
  return {
    amounts: priced.length > 0,
    strongest,
    rest: reasons.filter(
      (reason) => !strongest.includes(reason) && reason.leads > 0,
    ),
  };
}

export function LeakingPipe({
  reasons,
  filters,
  label,
  list = "all",
  workDay,
}: {
  /** The strongest first, as the server put them. */
  reasons: readonly LeakageReason[];
  filters: LeakageFilterValues;
  /** The list's name for a screen reader. */
  label: string;
  /** Which list this is: opened to its end, Back finds it open. */
  list?: string;
  /** The minutes of a work day, for a wait longer than two of them. */
  workDay?: number;
}) {
  const [open, setOpen] = useState(() => onEntry(OPEN_KEPT) === list);
  const { amounts, strongest, rest } = splitReasons(reasons);
  const value = (reason: LeakageReason) =>
    amounts ? (reason.amount ?? 0) : reason.leads;
  const flows = flowOf(
    strongest.map(value),
    reasons.reduce((sum, reason) => sum + value(reason), 0),
  );
  return (
    <div className={styles.pipe} data-many={strongest.length}>
      <ol
        className={styles.leaks}
        aria-label={label}
        style={{ "--many": strongest.length } as CSSProperties}
      >
        {strongest.map((reason, index) => (
          <Leak
            key={reason.key}
            reason={reason}
            flow={flows[index]!}
            index={index}
            filters={filters}
            workDay={workDay}
          />
        ))}
      </ol>
      {rest.length ? (
        open ? (
          <ol
            className={styles.rest}
            aria-label="Everything else that goes wrong"
          >
            {rest.map((reason, index) => (
              <Quiet
                key={reason.key}
                reason={reason}
                index={index}
                filters={filters}
                amounts={amounts}
                workDay={workDay}
              />
            ))}
          </ol>
        ) : (
          <button
            type="button"
            className={styles.all}
            aria-expanded="false"
            data-sx-feature="leakage_pipe_see_all"
            onClick={() => {
              tick();
              keepOnEntry(OPEN_KEPT, list);
              setOpen(true);
            }}
          >
            See all {wholeNumber(strongest.length + rest.length)}
            <ChevronDown size={18} strokeWidth={2.4} aria-hidden="true" />
          </button>
        )
      ) : null}
    </div>
  );
}

/** The same pipe while the report is read: its rows have their room already. */
export function StillPipe() {
  return (
    <div className={styles.pipe} data-still="" aria-hidden="true">
      <ol
        className={styles.leaks}
        style={{ "--many": STRONGEST } as CSSProperties}
      >
        {Array.from({ length: STRONGEST }, (_, index) => (
          <li key={index} className={styles.leak} data-tone="still">
            <div>
              <span className={styles.valve} />
              <span className={styles.words}>
                <i />
                <i />
              </span>
              <span className={styles.worth}>
                <i />
              </span>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

const DRY = [
  "late_first_call",
  "missed_promise",
  "never_called",
  "unassigned",
  "no_next_step",
];

/** The pipe before anything runs through it: a page that has no leads yet. */
export function DryPipe() {
  return (
    <svg className={styles.dry} viewBox="0 0 400 116" aria-hidden="true">
      <rect className={styles.dryGlass} x="1" y="1" width="398" height="42" />
      <rect className={styles.dryLight} x="16" y="9" width="368" height="5" />
      {DRY.map((name, index) => {
        const x = 56 + index * 72;
        return (
          <g key={name}>
            <path className={styles.dryWay} d={`M${x} 43v26`} />
            <circle className={styles.dryValve} cx={x} cy="90" r="22" />
            <g transform={`translate(${x - 12} 78)`}>
              <LeakIcon name={name} size={24} />
            </g>
          </g>
        );
      })}
    </svg>
  );
}
