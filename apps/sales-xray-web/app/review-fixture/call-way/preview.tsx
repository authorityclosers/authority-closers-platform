"use client";

/** A made-up call's way to its report, every state at once: the Saved screen's
 *  card, the line a call carries on its lead, then the two lists of calls. */

import type { LibrarySubmission } from "../../acquisition-client";
import { CallRows, type CallRow } from "../../calls/call-rows";
import type { CallReady } from "../../calls/ready-state";
import { RecentCallsList } from "../../dashboard/recent-calls";
import { CallTrack, type Track } from "../../leads/auto-capture-state";
import type { ReportStep } from "../../leads/report-step";
import { CallReportProgress } from "../../leads/wrap-up";
import styles from "./preview.module.css";

const found = { stuck: false, recording: "arrived" } as const;
const making: Track = { ...found, done: 4, label: "Analysing" };
const ready: Track = { ...found, done: 6, label: "Report ready" };
const at = (step: number, etaSeconds: number): ReportStep => ({
  step,
  etaSeconds,
  state: "making",
});

const card: { track: Track | null; step?: ReportStep }[] = [
  { track: { ...found, done: 3, label: "Uploading" } },
  { track: making },
  { track: making, step: at(0, 110) },
  { track: making, step: at(1, 60) },
  { track: making, step: at(2, 20) },
  { track: ready },
  { track: { ...making, stuck: true } },
  { track: null },
];

const line: Track[] = [
  {
    done: 0,
    stuck: false,
    label: "Waiting for recording",
    recording: "waiting",
  },
  { ...found, done: 2, label: "Waiting to upload" },
  { ...found, done: 3, label: "Uploading" },
  making,
  ready,
  {
    ...found,
    done: 2,
    stuck: true,
    label: "Waiting for analysis minutes · your owner or an admin can add them",
  },
];

const id = (n: number) => `00000000-0000-4000-8000-00000000090${n}`;
const NAMES = ["Asha Example", "Ravi Sample", "Meera Fictional"];
const phone: CallRow[] = (
  [
    { id: id(0), state: "reading", etaSeconds: 100 },
    { id: id(1), state: "ready", etaSeconds: null },
    { id: null, state: "no_recording", etaSeconds: null },
  ] satisfies CallReady[]
).map((ready, n) => ({
  key: id(n),
  name: NAMES[n],
  at: `2026-12-22T0${9 - n}:30:00Z`,
  line: "You called · 3:12",
  kind: "outgoing",
  report: ready.id,
  leadId: null,
  ready,
}));
const recent = ["processing", "completed", "held"].map((state, n) => ({
  id: id(n),
  createdAt: `2026-12-22T0${9 - n}:30:00Z`,
  durationSeconds: 192,
  label: { displayName: NAMES[n], revision: 1 },
  hasReport: state === "completed",
  state,
})) as unknown as LibrarySubmission[];

export function CallWayPreview() {
  return (
    <main className={styles.main}>
      {card.map(({ track, step }, index) => (
        <CallReportProgress
          key={index}
          first="Taylor"
          track={track}
          step={step}
        />
      ))}
      <div className={styles.lines}>
        {line.map((track) => (
          <CallTrack key={track.label} track={track} links={false} />
        ))}
      </div>
      <CallRows
        rows={phone}
        now={new Date("2026-12-22T12:00:00Z")}
        label="Your calls"
        states
      />
      <div className={styles.recent}>
        <RecentCallsList calls={recent} />
      </div>
    </main>
  );
}
