/**
 * Needs you now on a phone (owner, live bench, 18 Dec 2026: "it takes a lot of
 * space ... boring ... cluttered ... smaller, compact, more useful"; design 6
 * of the twelve drawn for him). The worst job is one strip with its own
 * action; every other job is a tap beside it, all on screen at once, with no
 * "Show more". The open leads sit in the title's line. A queue at zero isn't
 * a job, so it isn't here. Computers keep the list in team-floor.tsx.
 */
import {
  AlarmClock,
  BellRing,
  Check,
  ChevronRight,
  Coffee,
  MicOff,
  Phone,
  PhoneMissed,
  Rocket,
  Search,
  UserPlus,
  UserX,
  Users,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";

import type { Side } from "../ui/side-selector";
import { noteHomeNeeds } from "./home-shape";
import { SIDE_WORD, type FloorSide } from "./home-side";
import { shortCount } from "../performance/short-count";
import styles from "./needs-now.module.css";

export type NeedJob = {
  key: string;
  count: number;
  label: string;
  href: string;
};

/** Each job's icon, its name on the strip, its short name in the row. */
const LOOK: Record<
  string,
  {
    Icon: LucideIcon;
    Act: LucideIcon;
    title: string;
    short: string;
    verb: string;
  }
> = {
  missed: {
    Icon: PhoneMissed,
    Act: Phone,
    title: "Missed calls",
    short: "Missed calls",
    verb: "Call back",
  },
  late: {
    Icon: AlarmClock,
    Act: Phone,
    title: "Overdue follow-ups",
    short: "Overdue",
    verb: "Call",
  },
  fresh: {
    Icon: Rocket,
    Act: Phone,
    title: "New leads to call",
    short: "New leads",
    verb: "Call",
  },
  unowned: {
    Icon: UserX,
    Act: UserPlus,
    title: "Leads with no owner",
    short: "No owner",
    verb: "Assign",
  },
  gaps: {
    Icon: Coffee,
    Act: Users,
    title: "Long breaks",
    short: "Long breaks",
    verb: "See who",
  },
  recordings: {
    Icon: MicOff,
    Act: Search,
    title: "Calls with no recording",
    short: "No recording",
    verb: "Check",
  },
};

const look = (job: NeedJob) =>
  LOOK[job.key] ?? {
    Icon: BellRing,
    Act: ChevronRight,
    title: job.label,
    short: job.label,
    verb: "Open",
  };

/** Nothing waiting, in words: "All clear" only when no lead is open either;
 *  with one lead type shown and the other still open, which one is clear
 *  (22 Dec 2026). */
export function clearWords(
  side: FloorSide,
  other: Side | null,
  open: ReactNode,
): string {
  if (other) return `Nothing waiting on ${SIDE_WORD[side]}`;
  return open === "0" ? "All clear" : "Nothing waiting";
}

/** The room a row takes: one job alone pulls the card's edges in (its margins),
 *  and an outline of its bare height stood 16 px too tall (25 Dec 2026). */
function roomOf(row: HTMLElement | null): number {
  if (!row) return 0;
  const { marginTop, marginBottom } = window.getComputedStyle(row);
  return Math.round(
    row.offsetHeight +
      (parseFloat(marginTop) || 0) +
      (parseFloat(marginBottom) || 0),
  );
}

export function NeedsNow({
  jobs,
  open,
  side,
  settled,
  known,
  other = null,
  onSide,
  children,
}: {
  /** Worst first, only what is above zero. */
  jobs: NeedJob[];
  open?: { value: ReactNode; href?: string };
  side: FloorSide;
  settled: boolean;
  /** Both reads answered: an empty list means nothing waits, not unknown. */
  known: boolean;
  /** One lead type is shown and the other has leads to work: a tap away. */
  other?: Side | null;
  onSide?: (side: FloorSide) => void;
  children?: ReactNode;
}) {
  const [first, ...rest] = jobs;
  const head = first ? look(first) : null;
  // Nothing waiting: the card is its one line (22 Dec 2026).
  const clear = settled && known && !first;
  // The next opening's outline is this shape (home-shape.ts).
  const row = useRef<HTMLUListElement>(null);
  const shape =
    !settled || !known || side !== "all"
      ? null
      : clear
        ? "clear"
        : rest.length
          ? "row"
          : "one";
  useEffect(() => {
    if (!shape) return;
    // With the next frame, when Home is laid out: read here, it was laid out
    // once more for this alone.
    const next = window.requestAnimationFrame(() =>
      noteHomeNeeds(shape, roomOf(row.current)),
    );
    return () => window.cancelAnimationFrame(next);
  }, [shape, rest.length]);
  return (
    <div
      className={styles.card}
      data-needs-now=""
      data-clear={clear || undefined}
    >
      <div className={styles.head}>
        {clear ? (
          <h2 className={styles.clear}>
            <Check size={18} strokeWidth={2.6} aria-hidden="true" />
            {clearWords(side, other, open?.value)}
          </h2>
        ) : (
          <h2>
            Needs you now
            <span className={styles.heard}>, team, {SIDE_WORD[side]}</span>
          </h2>
        )}
        {clear && other ? (
          <button
            type="button"
            className={styles.open}
            data-sx-feature="home_needs_other_side"
            onClick={() => onSide?.(other)}
          >
            See {SIDE_WORD[other]}
            <ChevronRight size={16} strokeWidth={2.4} aria-hidden="true" />
          </button>
        ) : settled && open && open.value !== null ? (
          <Link
            className={styles.open}
            href={open.href ?? "/leads"}
            data-sx-feature="home_needs_open_leads"
          >
            <b>{open.value}</b> in discussion
            <ChevronRight size={16} strokeWidth={2.4} aria-hidden="true" />
          </Link>
        ) : null}
      </div>
      {!settled ? (
        <div className={styles.ghost} aria-hidden="true">
          <span className={styles.ghostStrip}>
            <i />
            <i />
            <i />
          </span>
          <span className={styles.ghostRest}>
            <i />
            <i />
            <i />
          </span>
        </div>
      ) : first && head ? (
        <>
          <Link
            className={`${styles.strip} ${styles.glass}`}
            href={first.href}
            title={first.label}
            data-need={first.key}
            data-sx-feature="home_needs_first"
          >
            <span className={styles.mark} aria-hidden="true">
              <head.Icon size={26} strokeWidth={2} />
            </span>
            <span className={styles.title}>{head.title}</span>
            <strong>{shortCount(first.count)}</strong>
            <span className={`${styles.go} ${styles.glass}`}>
              <head.Act size={18} strokeWidth={2.2} aria-hidden="true" />
              {head.verb}
            </span>
          </Link>
          {rest.length ? (
            <ul ref={row} className={styles.rest}>
              {rest.map((job) => {
                const { Icon, short } = look(job);
                return (
                  <li key={job.key}>
                    <Link
                      href={job.href}
                      title={job.label}
                      data-need={job.key}
                      data-sx-feature="home_needs_other"
                    >
                      <span className={styles.figure}>
                        <Icon size={22} strokeWidth={2} aria-hidden="true" />
                        <strong>{shortCount(job.count)}</strong>
                      </span>
                      <span className={styles.name}>{short}</span>
                      <ChevronRight
                        className={styles.on}
                        size={16}
                        aria-hidden="true"
                      />
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </>
      ) : null}
      {children}
    </div>
  );
}
