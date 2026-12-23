"use client";

/**
 * /leads/summary: today so far, per seller (competitor teardown 20, 1 Nov
 * 2026), the page the 7 PM summary opens. Calls tried and connected, talk
 * time and follow-ups done count as each seller's own Home counts them; wins
 * and calls without a recording as Performance does. Owners and admins only.
 */

import Link from "next/link";
import { useEffect, useState, type CSSProperties } from "react";

import { AcquisitionShell } from "../../acquisition-shell";
import {
  OwnerAlertsError,
  readDaySummary,
  type DaySummary,
  type SummarySeller,
} from "../../dashboard/owner-alerts-client";
import { displayName } from "../../display-name";
import { SignedOutWelcome } from "../../shell/signed-out-welcome";
import { Avatar, PageHeader, Skeleton, SkeletonRow } from "../../ui/kit";
import { useWorkspaceAccess } from "../../workspace-access";
import listStyles from "../alerts/alerts.module.css";
import styles from "./summary.module.css";

const COUNT = new Intl.NumberFormat("en-IN");

/** "24 min", "1 h 5 min". */
export function talk(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  return minutes >= 60
    ? `${Math.floor(minutes / 60)} h ${minutes % 60} min`
    : `${minutes} min`;
}

type Column = {
  key: string;
  /** The column's name on a computer. */
  head: string;
  /** The words after the number, for one and for more. */
  words: readonly [one: string, many: string];
  value: (seller: SummarySeller) => number;
  shown?: (seller: SummarySeller) => string;
  /** The calls behind the number (owner and Dipak, 2 Nov 2026). */
  outcome?: string;
};

/** What each seller's row says, in one order for everyone. */
function columnsFor(sellers: readonly SummarySeller[]): Column[] {
  const some = (has: (seller: SummarySeller) => number | undefined) =>
    sellers.some((seller) => (has(seller) ?? 0) > 0);
  const columns: (Column | null)[] = [
    {
      key: "tried",
      head: "Tried",
      words: ["tried", "tried"],
      value: (seller) => seller.tried,
      outcome: "",
    },
    // Calls whose outcome the phone never told us are neither connected nor
    // not, so what is known has a number of its own.
    some((seller) => seller.unknown)
      ? {
          key: "known",
          head: "Outcome known",
          words: ["outcome known", "outcome known"],
          value: (seller) => seller.tried - (seller.unknown ?? 0),
          outcome: "&outcome=known",
        }
      : null,
    {
      key: "connected",
      head: "Connected",
      words: ["connected", "connected"],
      value: (seller) => seller.connected,
      outcome: "&outcome=connected",
    },
    {
      key: "talk",
      head: "Talk",
      words: ["talk", "talk"],
      value: (seller) => seller.talk_seconds,
      shown: (seller) => talk(seller.talk_seconds),
      outcome: "&outcome=connected",
    },
    {
      key: "follow-ups",
      head: "Follow-ups",
      words: ["follow-up", "follow-ups"],
      value: (seller) => seller.follow_ups_done,
    },
    {
      key: "notes",
      head: "Notes",
      words: ["note", "notes"],
      value: (seller) => seller.notes ?? 0,
    },
    some((seller) => seller.messages)
      ? {
          key: "messages",
          head: "Messages",
          words: ["message", "messages"],
          value: (seller) => seller.messages ?? 0,
        }
      : null,
    {
      key: "wins",
      head: "Wins",
      words: ["win", "wins"],
      value: (seller) => seller.wins,
    },
    {
      key: "missing",
      head: "No recording",
      words: ["call without a recording", "calls without a recording"],
      value: (seller) => seller.no_recording,
      outcome: "&outcome=no_recording",
    },
  ];
  return columns.filter((column) => column !== null);
}

/** One number of a seller's day; one with calls behind it opens them. */
function Figure({ seller, column }: { seller: SummarySeller; column: Column }) {
  const value = column.value(seller);
  const said = (
    <>
      <b>{column.shown?.(seller) ?? COUNT.format(value)}</b>{" "}
      <span>{column.words[value === 1 ? 0 : 1]}</span>
    </>
  );
  const same = {
    className: styles.figure,
    "data-figure": column.key,
    "data-none": value ? undefined : "",
  };
  return column.outcome === undefined || !value ? (
    <span {...same}>{said}</span>
  ) : (
    <Link
      {...same}
      href={`/analysis/calls?day=today&person=${encodeURIComponent(seller.person_id)}${column.outcome}`}
    >
      {said}
    </Link>
  );
}

const BACK = { href: "/leads", label: "Leads" };

/** The page's own shape while it is read: nothing moves when it is here. */
function SummaryLoading() {
  return (
    <div className={styles.page} aria-busy="true">
      <div className={styles.totals}>
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} height={72} radius={18} />
        ))}
      </div>
      <div className={styles.team}>
        {Array.from({ length: 5 }, (_, index) => (
          <SkeletonRow key={index} avatar={32} />
        ))}
      </div>
    </div>
  );
}

export function SummarySkeleton() {
  return (
    <AcquisitionShell authenticated={false} loading active="leads">
      <PageHeader title="Today’s summary" titleInBar back={BACK} />
      <SummaryLoading />
    </AcquisitionShell>
  );
}

type Read =
  | { state: "loading" }
  | { state: "ready"; summary: DaySummary }
  | { state: "denied" }
  | { state: "failed" };

export function SummaryView() {
  const [read, setRead] = useState<Read>({ state: "loading" });
  const [round, setRound] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    readDaySummary(controller.signal).then(
      (summary) => setRead({ state: "ready", summary }),
      (error) => {
        if (controller.signal.aborted) return;
        setRead(
          error instanceof OwnerAlertsError && error.status === 403
            ? { state: "denied" }
            : { state: "failed" },
        );
      },
    );
    return () => controller.abort();
  }, [round]);
  if (read.state === "loading") return <SummaryLoading />;
  if (read.state === "denied")
    return (
      <p className={listStyles.empty}>
        The summary is for whoever leads the team.
      </p>
    );
  if (read.state === "failed")
    return (
      <div className={listStyles.empty}>
        <p>The summary didn’t load.</p>
        <button
          type="button"
          className={listStyles.retry}
          onClick={() => {
            setRead({ state: "loading" });
            setRound((value) => value + 1);
          }}
        >
          Try again
        </button>
      </div>
    );
  const { summary } = read;
  const unknown = summary.totals.unknown ?? 0;
  const totals = [
    { label: "Tried", value: summary.totals.tried },
    unknown
      ? { label: "Outcome known", value: summary.totals.tried - unknown }
      : { label: "Connected", value: summary.totals.connected },
    { label: "Wins", value: summary.totals.wins },
  ];
  const columns = columnsFor(summary.sellers);
  return (
    <div className={styles.page}>
      <div className={styles.totals} aria-label="Today, the whole team">
        {totals.map(({ label, value }) => (
          <div key={label} className={styles.total}>
            <span>{label}</span>
            <strong>{COUNT.format(value)}</strong>
          </div>
        ))}
      </div>
      {summary.sellers.length ? (
        <div
          className={styles.team}
          style={{ "--figures": columns.length } as CSSProperties}
        >
          <div className={styles.heads} aria-hidden="true">
            <span>Seller</span>
            {columns.map((column) => (
              <span key={column.key}>{column.head}</span>
            ))}
          </div>
          <ul className={styles.sellers} aria-label="Each seller today">
            {summary.sellers.map((seller) => {
              const idle = columns.every((column) => !column.value(seller));
              return (
                <li
                  key={seller.person_id}
                  className={styles.seller}
                  data-idle={idle ? "" : undefined}
                >
                  <span className={styles.who}>
                    <Avatar
                      name={seller.name}
                      photoUrl={`/v1/people/${encodeURIComponent(seller.person_id)}/photo`}
                      size={32}
                    />
                    <strong className={styles.name}>
                      {displayName(seller.name)}
                    </strong>
                    {idle ? (
                      <small className={styles.idle}>Nothing yet</small>
                    ) : null}
                  </span>
                  <span className={styles.figures}>
                    {columns.map((column) => (
                      <Figure
                        key={column.key}
                        seller={seller}
                        column={column}
                      />
                    ))}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <div className={listStyles.empty}>
          <p>No sellers in this workspace yet.</p>
          <Link className={listStyles.retry} href="/settings/team?invite=1">
            Invite your team
          </Link>
        </div>
      )}
    </div>
  );
}

export function SummaryRoute() {
  const access = useWorkspaceAccess();
  const authenticated =
    access?.authenticated === true &&
    access.status === "ready" &&
    !!access.context;
  if (!authenticated) {
    const loading =
      !access || access.authenticated === null || access.status === "loading";
    return loading ? (
      <SummarySkeleton />
    ) : (
      <AcquisitionShell
        authenticated={access?.authenticated === true}
        active="leads"
      >
        <SignedOutWelcome
          title="Sign in to see today’s summary"
          text="Each seller’s day, in one place."
        />
      </AcquisitionShell>
    );
  }
  return (
    <AcquisitionShell authenticated active="leads">
      <PageHeader title="Today’s summary" titleInBar back={BACK} />
      <SummaryView
        key={`${access.context?.personId}:${access.context?.tenantId}`}
      />
    </AcquisitionShell>
  );
}
