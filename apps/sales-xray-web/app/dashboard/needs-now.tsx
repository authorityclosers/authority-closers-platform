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
import type { ReactNode } from "react";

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

const many = (count: number) => count.toLocaleString("en-IN");

export function NeedsNow({
  jobs,
  open,
  side,
  settled,
  known,
  children,
}: {
  /** Worst first, only what is above zero. */
  jobs: NeedJob[];
  open?: { value: ReactNode; href?: string };
  side: "inbound" | "cold";
  settled: boolean;
  /** Both reads answered: an empty list means all clear, not unknown. */
  known: boolean;
  children?: ReactNode;
}) {
  const [first, ...rest] = jobs;
  const head = first ? look(first) : null;
  return (
    <div className={styles.card} data-needs-now="">
      <div className={styles.head}>
        <h2>
          Needs you now
          <span className={styles.heard}>
            , team, {side === "cold" ? "Cold" : "Inbound"}
          </span>
        </h2>
        {settled && open && open.value !== null ? (
          <Link
            className={styles.open}
            href={open.href ?? "/leads"}
            data-sx-feature="home_needs_open_leads"
          >
            <b>{open.value}</b> open leads
            <ChevronRight size={16} strokeWidth={2.4} aria-hidden="true" />
          </Link>
        ) : null}
      </div>
      {!settled ? (
        <div className={styles.ghost} aria-hidden="true">
          <i />
          <span>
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
            <strong>{many(first.count)}</strong>
            <span className={`${styles.go} ${styles.glass}`}>
              <head.Act size={18} strokeWidth={2.2} aria-hidden="true" />
              {head.verb}
            </span>
          </Link>
          {rest.length ? (
            <ul className={styles.rest}>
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
                        <strong>{many(job.count)}</strong>
                      </span>
                      <span className={styles.name}>{short}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </>
      ) : (
        <p className={styles.clear}>
          {known ? (
            <>
              <Check size={20} strokeWidth={2.6} aria-hidden="true" />
              Nothing waiting. All clear.
            </>
          ) : (
            " "
          )}
        </p>
      )}
      {children}
    </div>
  );
}
