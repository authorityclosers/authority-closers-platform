"use client";

/**
 * Home's two small cards about targets. Whoever leads the team gets the way
 * into Team today, saying how many sellers need help now; a seller sees their
 * own targets as progress, and nothing where none are set.
 */
import { Check, ChevronRight, UsersRound } from "lucide-react";
import Link from "next/link";
import { useMemo, useSyncExternalStore } from "react";

import { readTeam } from "../leads/leads-client";
import { readMyTargets, readTeamTargets } from "../leads/team-engine-client";
import { Initials } from "../organisation/family";
import { count, teamRows } from "../organisation/team/team-rows";
import { readEffort } from "../performance/performance-client";
import { PlateRow } from "../ui/one/one";
import { useHomeRead } from "./home-load";
import type { MetricProgress } from "./my-day-client";
import styles from "./day-cards.module.css";

/** The faces the card shows; the page has everyone. */
const FACES = 3;

const everyMinute = (onChange: () => void) => {
  const timer = window.setInterval(onChange, 30_000);
  return () => window.clearInterval(timer);
};
const thisMinute = () => Math.floor(Date.now() / 60_000);
const noMinute = () => 0;

/** The sellers who need help now, worst first. */
function useTeamHelp() {
  // The Team page's own keys and rule, so its first group is this number.
  const effort = useHomeRead("effort:1", (signal) => readEffort(1, signal));
  // The rest waits for the day's calls, which Home reads anyway: it never
  // stands in the way of the first screen on a slow phone.
  const ready = effort.value !== null;
  const team = useHomeRead(ready ? "team:reps" : "team:wait", async (signal) =>
    ready ? readTeam(signal) : null,
  );
  const aims = useHomeRead(
    ready ? "team:targets" : "team:wait",
    async (signal) => (ready ? readTeamTargets(signal) : null),
  );
  // The page's own clock: a Home open since the morning says what it says.
  const minute = useSyncExternalStore(everyMinute, thisMinute, noMinute);
  const known =
    effort.value !== null &&
    (team.value !== null || team.failed) &&
    (aims.value !== null || aims.failed);
  const rows = useMemo(
    () =>
      known && effort.value
        ? teamRows({
            effort: effort.value,
            team: team.value,
            targets: aims.value?.sellers ?? [],
            now: minute * 60_000,
          })
        : [],
    [known, effort.value, team.value, aims.value, minute],
  );
  return rows.filter((row) => row.needs.length);
}

type Help = ReturnType<typeof useTeamHelp>;

/** The same way in as a row of a phone's Team plate (team-floor.tsx). */
export function TeamDayRow() {
  return <TeamDayWay help={useTeamHelp()} />;
}

export function TeamDayWay({ help = [] }: { help?: Help }) {
  return (
    <PlateRow
      data-sx-feature="home_team_day_open"
      href="/organisation/team"
      icon={<UsersRound size={20} strokeWidth={1.75} />}
      tone={help.length ? "late" : undefined}
      name={
        help.length
          ? count(help.length, "needs your help", "need your help")
          : "Day and targets"
      }
      value={
        help.length ? (
          <span className={styles.faces} aria-hidden="true">
            {help.slice(0, FACES).map((row) => (
              <Initials
                key={row.personId}
                name={row.name}
                id={row.personId}
                photo={row.photo}
                size={28}
              />
            ))}
          </span>
        ) : null
      }
    />
  );
}

export function TeamDayCard() {
  const help = useTeamHelp();
  return (
    // A section: Home keeps it above Each seller (team-floor .mineBlock).
    <section aria-label="Team today">
      <Link
        data-sx-feature="home_team_day_open"
        className={`${styles.card} ${styles.team}`}
        href="/organisation/team"
      >
        {help.length ? (
          <span className={styles.faces} aria-hidden="true">
            {help.slice(0, FACES).map((row) => (
              <Initials
                key={row.personId}
                name={row.name}
                id={row.personId}
                photo={row.photo}
                size={36}
              />
            ))}
          </span>
        ) : (
          <span className={styles.icon} aria-hidden="true">
            <UsersRound size={21} strokeWidth={2} />
          </span>
        )}
        <span className={styles.words}>
          <strong>Team today</strong>
          <small>
            {help.length
              ? `${count(help.length, "seller needs", "sellers need")} your help`
              : "Each seller's day and targets"}
          </small>
        </span>
        <ChevronRight size={18} aria-hidden="true" />
      </Link>
    </section>
  );
}

const LABEL: Record<MetricProgress["metric"], string> = {
  calls: "Calls",
  connects: "Connected calls",
  follow_ups: "Follow-ups done",
  meetings: "Meetings",
};
const WHEN = { day: "today", week: "this week" } as const;

export function MyTargetsCard() {
  const mine = useHomeRead("targets:mine", (signal) => readMyTargets(signal));
  const lines = mine.value?.progress.filter((line) => line.target > 0) ?? [];
  if (!lines.length) return null;
  return (
    <section
      className={`${styles.card} ${styles.targets}`}
      aria-labelledby="my-targets"
    >
      <h2 id="my-targets">Your targets</h2>
      <ul>
        {lines.map((line) => {
          const done = line.done >= line.target;
          return (
            <li key={`${line.metric}:${line.period}`}>
              <div className={styles.line}>
                <span>{`${LABEL[line.metric]} ${WHEN[line.period]}`}</span>
                <strong>
                  {done ? (
                    <Check size={16} strokeWidth={3} aria-hidden="true" />
                  ) : null}
                  {`${line.done} of ${line.target}`}
                </strong>
              </div>
              <div
                className={styles.bar}
                data-done={done ? "" : undefined}
                aria-hidden="true"
              >
                <i
                  style={{
                    transform: `scaleX(${Math.min(1, line.done / line.target)})`,
                  }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
