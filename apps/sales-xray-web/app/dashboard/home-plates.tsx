"use client";

/**
 * What stands on Home's plates for those who run a team (home-rail.tsx): the
 * one person to call now with what else waits under them, and the team's day.
 * Each has one thing to press; what is done or empty is not drawn at all.
 */
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { displayName } from "../display-name";
import { ago, type LeadRow } from "../leads/leads-client";
import { MemberFace } from "../people/member-photos";
import type { Effort, SellerEffort } from "../performance/performance-client";
import { initials } from "../ui/kit";
import { Slide } from "../ui/one/one";
import { HeroCall, HeroWhatsApp } from "./hero-call";
import { indiaClock } from "./hero-order";
import type { HeroData } from "./hero-types";
import { usePlateCount } from "./home-rail";
import styles from "./home-plates.module.css";
import { sellerDay } from "./home-side";
import { Face, type Need } from "./team-floor";

const COUNT = new Intl.NumberFormat("en-IN");
const say = (count: number, one: string, more: string) =>
  count === 1 ? one : more;

const JOB: Record<string, (count: number) => string> = {
  missed: (n) => say(n, "missed call", "missed calls"),
  // Kept whole where it wraps: the joiner is no letter.
  late: (n) => say(n, "late follow-\u2060up", "late follow-\u2060ups"),
  fresh: (n) => say(n, "new lead", "new leads"),
  unowned: (n) => say(n, "lead with no owner", "leads with no owner"),
  gaps: (n) => say(n, "seller on a long break", "sellers on a long break"),
  recordings: (n) =>
    say(n, "call without a recording", "calls without a recording"),
};
/** So many other jobs under the person; the rest are in the whole day. */
const JOBS = 3;

/* ---------- Do now ---------- */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** How long a promised time has passed: "40 min late", "3 days late". */
export function lateBy(at: string | null, now: number): string {
  const minutes = at ? Math.floor((now - Date.parse(at)) / MINUTE) : 0;
  if (minutes < 1) return "Late";
  if (minutes < 60) return `${minutes} min late`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h late`;
  const days = Math.floor((minutes * MINUTE) / DAY);
  return `${days} ${say(days, "day", "days")} late`;
}

export type NowKind = "late" | "fresh";

/** The first person of a list, large, with the way to the next one. Whom one
 *  stood at is kept while the list is read again. */
function Person({
  kind,
  leads,
  now,
  onCall,
  onWrite,
  onOpen,
}: {
  kind: NowKind;
  leads: readonly LeadRow[];
  now: number;
  onCall: (lead: LeadRow) => void;
  onWrite: (lead: LeadRow) => void;
  onOpen: (lead: LeadRow) => void;
}) {
  const [at, setAt] = useState<string | null>(null);
  const [way, setWay] = useState<"next" | "back" | null>(null);
  const found = leads.findIndex((one) => one.lead_id === at);
  const index = Math.max(0, found);
  const lead = leads[index];
  if (!lead) return null;
  const name = displayName(lead.name);
  const owner = lead.owner_name ? displayName(lead.owner_name) : null;
  const go = (by: 1 | -1) => {
    setWay(by > 0 ? "next" : "back");
    setAt(leads[index + by]?.lead_id ?? null);
  };
  const about = lead.interest ?? lead.company ?? lead.city;
  return (
    <div className={styles.person}>
      <div
        key={lead.lead_id}
        className={styles.who}
        data-way={way ?? undefined}
      >
        <button
          type="button"
          className={styles.open}
          data-sx-feature="home_now_lead_open"
          onClick={() => onOpen(lead)}
        >
          <span className={styles.initials} aria-hidden="true">
            {initials(name)}
          </span>
          <span className={styles.lines}>
            <strong>
              <Slide>{name}</Slide>
            </strong>
            {about ? <span className={styles.about}>{about}</span> : null}
          </span>
        </button>
        <p className={styles.facts}>
          <span data-late={kind === "late" ? "" : undefined}>
            {kind === "late"
              ? lateBy(lead.next_action_at, now)
              : `Came ${ago(lead.received_at ?? lead.created_at)}`}
          </span>
          {owner && lead.owner_person_id ? (
            <span className={styles.owner}>
              <MemberFace id={lead.owner_person_id} name={owner} size={20} />
              {owner}
            </span>
          ) : null}
        </p>
      </div>
      <div className={styles.press}>
        <HeroCall
          data-sx-feature="home_hero_job_call"
          data-sx-value="call"
          onClick={() => onCall(lead)}
        >
          Call {name.split(" ")[0]}
        </HeroCall>
        <HeroWhatsApp
          data-sx-feature="home_now_whatsapp"
          aria-label={`WhatsApp ${name}`}
          onClick={() => onWrite(lead)}
        />
      </div>
      {leads.length > 1 ? (
        <div className={styles.turn}>
          <button
            type="button"
            aria-label="Previous person"
            data-sx-feature="home_now_turn"
            data-sx-value="previous"
            disabled={index === 0}
            onClick={() => go(-1)}
          >
            <ChevronLeft size={20} strokeWidth={2.3} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Next person"
            data-sx-feature="home_now_turn"
            data-sx-value="next"
            disabled={index === leads.length - 1}
            onClick={() => go(1)}
          >
            <ChevronRight size={20} strokeWidth={2.3} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}

function JobRow({ job, head = false }: { job: Need; head?: boolean }) {
  return (
    <Link
      href={job.href}
      className={head ? styles.first : styles.job}
      data-sx-feature="home_hero_job_open"
    >
      <b data-late={job.key === "late" && head ? "" : undefined}>
        {COUNT.format(job.count)}
      </b>
      <span>{JOB[job.key]?.(job.count) ?? job.label}</span>
      <ChevronRight size={20} strokeWidth={2.2} aria-hidden="true" />
    </Link>
  );
}

export function NowPlate({
  jobs,
  said,
  late,
  fresh,
  now,
  onCall,
  onWrite,
  onOpen,
}: {
  jobs: readonly Need[];
  /** What the picture Home opened on says already, with a Call of its own. */
  said: NowKind | null;
  late: readonly LeadRow[];
  fresh: readonly LeadRow[];
  now: number;
  onCall: (lead: LeadRow) => void;
  onWrite: (lead: LeadRow) => void;
  onOpen: (lead: LeadRow) => void;
}) {
  const open = jobs.filter(({ key }) => key !== said);
  const people = { late, fresh };
  const first = open.find(
    (job): job is Need & { key: NowKind } =>
      (job.key === "late" || job.key === "fresh") && people[job.key].length > 0,
  );
  const rest = open.filter((job) => job !== first).slice(0, JOBS);
  usePlateCount(first?.count ?? rest[0]?.count ?? 0, first?.key === "late");
  if (!open.length) return null;
  return (
    <section className={styles.now} aria-label="Do now">
      {first ? (
        <>
          <JobRow job={first} head />
          <Person
            key={first.key}
            kind={first.key}
            leads={people[first.key]}
            now={now}
            onCall={onCall}
            onWrite={onWrite}
            onOpen={onOpen}
          />
        </>
      ) : null}
      {rest.length ? (
        <ul className={styles.jobs}>
          {rest.map((job) => (
            <li key={job.key}>
              <JobRow job={job} />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/* ---------- The team's day ---------- */

/** Rows on the plate before the rest is behind it. */
const NAMED = 4;

/** What a seller did today besides calling. */
const doneBy = (one: SellerEffort) => {
  const sides = [one.inbound, one.cold];
  const sum = (key: "interested" | "meetings" | "won") =>
    sides.reduce((all, side) => all + (side[key] ?? 0), 0);
  return {
    interested: sum("interested"),
    meetings: sum("meetings"),
    won: sum("won"),
  };
};

/** A company that sells without phone calls here: none in its last days, and
 *  none today. Its team's day is what its leads did. */
export function withoutCalls(
  company: HeroData["company"],
  calls: number | null,
): boolean {
  if (calls || !company) return false;
  if (!company.called) return company.leads > 0;
  return (
    company.week.length > 0 && company.week.every((day) => day.calls === 0)
  );
}

export function TeamPlate({
  effort,
  company,
  held,
  me,
  now,
  onOpen,
}: {
  effort: Effort | null;
  company: HeroData["company"];
  /** Late follow-ups by seller. */
  held: ReadonlyMap<string, number>;
  me: string | null;
  now: number;
  onOpen: () => void;
}) {
  const people = effort?.sellers ?? [];
  const calls = effort
    ? effort.inbound.attempted + effort.cold.attempted
    : null;
  const taken = effort
    ? effort.inbound.connected + effort.cold.connected
    : null;
  const quiet = withoutCalls(company, calls);
  const team = people.length > 1;
  const alone = effort !== null && !team;
  const title = alone ? "Today" : "Team today";
  const moved = people.map(doneBy);
  const all = (key: "interested" | "meetings" | "won") =>
    moved.reduce((sum, one) => sum + one[key], 0);
  const waits = (one: SellerEffort) => held.get(one.person_id) ?? 0;
  const rank = (one: SellerEffort) => {
    if (!quiet) return sellerDay(one, "all").attempted;
    const did = doneBy(one);
    return did.won * 100 + did.meetings * 10 + did.interested;
  };
  const sellers = [...people].sort(
    (a, b) => rank(b) - rank(a) || waits(b) - waits(a),
  );
  const most = Math.max(1, ...sellers.map(rank));
  const idle = quiet
    ? 0
    : sellers.filter((one) => !sellerDay(one, "all").attempted).length;
  // Nobody has begun: said once, not on every row.
  const still = !quiet && calls === 0;
  const today = company?.week.find((day) => day.day === indiaClock(now).key);
  const figures: { word: string; value: number | null; late?: boolean }[] =
    quiet
      ? [
          { word: "New leads", value: today?.leads ?? null },
          { word: "Interested", value: all("interested") },
          { word: "Meetings", value: all("meetings") },
          { word: "Won", value: all("won") },
        ].filter(({ value }) => value)
      : still
        ? []
        : [
            { word: "Calls", value: calls },
            { word: "Picked up", value: taken },
            ...(team && idle
              ? [{ word: "Not started", value: idle, late: true }]
              : []),
          ];
  const rows = still
    ? sellers.filter(waits)
    : quiet
      ? sellers.filter((one) => rank(one) || waits(one))
      : sellers;
  const name = (one: SellerEffort) =>
    one.person_id === me ? "You" : displayName(one.name);
  const more = rows.length - NAMED;
  return (
    <section
      className={styles.team}
      data-alone={alone ? "" : undefined}
      aria-label={title}
    >
      <button
        type="button"
        className={styles.teamHead}
        aria-expanded={false}
        data-sx-feature="home_hero_team"
        onClick={onOpen}
      >
        <h2>{title}</h2>
        <ChevronRight size={20} strokeWidth={2.3} aria-hidden="true" />
      </button>
      {figures.length ? (
        <dl className={styles.day}>
          {figures.map(({ word, value, late }) => (
            <div key={word} data-late={late ? "" : undefined}>
              <dt>{word}</dt>
              <dd>{value === null ? "–" : COUNT.format(value)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className={styles.quiet}>
          {quiet ? "Nothing has moved yet today" : "No calls yet today"}
        </p>
      )}
      {team && rows.length ? (
        <table className={styles.people}>
          <thead>
            <tr>
              <th scope="col">Seller</th>
              <th scope="col">Today</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, NAMED).map((one) => {
              const day = sellerDay(one, "all");
              const late = waits(one);
              const did = doneBy(one);
              return (
                <tr key={one.person_id}>
                  <th scope="row">
                    <Link
                      href={`/organisation/people/${one.person_id}`}
                      data-sx-feature="home_team_seller_open"
                    >
                      <span className={styles.face} aria-hidden="true">
                        <Face seller={one} />
                      </span>
                      <span className={styles.name}>
                        <Slide>{name(one)}</Slide>
                        {still || !rank(one) ? null : (
                          <i
                            className={styles.bar}
                            style={{ width: `${(rank(one) / most) * 100}%` }}
                            aria-hidden="true"
                          />
                        )}
                      </span>
                    </Link>
                  </th>
                  <td>
                    {quiet ? (
                      did.won ? (
                        <b>{did.won} won</b>
                      ) : did.meetings ? (
                        <b>
                          {did.meetings}{" "}
                          {say(did.meetings, "meeting", "meetings")}
                        </b>
                      ) : did.interested ? (
                        <b>{did.interested} interested</b>
                      ) : null
                    ) : still ? null : day.attempted ? (
                      <b>
                        {COUNT.format(day.attempted)}
                        <small> {say(day.attempted, "call", "calls")}</small>
                      </b>
                    ) : (
                      <b data-late="">Not started</b>
                    )}
                    {late ? (
                      <small data-late="">{COUNT.format(late)} late</small>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
      {team && more > 0 ? (
        <button
          type="button"
          className={styles.rest}
          data-sx-feature="home_hero_team"
          onClick={onOpen}
        >
          {more} more
          <ChevronRight size={18} strokeWidth={2.2} aria-hidden="true" />
        </button>
      ) : null}
    </section>
  );
}
