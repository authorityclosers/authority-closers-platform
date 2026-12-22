"use client";

/** A made-up call's way to its report, every state at once: the Saved screen's
 *  card, then the line a call carries in a list. */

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
    </main>
  );
}
