"use client";

import { useCompanyApp } from "../company-app";
import { useEffect, useState } from "react";
import { everyWhileSeen } from "../ui/while-seen";
import { useWorkspaceAccess } from "../workspace-access";
import { answerAccount } from "./pending-answer";
import {
  afterCallCaptureStates,
  autoCaptureDecline,
  inPhoneApp,
  onPhoneSignal,
  type AutoCaptureItem,
  type NativeCall,
} from "./native-phone";
import {
  CaptureRepair,
  forgetRecorder,
  readPhoneReason,
  type Track,
} from "./auto-capture-state";
import { SteadyWord } from "./steady-word";
import styles from "./wrap-up.module.css";

/**
 * A recording runs from the ring or a little past the goodbye, so a short call's
 * file can be seconds longer than the talk: 15% off, or up to 8 seconds with at
 * least half of the call in the file.
 */
const NEAR_SECONDS = 8;

function lengthFits(file: number, talk: number): boolean {
  const off = Math.abs(file - talk);
  return off <= talk * 0.15 || (off <= NEAR_SECONDS && file * 2 >= talk);
}

/** Never pick the nearest job among repeat calls or a job for another lead. */
export function recordingForCall(
  items: AutoCaptureItem[],
  call: NativeCall,
): AutoCaptureItem | null {
  if (!Number.isFinite(call.startedMs) || call.startedMs <= 0) return null;
  const matches = items.filter(
    (item) =>
      item.leadId === call.leadId &&
      typeof item.stamp === "number" &&
      Number.isFinite(item.stamp) &&
      Math.abs(item.stamp - call.startedMs) <= 90_000,
  );
  if (matches.length !== 1) return null;
  const job = matches[0];
  // The pin clock precedes Android's call-log clock. A unique nearby job still
  // needs the known talk length to fit; unknown/zero calls cannot select it.
  const seconds = call.durationSeconds;
  if (
    seconds === null ||
    !Number.isFinite(seconds) ||
    seconds <= 0 ||
    typeof job.seconds !== "number" ||
    !Number.isFinite(job.seconds) ||
    job.seconds <= 0 ||
    !lengthFits(job.seconds, seconds)
  )
    return null;
  return job;
}

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** Settings pages would leave the question, which must be answered: the same
 *  fix opens over it instead. */
const overQuestion = (fix: Track["fix"]): Track["fix"] =>
  fix?.href?.startsWith("/") ? { label: fix.label, sheet: true } : fix;

export function AfterCallRecording(
  props: React.ComponentProps<typeof LegacyAfterCallRecording>,
) {
  if (useCompanyApp()) return null;
  return <LegacyAfterCallRecording {...props} />;
}

function LegacyAfterCallRecording({ call }: { call: NativeCall }) {
  const workspace = useWorkspaceAccess();
  const identity = answerAccount(workspace?.context);
  if (
    !inPhoneApp() ||
    !identity ||
    (call.identity && call.identity !== identity)
  )
    return null;
  return (
    <RecordingControl
      key={`${identity}:${workspace?.context?.sessionId}:${call.appCallId ?? call.startedMs}:${call.leadId}`}
      call={call}
      identity={identity}
    />
  );
}

function RecordingControl({
  call,
  identity,
}: {
  call: NativeCall;
  identity: string;
}) {
  const [read, setRead] = useState<{
    job: AutoCaptureItem | null;
    unavailable: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<boolean | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    let reading = false;
    const refresh = async () => {
      if (reading) return;
      reading = true;
      try {
        const items = await afterCallCaptureStates(identity);
        if (!active) return;
        // A temporary failure must not remove a known local Undo control.
        setRead((previous) =>
          items === null
            ? (previous ?? { job: null, unavailable: true })
            : { job: recordingForCall(items, call), unavailable: false },
        );
      } finally {
        reading = false;
      }
    };
    void refresh();
    const rest = everyWhileSeen(() => void refresh(), 3_000);
    const stop = onPhoneSignal((event) => {
      if (event === "recordings" || event === "resume") void refresh();
    });
    return () => {
      active = false;
      rest();
      stop();
    };
  }, [call, identity]);
  const job = read?.job;
  const cancelled = reply === true || job?.state === "cancelled";
  const ambiguous =
    call.recordingSkipped === "ambiguous" || job?.state === "ambiguous";
  const ms = job?.recordingMs || call.recording?.durationMs || 0;
  const found = (!!job && !ambiguous) || !!call.recording;
  const canCancel =
    job?.state === "waiting" &&
    job.canCancel === true &&
    !!job.id &&
    reply === null &&
    !cancelled &&
    !ambiguous;
  // No file for a call that is over: the phone is asked why, and nothing is
  // said of it before it has answered.
  const missing =
    !!read && !read.unavailable && !found && !cancelled && !ambiguous;
  const why = missing && call.final;
  const [reason, setReason] = useState<{ track: Track | null } | null>(null);
  useEffect(() => {
    if (!why) return;
    let active = true;
    const look = () =>
      void readPhoneReason(identity).then(
        (track) => active && setReason({ track }),
        () => active && setReason({ track: null }),
      );
    look();
    const stop = onPhoneSignal((event) => {
      if (!["recordings", "resume", "folder", "setup"].includes(event)) return;
      forgetRecorder();
      look();
    });
    return () => {
      active = false;
      stop();
    };
  }, [why, identity]);
  const track = why ? reason?.track : null;
  const decline = async () => {
    if (!job?.id || busy) return;
    setBusy(true);
    setError(false);
    const result = await autoCaptureDecline(job.id, identity);
    setReply(result);
    setError(result === null);
    setBusy(false);
  };
  let message = "Looking for the call recording…";
  if (cancelled) message = "This recording won't be uploaded.";
  else if (ambiguous)
    message =
      "More than one recording matches. Choose the right file yourself.";
  else if (found)
    message = `Recording found${Number.isFinite(ms) && ms > 0 ? ` · ${duration(ms)}` : ""}`;
  else if (read?.unavailable)
    message =
      "Recording controls are unavailable. You can still use Undo on the phone's upload notification.";
  else if (why && reason) message = track?.label ?? "No recording found yet.";
  return (
    <section className={styles.recordingControl} aria-label="Call recording">
      <p role="status">{message}</p>
      {track?.fix ? <CaptureRepair fix={overQuestion(track.fix)} /> : null}
      {ambiguous ||
      (read && !found && !cancelled && !track?.fix && (reason || !why)) ? (
        <small>
          Save how the call went, then add the recording on the lead. No file is
          chosen for you.
        </small>
      ) : null}
      {canCancel ? (
        <>
          <small>
            Choose Don&apos;t upload to keep this recording on your phone.
          </small>
          <button type="button" disabled={busy} onClick={() => void decline()}>
            <SteadyWord
              busy={busy}
              rest="Don't upload"
              going="Stopping upload…"
            />
          </button>
        </>
      ) : null}
      {reply === false ? (
        <small role="status">
          The upload could not be stopped. It may already have started; check
          the recording on the lead.
        </small>
      ) : null}
      {error ? (
        <small role="status">
          Could not stop the upload. Try again before it starts.
        </small>
      ) : null}
    </section>
  );
}
