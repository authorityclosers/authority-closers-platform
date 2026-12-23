"use client";

/**
 * The leads behind a number, as proof: when each one asked, when the clock
 * started, when it was called, how late that was in work time, and how it
 * ended. What a buyer said stands under the lead with a play button at that
 * moment of the call. A tap opens the lead; Back returns to the same row, at
 * the same height on the screen.
 */
import { AudioLines, ChevronRight, Clock3 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";

import type { Evidence } from "../coaching/coaching-client";
import { displayName } from "../display-name";
import { handOverLead } from "../leads/lead-handoff";
import { keepOnEntry, leaveAtRow, onEntry } from "../leads/notes/left-at";
import { SlideText } from "../report-library/call-parts";
import { savingData } from "../shell/route-prefetch";
import { DidntLoad } from "../ui/didnt-load";
import { tick } from "../ui/haptics";
import { Avatar, Skeleton } from "../ui/kit";
import { late } from "../ui/late";
import {
  useLeakageLeads,
  type LeakageFilterValues,
  type LeakageLeadsRead,
} from "./leakage-client";
import styles from "./leakage-leads.module.css";
import type { LeakageLead, LeakagePerson } from "./leakage-types";
import {
  count,
  dayOf,
  clockOf,
  leadsWord,
  lostWords,
  resultWords,
  upToOne,
  wayOf,
  WON_BACK,
} from "./reason-words";

// Loaded when a list has something to hear.
const EvidencePlayer = late(() =>
  import("../coaching/evidence-player").then((module) => module.EvidencePlayer),
);

const ROWS = "sxLeakRows";
const TOP = "sxLeakTop";

/** Back from a lead: the rows that were there are asked for again, then the
 *  one that was opened stands where it stood. */
function useSamePlace(
  list: RefObject<HTMLElement | null>,
  { leads, more, busy, failed, loadMore }: LeakageLeadsRead,
) {
  // Read once, before the first rows are drawn: undefined until then.
  const left = useRef<
    { row: string; rows: number; top: number } | null | undefined
  >(undefined);
  useLayoutEffect(() => {
    if (left.current === undefined) {
      const row = onEntry("sxRow");
      left.current = row
        ? {
            row,
            rows: Number(onEntry(ROWS)) || 0,
            top: Number(onEntry(TOP)) || 0,
          }
        : null;
      if (row) leaveAtRow("");
    }
    const place = left.current;
    if (!place || busy || !leads.length) return;
    const row = [
      ...(list.current?.querySelectorAll<HTMLElement>("[data-left-row]") ?? []),
    ].find((item) => item.dataset.leftRow === place.row);
    if (!row && more && leads.length < place.rows) {
      // Asked for once: when they don't come, the list stays as it is, with
      // Try again under it.
      if (failed) left.current = null;
      else loadMore();
      return;
    }
    left.current = null;
    if (!row) return;
    const stand = (top: number) => {
      row.style.scrollMarginTop = `${top}px`;
      row.scrollIntoView?.({ block: "start" });
      row.style.scrollMarginTop = "";
    };
    stand(place.top);
    // The page keeps room of its own under its bar: that much too low.
    const low = Math.round(row.getBoundingClientRect().top - place.top);
    if (low > 0) stand(place.top - low);
  });
}

/** Two moments and what lies between them. */
function Way({
  from,
  to,
  wait,
}: {
  from: { word: string; at: string } | null;
  to: { word: string; at: string | null } | null;
  wait: string | null;
}) {
  return (
    <span className={styles.way}>
      {from ? (
        <span className={styles.end}>
          <small>{from.word}</small>
          <b>{dayOf(from.at)}</b>
          <span>{clockOf(from.at)}</span>
        </span>
      ) : null}
      {wait || to ? (
        <span
          className={styles.wait}
          data-open={to?.at ? undefined : ""}
          data-calm={wait ? undefined : ""}
        >
          <i aria-hidden="true" />
          {wait ? <em>{wait}</em> : null}
        </span>
      ) : null}
      {to ? (
        <span className={styles.end} data-to="">
          <small>{to.at ? to.word : null}</small>
          <b>{to.at ? dayOf(to.at) : to.word}</b>
          {to.at ? <span>{clockOf(to.at)}</span> : null}
        </span>
      ) : null}
    </span>
  );
}

/** A skill's score as five small steps. */
function Score({ score }: { score: number }) {
  return (
    <span className={styles.score}>
      <span aria-hidden="true">
        {[1, 2, 3, 4, 5].map((step) => (
          <i key={step} data-on={step <= Math.round(score) ? "" : undefined} />
        ))}
      </span>
      {upToOne(score)} of 5
    </span>
  );
}

function heardOf(lead: LeakageLead): Evidence | null {
  if (!lead.submission_id || !lead.quote || lead.start_ms === null) return null;
  return {
    submission_id: lead.submission_id,
    recording_id: "",
    source_sha256: "",
    transcript_revision: "",
    created_at: lead.at ?? lead.arrived_at,
    call_label: "",
    segment_id: String(lead.start_ms),
    quote: lead.quote,
    start_ms: lead.start_ms,
    end_ms: lead.end_ms ?? lead.start_ms + 5000,
    observation: lead.quote,
    playable: true,
  };
}

function LeadRow({
  lead,
  reason,
  now,
  asOf,
  workDay,
  person,
  elsewhere,
  onLeave,
}: {
  lead: LeakageLead;
  reason: string;
  now: boolean;
  asOf: string;
  workDay: number;
  person: LeakagePerson | null;
  /** What it says about an earlier problem it counts under. */
  elsewhere: string | null;
  onLeave: (row: HTMLElement | null) => void;
}) {
  const router = useRouter();
  const row = useRef<HTMLLIElement>(null);
  const way = wayOf(lead, reason, { now, asOf, workDay });
  const heard = heardOf(lead);
  const lost = lead.result === "not_paid" ? lostWords(lead.lost_reason) : null;
  return (
    <li ref={row} className={styles.row} data-left-row={lead.lead_id}>
      <button
        type="button"
        className={styles.open}
        data-sx-feature="leakage_leads_open_lead"
        onClick={() => {
          tick();
          onLeave(row.current);
          // Its Back comes back here.
          handOverLead(lead.lead_id, false, null, true);
          router.push("/leads");
        }}
      >
        <span className={styles.who}>
          <strong>
            <SlideText>{displayName(lead.name)}</SlideText>
          </strong>
          <span className={styles.by}>
            {person ? (
              <>
                <Avatar
                  name={displayName(person.name)}
                  photoUrl={person.photo_url}
                  size={18}
                />
                <SlideText>{displayName(person.name)}</SlideText>
              </>
            ) : (
              "No salesperson"
            )}
          </span>
        </span>
        <span className={styles.result} data-result={lead.result}>
          <b>{now ? "Open" : resultWords(lead)}</b>
          {lost ? <small>{lost}</small> : null}
        </span>
        <Way from={way.from} to={way.to} wait={way.wait} />
        {way.score !== null ? <Score score={way.score} /> : null}
        {way.clock || elsewhere ? (
          <span className={styles.note}>
            {way.clock ? (
              <span>
                <Clock3 size={13} aria-hidden="true" />
                {way.clock}
              </span>
            ) : null}
            {elsewhere ? <span>{elsewhere}</span> : null}
          </span>
        ) : null}
      </button>
      {heard ? (
        <ul className={styles.heard} aria-label="What was said">
          <EvidencePlayer evidence={heard} showCall={false} />
        </ul>
      ) : lead.quote ? (
        <p className={styles.said}>“{lead.quote}”</p>
      ) : lead.submission_id ? (
        <Link
          className={styles.call}
          href={`/analysis/calls/${encodeURIComponent(lead.submission_id)}`}
          data-sx-feature="leakage_leads_open_call"
          onClick={() => onLeave(row.current)}
        >
          <AudioLines size={15} aria-hidden="true" />
          Open the call
          <ChevronRight size={14} aria-hidden="true" />
        </Link>
      ) : null}
    </li>
  );
}

function RowsWait({ rows = 5 }: { rows?: number }) {
  return (
    <ul className={styles.rows} aria-busy="true" aria-label="Leads">
      {Array.from({ length: rows }, (_, index) => (
        <li key={index} className={styles.row} aria-hidden="true">
          <span className={styles.open}>
            <span className={styles.who}>
              <Skeleton width="58%" height={16} />
              <Skeleton width="42%" height={12} />
            </span>
            <span className={styles.result}>
              <Skeleton width={76} height={16} />
            </span>
            <span className={styles.way}>
              <Skeleton width={64} height={40} radius={10} />
              <Skeleton width="100%" height={8} radius="pill" />
              <Skeleton width={64} height={40} radius={10} />
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The list itself: `of` is which leads, `split` where an objection's buyers
 *  part into those who got no clear answer and those who did. */
export function LeadProof({
  reason,
  of,
  filters,
  asOf,
  workDay,
  people,
  counts = null,
  split = null,
  onTotal,
  empty = "No leads here in this time.",
}: {
  reason: string;
  of: "affected" | "compared" | "now";
  filters: LeakageFilterValues;
  asOf: string;
  workDay: number;
  people: readonly LeakagePerson[];
  /** The page compares: say which leads count under an earlier problem, in
   *  money where it has an amount. */
  counts?: "money" | "leads" | null;
  split?: { at: number; before: string; after: string } | null;
  /** How many leads the list holds, once it is known. */
  onTotal?: (total: number) => void;
  empty?: ReactNode;
}) {
  const read = useLeakageLeads(reason, of, filters);
  const list = useRef<HTMLUListElement>(null);
  useSamePlace(list, read);
  const { leads, total, more, busy, failed } = read;
  // The rows bring what was said: its player's code comes along with them.
  useEffect(() => {
    if (!savingData()) void EvidencePlayer.load();
  }, []);
  const tell = useRef(onTotal);
  useEffect(() => {
    tell.current = onTotal;
  });
  useEffect(() => {
    if (total !== null) tell.current?.(total);
  }, [total]);
  const leave = (row: HTMLElement | null) => {
    if (!row) return;
    keepOnEntry(ROWS, String(leads.length));
    keepOnEntry(TOP, String(Math.round(row.getBoundingClientRect().top)));
    leaveAtRow(row.dataset.leftRow ?? "");
  };
  if (!leads.length) {
    if (failed)
      return (
        <DidntLoad
          what="The list"
          note="The numbers above are still right."
          onRetry={read.again}
        />
      );
    return busy ? <RowsWait /> : <p className={styles.none}>{empty}</p>;
  }
  const known = new Map(
    [...people, ...read.people].map((person) => [person.person_id, person]),
  );
  const rows = (from: number, to: number) =>
    leads
      .slice(from, to)
      .map((lead) => (
        <LeadRow
          key={lead.lead_id}
          lead={lead}
          reason={reason}
          now={of === "now" && reason !== WON_BACK}
          asOf={asOf}
          workDay={workDay}
          person={(lead.person_id && known.get(lead.person_id)) || null}
          elsewhere={
            split && counts && of === "affected" && !lead.counted
              ? counts === "money"
                ? "Its money counts under another reason"
                : "Counts under another reason"
              : null
          }
          onLeave={leave}
        />
      ));
  // The server puts the ones that count here first; the rest follow under one
  // line instead of a note on every row.
  const first =
    counts && !split && of === "affected"
      ? leads.findIndex((lead) => !lead.counted)
      : -1;
  const cut = split
    ? Math.min(split.at, leads.length)
    : first < 0
      ? leads.length
      : first;
  return (
    <div className={styles.list}>
      <ul className={styles.rows} ref={list} aria-label="Leads">
        {split && cut > 0 ? (
          <li className={styles.part}>
            {split.before} <b>{count(split.at)}</b>
          </li>
        ) : null}
        {rows(0, cut)}
        {split && leads.length > cut ? (
          <li className={styles.part}>
            {split.after}{" "}
            {total === null ? null : <b>{count(total - split.at)}</b>}
          </li>
        ) : first >= 0 ? (
          <li className={styles.part}>
            {counts === "money"
              ? "These had an earlier problem too. Their money counts there."
              : "These had an earlier problem too. They count there."}
          </li>
        ) : null}
        {rows(cut, leads.length)}
      </ul>
      {failed ? (
        <DidntLoad
          what="The next leads"
          note="The ones above are still right."
          onRetry={read.again}
        />
      ) : more ? (
        <button
          type="button"
          className={styles.more}
          data-sx-feature="leakage_leads_more"
          disabled={busy}
          onClick={read.loadMore}
        >
          {busy
            ? "Loading"
            : total === null
              ? "Show more"
              : `Show more, ${leadsWord(total - leads.length)} left`}
        </button>
      ) : null}
    </div>
  );
}
