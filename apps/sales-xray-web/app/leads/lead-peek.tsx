"use client";

/**
 * A lead card's quick look (owner, live bench, 12 Dec 2026: "make this
 * clickable, opens up data related to it"): tapping the source, the time,
 * the owner or the next step on a phone's card opens a small sheet about
 * that one thing, from the row the list already holds, with Open lead under
 * it. Nothing is fetched and nothing changes here.
 */

import { CalendarClock, Clock3, UserRound } from "lucide-react";
import type { ReactNode } from "react";

import { displayName } from "../display-name";
import { Sheet } from "../ui/sheet";
import { Avatar, Button } from "../ui/kit";
import { arrivedAt, fullTime } from "./arrival";
import { StageGlyph } from "./journey/stage-glyph";
import { ago, when, type LeadRow } from "./leads-client";
import styles from "./lead-peek.module.css";
import { SourceMark, sourceKind } from "./source-mark";

export type PeekPart = "source" | "time" | "owner" | "step";

const upFirst = (words: string) =>
  words ? words[0].toLocaleUpperCase() + words.slice(1) : words;

/** The words above say the day; only another year needs the whole date. */
const thisYear = (iso: string) =>
  new Date(iso).getFullYear() === new Date().getFullYear();

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.fact}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function LeadPeek({
  row,
  part,
  open,
  onClose,
  onOpen,
  stageWord,
  stageTone,
  stageMilestone,
  nextWords,
  late,
}: {
  row: LeadRow;
  part: PeekPart;
  open: boolean;
  onClose: () => void;
  onOpen: () => void;
  stageWord: string;
  stageTone?: string;
  stageMilestone?: string;
  /** The card's own next-step words ("Try again · today 6:24 pm"). */
  nextWords: string;
  late: boolean;
}) {
  const first = row.name.trim().split(/\s+/)[0] || row.name;
  const arrived = arrivedAt(row);
  const enquiries = (row.re_enquiry_count ?? 0) + 1;
  const calls = row.calls ?? 0;
  const connected = row.connected_calls ?? 0;
  const callWords =
    calls === 0 ? "None yet" : `${calls} made · ${connected} connected`;
  const hero: Record<
    PeekPart,
    { mark: ReactNode; title: string; sub: string }
  > = {
    source: {
      mark: <SourceMark kind={sourceKind(row)} />,
      title: row.source_label || "Unknown source",
      sub: `Where ${first} came from`,
    },
    time: {
      mark: <Clock3 size={22} aria-hidden="true" />,
      title: upFirst(when(arrived)),
      sub: `${first} came in ${ago(arrived)}`,
    },
    owner: {
      mark: row.owner_name ? (
        <Avatar
          name={row.owner_name}
          photoUrl={row.owner_photo_url}
          size={44}
        />
      ) : (
        <UserRound size={22} aria-hidden="true" />
      ),
      title: row.owner_name ?? "No owner yet",
      sub: row.owner_name ? `Owns ${first}'s lead` : "Nobody has it yet",
    },
    step: {
      mark: (
        <StageGlyph
          kind={row.stage}
          milestone={stageMilestone}
          color={stageTone}
          size={44}
        />
      ),
      title: stageWord,
      sub: nextWords || "No next step yet",
    },
  };
  const top = hero[part];
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={row.name}
      footer={
        <div className={styles.footer}>
          <Button variant="primary" onClick={onOpen}>
            Open lead
          </Button>
        </div>
      }
    >
      <div
        className={styles.peek}
        data-part={part}
        style={stageTone ? ({ "--peek-tone": stageTone } as never) : undefined}
      >
        <div className={styles.hero}>
          <span className={styles.mark}>{top.mark}</span>
          <span className={styles.heroWords}>
            <b>{top.title}</b>
            <small data-late={part === "step" && late ? "" : undefined}>
              {top.sub}
            </small>
          </span>
        </div>
        <dl className={styles.facts}>
          {part === "source" ? (
            <>
              <Fact label="Came in">{fullTime(arrived)}</Fact>
              <Fact label="Enquiries">
                {enquiries === 1 ? "First time" : `${enquiries} times`}
              </Fact>
              {row.latest_source && row.latest_source !== row.source ? (
                <Fact label="Latest from">{row.latest_source}</Fact>
              ) : null}
              {row.last_enquiry_at && enquiries > 1 ? (
                <Fact label="Last enquiry">
                  {upFirst(when(row.last_enquiry_at))}
                </Fact>
              ) : null}
            </>
          ) : null}
          {part === "time" ? (
            <>
              {thisYear(arrived) ? null : (
                <Fact label="Came in">{fullTime(arrived)}</Fact>
              )}
              {!row.owner_name ? (
                <Fact label="Given to a seller">Not yet</Fact>
              ) : row.assigned_at ? (
                <Fact
                  label={`Given to ${displayName(row.owner_name).split(" ")[0]}`}
                >
                  {upFirst(when(row.assigned_at))}
                </Fact>
              ) : null}
              <Fact label="Last call">
                {row.last_contact_at
                  ? upFirst(when(row.last_contact_at))
                  : "No call yet"}
              </Fact>
            </>
          ) : null}
          {part === "owner" ? (
            <>
              {row.assigned_at ? (
                <Fact label="Given to them">
                  {upFirst(when(row.assigned_at))}
                </Fact>
              ) : null}
              <Fact label="Calls">{callWords}</Fact>
              {row.last_result_label ? (
                <Fact label="Last call">{row.last_result_label}</Fact>
              ) : null}
            </>
          ) : null}
          {part === "step" ? (
            <>
              <Fact label="Next">
                <CalendarClock size={14} aria-hidden="true" />{" "}
                {row.next_action_at
                  ? upFirst(when(row.next_action_at))
                  : "Not set"}
                {late ? <span className={styles.late}>Late</span> : null}
              </Fact>
              <Fact label="Tries">{row.attempts ?? 0}</Fact>
              <Fact label="Calls">{callWords}</Fact>
              {row.missed_calls ? (
                <Fact label="Missed calls">{row.missed_calls}</Fact>
              ) : null}
              {row.last_result_label ? (
                <Fact label="Last call">{row.last_result_label}</Fact>
              ) : null}
            </>
          ) : null}
        </dl>
      </div>
    </Sheet>
  );
}
