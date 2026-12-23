"use client";

import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";

import { readRevenue } from "../../dashboard/revenue-client";
import {
  basedOn,
  count,
  OUTCOMES,
  percent,
  rupees,
  stillNeeds,
  type Insights,
  type OutcomeKey,
  type RangeKey,
} from "./insights-data";
import styles from "./outcomes.module.css";

/**
 * Where an insight comes from, as its last line: "Based on 12 calls · 3
 * sellers", opening those calls (competitor teardown 14, 1 Nov 2026).
 */
export function Evidence({
  data,
  onCalls,
}: {
  data: Insights;
  onCalls: () => void;
}) {
  const words = basedOn(data);
  if (!words) return null;
  return (
    <button
      data-sx-feature="org_insights_outcomes_calls"
      type="button"
      className={styles.evidence}
      onClick={onCalls}
    >
      {words}
      <ChevronRight size={14} aria-hidden="true" />
    </button>
  );
}

/** This month's Won leads, from the Lead Desk: a win is a deal, not a call. */
export type MonthWins = { deals: number; amount: number };

function useMonthWins(live: boolean): MonthWins | null {
  const [wins, setWins] = useState<MonthWins | null>(null);
  useEffect(() => {
    if (!live) return;
    const controller = new AbortController();
    readRevenue("team", controller.signal).then(
      (revenue) => setWins({ deals: revenue.deals, amount: revenue.won }),
      () => {
        // No Lead Desk here: the story keeps to its calls.
      },
    );
    return () => controller.abort();
  }, [live]);
  return wins;
}

/** The endings that count as an agreed next step (the ring's three). */
const FORWARD: ReadonlySet<OutcomeKey> = new Set([
  "won",
  "booked",
  "follow_up",
]);

const BEFORE: Record<RangeKey, string> = {
  "30d": "the 30 days before",
  "90d": "the 90 days before",
  "12m": "the year before",
  all: "the period before",
};

type EndingRow = { key: OutcomeKey; label: string; value: number | null };

/**
 * How every call ended, like a phone's storage bar (owner bug #78, 29 Oct
 * 2026: "something else instead of bars"): one strip split by outcome, and a
 * legend list under it with each count and share, grouped into the endings
 * that agreed a next step and the rest. Each row opens its calls; the colour
 * always sits beside its name, so nothing is colour alone.
 */
function EveryEnding({
  groups,
  calls,
  missing,
  few = false,
  onCalls,
}: {
  groups: { key: string; label: string; rows: EndingRow[] }[];
  calls: number | null;
  missing: boolean;
  /** Too few calls or sellers for shares or a most common ending. */
  few?: boolean;
  onCalls: (outcome?: OutcomeKey) => void;
}) {
  const rows = groups.flatMap((group) => group.rows);
  const known = rows.reduce((sum, row) => sum + (row.value ?? 0), 0);
  const [first, second] = [...rows].sort(
    (a, b) => (b.value ?? -1) - (a.value ?? -1),
  );
  // A tie has no single most common ending.
  const top = !few && first && first.value !== second?.value ? first : null;
  const share = (value: number | null) =>
    few ? "" : value === null || !calls ? "—" : percent(value / calls);
  return (
    <section className={styles.card} aria-label="Every call outcome">
      <h2>
        {top && top.value
          ? `${top.label} was the most common ending`
          : "How every call ended"}
      </h2>
      {known > 0 ? (
        <div
          className={styles.mix}
          role="img"
          aria-label={rows
            .map(
              (row) =>
                `${row.label}: ${row.value === null ? "unknown" : count(row.value)}`,
            )
            .join(", ")}
        >
          {rows.map((row) =>
            row.value ? (
              <i
                key={row.key}
                data-outcome={row.key}
                style={{ flexGrow: row.value }}
              />
            ) : null,
          )}
        </div>
      ) : null}
      <ul className={styles.endings} aria-label="Calls by outcome">
        {groups.map((group) => (
          <li key={group.key} className={styles.endingGroup}>
            <p className={styles.endingHead}>
              <span>{group.label}</span>
              <b>
                {group.rows.some((row) => row.value === null)
                  ? "—"
                  : count(
                      group.rows.reduce(
                        (sum, row) => sum + (row.value ?? 0),
                        0,
                      ),
                    )}
              </b>
            </p>
            <ul>
              {group.rows.map((row) => (
                <li key={row.key}>
                  <button
                    data-sx-feature="org_insights_outcomes_calls"
                    type="button"
                    onClick={() => onCalls(row.key)}
                  >
                    <i data-outcome={row.key} aria-hidden="true" />
                    <span className={styles.endingName}>{row.label}</span>
                    <b>{row.value === null ? "—" : count(row.value)}</b>
                    <small>{share(row.value)}</small>
                  </button>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {missing ? (
        <p className={styles.caption}>— Outcome count unavailable</p>
      ) : null}
    </section>
  );
}

/** Call outcomes are nested sets, never successive stages of unique leads. */
export function OutcomeStory({
  data,
  onCalls,
  wins: given,
  onePerson = false,
  range,
}: {
  data: Insights;
  onCalls: (outcome?: OutcomeKey) => void;
  /** This month's Won leads; read from the Lead Desk when not given. */
  wins?: MonthWins | null;
  /** The person filter is on: one seller's calls, on purpose. */
  onePerson?: boolean;
  /** The period picked above, for the words of the one before it. */
  range?: RangeKey;
}) {
  const { totals, previous, coverage } = data;
  // Off under test, as the shell's own reads are (pages count their reads).
  const read = useMonthWins(
    given === undefined && !data.synthetic && process.env.NODE_ENV !== "test",
  );
  const wins = given === undefined ? read : given;
  // Below five calls or two sellers nothing is claimed (teardown 14).
  const need = stillNeeds(data, onePerson);
  const few = need !== null;
  const share =
    !few && coverage.nextStep && coverage.calls && totals.calls > 0
      ? totals.nextStep / totals.calls
      : null;
  const diff =
    previous && coverage.previousWon && coverage.won
      ? totals.won - previous.won
      : null;
  const before = range ? BEFORE[range] : "the period before";
  const headline = need
    ? need
    : !coverage.won
      ? "How your calls ended"
      : `${totals.won ? count(totals.won) : "No"} ${totals.won === 1 ? "call" : "calls"} won${
          diff === null
            ? ""
            : diff === 0
              ? `, as in ${before}`
              : `, ${count(Math.abs(diff))} ${diff > 0 ? "more" : "fewer"} than ${before}`
        }`;
  const outcomes = OUTCOMES.map(({ key, label }) => ({
    key,
    label,
    value: data.outcomes.find((row) => row.outcome === key)?.calls ?? null,
  })).sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  const other =
    !few &&
    coverage.calls &&
    coverage.nextStep &&
    totals.calls >= totals.nextStep
      ? totals.calls - totals.nextStep
      : null;
  const missing = outcomes.some((row) => row.value === null);
  return (
    <>
      <section className={styles.story} aria-label="The sales story">
        <h2>{headline}</h2>
        {/* This month's leads and rupees stay with their own words: the period
            above never moves them. */}
        {wins?.deals ? (
          <p className={styles.storyLine}>
            {wins.amount > 0 ? <b>{rupees(wins.amount)} from </b> : null}
            {count(wins.deals)} {wins.deals === 1 ? "lead" : "leads"}{" "}
            {wins.amount > 0 ? "" : "won "}
            this month
          </p>
        ) : null}
        {/* Said once: every card on the page rests on these calls. */}
        <Evidence data={data} onCalls={() => onCalls()} />
        {data.pending > 0 ? (
          <p className={styles.caption}>{count(data.pending)} calls pending</p>
        ) : null}
      </section>
      <div className={styles.grid}>
        <section className={styles.card} aria-label="Next steps and outcomes">
          <h2>
            {need
              ? need
              : share === null
                ? "Next-step share unavailable"
                : `${percent(share)} of calls agreed a next step`}
          </h2>
          <div className={styles.ringBody}>
            <button
              data-sx-feature="org_insights_outcomes_calls"
              className={styles.ring}
              type="button"
              onClick={() => onCalls()}
              aria-label={`${coverage.nextStep ? count(totals.nextStep) : "Unknown"} of ${coverage.calls ? count(totals.calls) : "unknown"} analysed calls agreed a next step. View calls.`}
            >
              <svg viewBox="0 0 120 120" aria-hidden="true">
                <circle className={styles.track} cx="60" cy="60" r="50" />
                <circle
                  className={styles.share}
                  cx="60"
                  cy="60"
                  r="50"
                  pathLength="100"
                  strokeDasharray={`${share === null ? 0 : Math.max(0, Math.min(100, share * 100))} 100`}
                />
              </svg>
              <span>
                <b>{percent(share)}</b>
                <small>
                  {coverage.nextStep ? count(totals.nextStep) : "—"} calls
                </small>
              </span>
            </button>
            <div className={styles.key}>
              {OUTCOMES.slice(0, 3).map((row) => (
                <button
                  data-sx-feature="org_insights_outcomes_calls"
                  type="button"
                  key={row.key}
                  onClick={() => onCalls(row.key)}
                >
                  <span>{row.label}</span>
                  <b>
                    {(() => {
                      const value = data.outcomes.find(
                        (item) => item.outcome === row.key,
                      )?.calls;
                      return value == null ? "—" : count(value);
                    })()}
                  </b>
                </button>
              ))}
              <p>
                <span>Other endings</span>
                <b>{other === null ? "—" : count(other)}</b>
              </p>
            </div>
          </div>
          <p className={styles.caption}>Won, meeting booked or follow-up set</p>
        </section>
        <EveryEnding
          groups={[
            {
              key: "forward",
              label: "Agreed a next step",
              rows: outcomes.filter((row) => FORWARD.has(row.key)),
            },
            {
              key: "other",
              label: "Other endings",
              rows: outcomes.filter((row) => !FORWARD.has(row.key)),
            },
          ]}
          calls={coverage.calls ? totals.calls : null}
          missing={missing}
          few={few}
          onCalls={onCalls}
        />
      </div>
    </>
  );
}
