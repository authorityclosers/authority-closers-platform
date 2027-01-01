"use client";
import { useCompanyApp } from "../company-app";
import Link from "next/link";
import { useEffect, useState } from "react";
import { everyWhileSeen } from "../ui/while-seen";
import {
  autoCaptureAnalyseNow,
  autoCaptureStates,
  onPhoneSignal,
  openDialer,
  pickRecordingsFolder,
  recorderOpen,
  recordingHealth,
  setupStatus,
  type AutoCaptureItem,
  type RecorderProfile,
  type RecordingHealth,
  type SetupStatus,
} from "./native-phone";
import { readCaptureGuard, type CaptureCall } from "./capture-guard-client";
import { useWorkspaceAccess } from "../workspace-access";
import { CallRecordingAttach } from "./call-recording-attach";
import { PLAY_LISTING } from "../app-compatibility-provider";
import { RecordingFix } from "../capture-guard/recording-fix";
import { VoiceMark, type VoiceMarkState } from "../voice-stage/voice-mark";
import styles from "../capture-guard/capture-guard.module.css";

const labels: Record<string, string> = {
  waiting: "Waiting for recording",
  unavailable: "Recording status unavailable",
  uploading: "Uploading",
  uploaded: "Uploaded",
  analysing: "Analysing",
  report_ready: "Report ready",
  // Under the short-call rule (owner, 21 Oct 2026): done, with no report.
  short_call: "Short call · transcript and lead details",
  missing: "No recording after 30 minutes",
  cancelled: "Upload cancelled",
  // The phone couldn't say why: never phone setup, which isn't the cause.
  held: "Upload paused · add its recording by hand on the lead",
};
// Why the phone holds a call (app builds with autoCaptureHealth, 30 Oct 2026); it uploads by itself once fixed.
// The ones with Upload the server didn't take by itself: Call uploads has the seller's own Upload for them.
const holds: Record<string, { label: string; href: string; fix?: string }> = {
  profile: {
    label: "Waiting · complete your profile",
    href: "/settings/profile",
  },
  allowance: {
    // Who can fix it, never prices (owner's rule); the call waits on the phone.
    label: "Waiting for analysis minutes · your owner or an admin can add them",
    href: "/settings/call-uploads",
  },
  signed_out: {
    label: "Waiting · this phone was signed out",
    href: "/settings/call-uploads",
    fix: "Turn uploads on",
  },
  workspace: {
    label: "Waiting · switch to your organisation",
    href: "/settings/call-uploads",
  },
  folder: {
    label: "Waiting · pick the recordings folder",
    href: "/settings/call-uploads",
  },
  network: {
    label: "Waiting · phone blocks background uploads",
    href: "/settings/call-uploads",
  },
  access: {
    label: "Waiting · tried again every hour",
    href: "/settings/call-uploads",
  },
  consent: {
    label: "Paused · automatic uploads are off",
    href: "/settings/call-uploads",
  },
  notices: {
    label: "Paused · upload notices are off",
    href: "/settings/call-uploads",
  },
  terms: {
    label: "Waiting · agree to the new upload terms",
    href: "/settings/call-uploads",
  },
  calls: {
    label: "Waiting · allow call history",
    href: "/settings/call-uploads",
  },
  off: {
    label: "Paused · uploads are off",
    href: "/settings/call-uploads",
  },
  hours: {
    label: "Not uploaded · outside work hours",
    href: "/settings/call-uploads",
    fix: "Upload",
  },
  before_lead: {
    label: "Not uploaded · made before this lead was added",
    href: "/settings/call-uploads",
    fix: "Upload",
  },
  no_lead: {
    label: "Not uploaded · no owner, or two leads share this number",
    href: "/settings/call-uploads",
    fix: "Upload",
  },
  pick: {
    label: "Not uploaded · not clear which call this recording is",
    href: "/settings/call-uploads",
    fix: "Upload",
  },
  refused: {
    label: "Not uploaded · not accepted by the server",
    href: "/settings/call-uploads",
    fix: "Upload",
  },
  expired: {
    label: "Too old to upload by itself",
    href: "/settings/call-uploads",
  },
};
export function CaptureStateLabel({
  state,
  attention = false,
  hold,
}: {
  state: string;
  attention?: boolean;
  /** Why the phone holds this call (newer app builds). */
  hold?: string | null;
}) {
  const held = state === "held" && hold ? holds[hold] : undefined;
  return (
    <span className={styles.state} data-missing={state === "missing"}>
      <small role="status">
        {held?.label ?? labels[state]}
        {attention ? " · Analysis needs attention" : ""}
      </small>
      {held && hold !== "allowance" ? (
        <Link href={held.href}>
          {hold === "profile" ? "Open Profile" : (held.fix ?? "Fix uploads")}
        </Link>
      ) : held || state === "held" ? null : state === "missing" ||
        state === "cancelled" ? (
        <RecordingFix label="Fix recording" />
      ) : null}
    </span>
  );
}
/** Every call's way to its Report (owner, 30 Oct 2026: "I need each single call getting tracked"):
 *  dialled, recorded, matched, waiting, uploaded, analysing, report ready. */
export type Track = {
  /** Stable call ownership keeps an active attachment alive through status refreshes. */
  target?: { leadId: string; eventId: string };
  /** The local queue has the exact recording and supports an explicit start. */
  analyse?: { id: string; eventId: string };
  /** The last step done (0 = dialled, 6 = report ready); the next one is where the call is, or is stuck. */
  done: number;
  label: string;
  stuck: boolean;
  /** Finished before the last step: a short call has a transcript and no report. */
  ended?: boolean;
  /** The recording stays local, or needs an explicit file pick. */
  cancelled?: boolean;
  manualPick?: boolean;
  /** No recorder is available; this is not an ambiguous file match. */
  noRecorder?: boolean;
  /**
   * sheet: the recording check opens over the call (Back returns to it); run:
   * a phone screen opens; else a link.
   */
  fix?: {
    label: string;
    href?: string;
    sheet?: boolean;
    run?: () => void;
    attach?: { leadId: string; eventId: string };
  };
  /** Where the recording is (competitor teardown #7): said first on the row. */
  recording?: "arrived" | "waiting" | "not found";
};
const setupFix = {
  label: "Fix recording",
  href: "/settings/call-uploads",
  sheet: true,
};

/**
 * Google's Phone app keeps call recordings inside itself (RecorderRules
 * "private"), so on such a phone a lead call's recording never arrives by
 * itself (owner, 3 Nov 2026: his OnePlus calls said "Waiting for recording"
 * for two hours). The row says so, with the one way to get it.
 */
export type PrivateRecorder = Readonly<{
  /** Another Phone app on this phone that saves recordings Sales X-Ray reads. */
  switchTo: string | null;
  /** This app build takes a recording shared to it from the Phone app. */
  share: boolean;
}>;
export const PRIVATE_LABEL = "This phone's Phone app keeps recordings private";
export function privateRecorder(
  recorder: RecorderProfile | null,
): PrivateRecorder | null {
  if (recorder?.kind !== "private") return null;
  return { switchTo: recorder.switchTo, share: recorder.shareTarget === true };
}
function privateTrack(recorder: PrivateRecorder): Track {
  return {
    done: 0,
    label: PRIVATE_LABEL,
    stuck: false,
    fix: recorder.switchTo
      ? {
          label: `Switch to ${recorder.switchTo}`,
          run: () => void recorderOpen("defaultDialer"),
        }
      : recorder.share
        ? // The call's recording, then its Share, then Sales XRay.
          { label: "Share the recording to Sales XRay", run: openDialer }
        : {
            label: "Update Sales XRay to share recordings",
            href: PLAY_LISTING,
          },
  };
}
/**
 * A phone whose Phone app saves recordings to a folder (or one Sales X-Ray doesn't know): 3 minutes
 * on with no file, the row names the fix instead of waiting (orchestrator, 3 Nov 2026: the owner's
 * OnePlus said "Waiting for recording", with no reason, for two hours).
 */
export type FolderRecorder = Readonly<{
  /** None of the known folders is on this phone and none is picked: pick it (the picker opens there). */
  pick: boolean;
  /** Account-scoped native evidence; never infer recorder-off from missing files. */
  health?: RecordingHealth | null;
}>;
export const NO_FILE_AFTER_MS = 3 * 60_000;
export function folderRecorder(
  status: SetupStatus | null,
): FolderRecorder | null {
  if (!status?.recorder || status.recorder.kind === "private") return null;
  return {
    pick:
      !status.folderPicked &&
      status.recorder.folders.every((folder) => folder.state === "missing"),
  };
}
export const HEALTH_MAX_AGE_MS = 2 * 60_000;
type CallOnLead = Pick<CaptureCall, "lead_id" | "event_id">;
function folderTrack(
  folder: FolderRecorder,
  now: number,
  call: CallOnLead,
): Track {
  const snapshot = folder.health;
  const health =
    snapshot &&
    Number.isFinite(snapshot.checkedAt) &&
    snapshot.checkedAt > 0 &&
    snapshot.checkedAt <= now &&
    now - snapshot.checkedAt <= HEALTH_MAX_AGE_MS
      ? snapshot
      : null;
  const base = { done: 0, label: "No recording yet", stuck: false };
  if (health?.state === "no_recorder")
    return {
      ...base,
      label: "This phone has no call recorder",
      noRecorder: true,
      fix: call.lead_id
        ? {
            label: "Attach a recording",
            attach: { leadId: call.lead_id, eventId: call.event_id },
          }
        : undefined,
    };
  // Folder/permission repair leads; only an explicit fresh off reading can name Auto record.
  if (health?.fix === "folder")
    return {
      ...base,
      label:
        health.state === "permission_lost"
          ? "Recordings folder access lost"
          : "Check your recordings folder",
      fix: { label: "Choose folder", run: () => void pickRecordingsFolder() },
    };
  if (health?.state === "permission_lost")
    return {
      ...base,
      label: "Call history access lost",
      fix: { ...setupFix, label: "Check phone access" },
    };
  if (health?.state === "third_party_dialer")
    return {
      ...base,
      label: "This Phone app cannot save call recordings",
      fix: {
        label: "Switch Phone app",
        run: () => void recorderOpen("defaultDialer"),
      },
    };
  if (health?.state === "off")
    return {
      ...base,
      label: "Automatic uploads are off",
      fix: { label: "Turn uploads on", href: "/settings/call-uploads" },
    };
  if (health?.state === "not_recording" && health.cause === "recorder_off")
    return {
      ...base,
      label: "No recording yet · Auto record is off",
      fix: {
        label: "Turn on Auto record",
        run: () => void recorderOpen("settings"),
      },
    };
  // Even a readable empty folder says nothing about the recorder setting.

  return {
    done: 0,
    label: "No recording yet",
    stuck: false,
    fix: folder.pick
      ? {
          label: "Pick your recordings folder",
          run: () => void pickRecordingsFolder(),
        }
      : {
          ...setupFix,
          label: "Check recording",
        },
  };
}
/** What the phone knows for certain stops this recording, right after the call: no need to
 *  wait for a file to say it (the Saved screen). Null when it may still be coming. */
export function knownReason(
  folder: FolderRecorder | null,
  call: CallOnLead | null,
  now = Date.now(),
): Track | null {
  const health = folder?.health;
  const certain =
    health?.state === "permission_lost" ||
    health?.state === "third_party_dialer" ||
    health?.state === "off" ||
    health?.fix === "folder" ||
    (health?.state === "not_recording" && health.cause === "recorder_off");
  if (!folder || !call || !certain) return null;
  // An old reading says no more than "no recording yet".
  const track = folderTrack(folder, now, call);
  return track.label === "No recording yet" ? null : track;
}
/**
 * The phone's queue (app builds with autoCaptureHealth add a hold reason) and the capture guard's
 * receipts. A hold says why a call waits, so it leads; then server receipts, which outrank a stale
 * native queue; missing stays visible after the deadline. A recording that can't come from a
 * private Phone app says so instead of waiting.
 */
export function trackFor(
  native: AutoCaptureItem | null,
  server: CaptureCall | null,
  unavailable = false,
  recorder: PrivateRecorder | null = null,
  folder: FolderRecorder | null = null,
  now = Date.now(),
): Track | null {
  const track = captureTrack(
    native,
    server,
    unavailable,
    recorder,
    folder,
    now,
  );
  return track && server?.lead_id
    ? { ...track, target: { leadId: server.lead_id, eventId: server.event_id } }
    : track;
}

function captureTrack(
  native: AutoCaptureItem | null,
  server: CaptureCall | null,
  unavailable: boolean,
  recorder: PrivateRecorder | null,
  folder: FolderRecorder | null,
  now: number,
): Track | null {
  const arrived = "arrived" as const;
  if (server?.state === "report_ready")
    return {
      done: 6,
      label: "Report ready",
      stuck: false,
      recording: arrived,
    };
  if (server?.state === "short_call")
    return {
      done: 5,
      label: labels.short_call,
      stuck: false,
      ended: true,
      recording: arrived,
    };
  if (server?.attention)
    return {
      done: 4,
      label: "Analysis stopped · the AC team sees it in Health",
      stuck: true,
      recording: arrived,
    };
  if (server?.state === "analysing")
    return { done: 4, label: "Analysing", stuck: false, recording: arrived };
  if (server?.state === "uploaded")
    return { done: 4, label: "Uploaded", stuck: false, recording: arrived };
  if (native?.state === "held") {
    const held = native.hold ? holds[native.hold] : undefined;
    return {
      done: 2,
      label: held?.label ?? labels.held,
      stuck: true,
      recording: arrived,
      // Minutes are the owner's to add, and a hold the phone can't explain
      // isn't fixed in phone setup: no Fix for either (Redmi QA, 10 Nov 2026).
      fix:
        held && native.hold !== "allowance"
          ? {
              label:
                native.hold === "profile"
                  ? "Open Profile"
                  : (held.fix ?? "Fix uploads"),
              href: held.href,
              // Privacy's checks open over the call; the profile is its own page.
              sheet: held.href.startsWith("/settings/privacy#"),
            }
          : undefined,
    };
  }
  if (native?.state === "cancelled")
    return {
      done: 2,
      label: "Upload cancelled · the recording stays on the phone",
      cancelled: true,
      stuck: true,
      recording: arrived,
      fix: setupFix,
    };
  if (native?.state === "ambiguous")
    return {
      done: 0,
      label: "Choose the recording for this call",
      stuck: true,
      manualPick: true,
      recording: "waiting",
    };
  if (native?.state === "report_ready")
    return { done: 6, label: "Report ready", stuck: false, recording: arrived };
  if (native?.state === "analysing")
    return { done: 4, label: "Uploaded", stuck: false, recording: arrived };
  if (native?.state === "uploading")
    return { done: 3, label: "Uploading", stuck: false, recording: arrived };
  if (native?.state === "waiting")
    return {
      done: 2,
      label: "Waiting to upload",
      stuck: false,
      recording: arrived,
      analyse:
        native.canAnalyse &&
        native.id &&
        native.eventId &&
        (!server || server.event_id === native.eventId)
          ? { id: native.id, eventId: native.eventId }
          : undefined,
    };
  if (server?.recording_expected === false) return null;
  const health = folder?.health;
  if (
    folder &&
    health?.state === "no_recorder" &&
    health.checkedAt > 0 &&
    health.checkedAt <= now &&
    now - health.checkedAt <= HEALTH_MAX_AGE_MS &&
    (server?.state === "missing" || server?.state === "waiting")
  )
    return folderTrack(folder, now, server);
  if (
    recorder &&
    !native &&
    (server?.state === "missing" || server?.state === "waiting")
  )
    return privateTrack(recorder);
  if (
    folder &&
    !native &&
    (server?.state === "missing" || server?.state === "waiting") &&
    now - Date.parse(server.at) >= NO_FILE_AFTER_MS
  )
    return folderTrack(folder, now, server);
  // No recording 30 minutes on: a call that ended without one, said calmly with its way to
  // add it, never "Stuck" in red (persona QA, 31 Oct 2026: it shouted two days later).
  if (server?.state === "missing")
    return {
      done: 0,
      label: labels.missing,
      stuck: false,
      ended: true,
      fix: setupFix,
      recording: "not found",
    };
  if (server?.state === "waiting")
    return {
      done: 0,
      label: labels.waiting,
      stuck: false,
      recording: "waiting",
    };
  if (unavailable) return { done: -1, label: labels.unavailable, stuck: false };
  return null;
}

/** How the call's voice looks: at work while its recording is sent and heard,
 *  settled once that is done, at rest while it waits. */
function trackVoice(track: Track): VoiceMarkState {
  if (track.stuck) return "rest";
  if (track.done >= 6 || (track.ended && track.recording === "arrived"))
    return "done";
  return track.done === 3 || track.done === 4 ? "working" : "rest";
}

/** The call's own words: the recording once it is found, then only what happens with it. */
function trackWords({ recording, done, stuck, label }: Track): string {
  if (recording === "not found") return "No recording";
  return recording === "arrived" && done === 2 && !stuck
    ? `Recording found · ${label[0].toLowerCase()}${label.slice(1)}`
    : label;
}

/** Where the call is on its way to a Report, in one line, and its one fix. links: false inside a row that is a link. */
export function CallTrack({
  track,
  links = true,
}: {
  track: Track;
  links?: boolean;
}) {
  return (
    <span
      className={styles.track}
      data-stuck={track.stuck || undefined}
      data-missing={track.stuck && track.done === 0 ? "true" : undefined}
    >
      <small role="status">
        {track.done >= 0 ? (
          <VoiceMark state={trackVoice(track)} className={styles.voice} />
        ) : null}
        <span>{trackWords(track)}</span>
      </small>
      {links ? (
        <CaptureRepair
          fix={track.fix}
          target={track.target}
          analyse={track.analyse}
        />
      ) : null}
    </span>
  );
}

/** The same repair in a call row and the saved-call report card. */
export function CaptureRepair({
  fix,
  target,
  analyse,
}: {
  fix?: Track["fix"];
  target?: Track["target"];
  analyse?: Track["analyse"];
}) {
  const call = target ?? fix?.attach;
  const repair = fix?.attach ? null : fix?.sheet ? (
    <RecordingFix label={fix.label} />
  ) : fix?.run ? (
    <PhoneFix label={fix.label} run={fix.run} />
  ) : fix?.href ? (
    <Link className={styles.fix} href={fix.href}>
      {fix.label}
    </Link>
  ) : null;
  return (
    <>
      {call ? <CallRecordingAttach {...call} visible={!!fix?.attach} /> : null}
      {repair}
      {analyse ? <AnalyseQueued key={analyse.id} {...analyse} /> : null}
    </>
  );
}

function AnalyseQueued({ id, eventId }: NonNullable<Track["analyse"]>) {
  const access = useWorkspaceAccess();
  const identity =
    access?.status === "ready" && access.authenticated && access.context
      ? `${access.context.tenantId}:${access.context.personId}`
      : null;
  const [state, setState] = useState<"ready" | "sending" | "queued" | "error">(
    "ready",
  );
  if (!identity) return null;
  return (
    <button
      className={styles.fix}
      type="button"
      disabled={state === "sending" || state === "queued"}
      onClick={async (event) => {
        event.preventDefault();
        event.stopPropagation();
        setState("sending");
        setState(
          (await autoCaptureAnalyseNow(id, eventId, identity))
            ? "queued"
            : "error",
        );
        look();
      }}
    >
      {state === "sending"
        ? "Starting…"
        : state === "queued"
          ? "Queued for analysis"
          : state === "error"
            ? "Try Analyse again"
            : "Analyse this call’s recording"}
    </button>
  );
}

/** A phone screen from a call row, which may itself be a link: the screen, not the row. */
function PhoneFix({ label, run }: { label: string; run: () => void }) {
  return (
    <button
      type="button"
      className={styles.fix}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        run();
      }}
    >
      {label}
    </button>
  );
}

type Evidence = {
  native: AutoCaptureItem | null;
  server: CaptureCall | null;
  unavailable: boolean;
  recorder: PrivateRecorder | null;
  folder: FolderRecorder | null;
};
type PhoneRecorder = {
  recorder: PrivateRecorder | null;
  folder: FolderRecorder | null;
};
// The Phone app this phone records with, read once and again at each return to the app (the
// seller may have switched it), not every 30 s: the phone counts its recordings to answer.
let recorderRead: Promise<PhoneRecorder> | null = null;
let recorderReadAt = 0;
let recorderRevision = 0;
function readRecorder(): Promise<PhoneRecorder> {
  if (Date.now() - recorderReadAt > HEALTH_MAX_AGE_MS) recorderRead = null;
  if (!recorderRead) {
    recorderReadAt = Date.now();
    recorderRead = setupStatus()
      .then((status) => ({
        recorder: privateRecorder(status?.recorder ?? null),
        folder: folderRecorder(status),
      }))
      .catch(() => ({ recorder: null, folder: null }));
  }
  return recorderRead;
}
/** Re-read after setup changes, return to the app, or the last observer leaves. */
export function forgetRecorder(): void {
  recorderRevision++;
  recorderRead = null;
}
/**
 * What this phone says stops the recording of the call just made, before the
 * server knows the call (the question's own screen): the same reasons, in the
 * same words, as the Saved screen. Null when it knows none, or didn't answer.
 */
export async function readPhoneReason(identity: string): Promise<Track | null> {
  const [{ recorder, folder }, health] = await Promise.all([
    readRecorder(),
    recordingHealth(identity),
  ]);
  const call = { lead_id: "", event_id: "" };
  const known = health ? { pick: folder?.pick ?? false, health } : folder;
  if (known && health?.state === "no_recorder") {
    const track = folderTrack(known, Date.now(), call);
    if (track.noRecorder) return track;
  }
  return recorder ? privateTrack(recorder) : knownReason(known, call);
}
type Watch = {
  eventId: string;
  identity: string | null;
  listeners: Set<(evidence: Evidence) => void>;
};
// Snapshot subscriptions, not just ids: a late read cannot reach a new account or remount.
const watchers = new Map<string, Watch>();
let reading: Promise<void> | null = null;
let again = false;
let stopTimer: (() => void) | null = null;
let stopSignal: (() => void) | null = null;
async function readAll(): Promise<void> {
  const revision = recorderRevision;
  const subscriptions = [...watchers.entries()];
  const ids = [...new Set(subscriptions.map(([, watch]) => watch.eventId))];
  if (!ids.length) return;
  const identities = [
    ...new Set(subscriptions.map(([, watch]) => watch.identity)),
  ];
  const [items, recent, phone, healthReads] = await Promise.all([
    autoCaptureStates(),
    readCaptureGuard(),
    readRecorder(),
    Promise.all(
      identities.map(
        async (identity) =>
          [
            identity,
            identity ? await recordingHealth(identity) : null,
          ] as const,
      ),
    ),
  ]);
  const healthByAccount = new Map(healthReads);
  // An older call than the guard's week is read on its own.
  const older = recent
    ? ids.filter((id) => !recent.calls.some((call) => call.event_id === id))
    : [];
  const extra = await Promise.all(older.map((id) => readCaptureGuard(id)));
  const calls = [
    ...(recent?.calls ?? []),
    ...extra.flatMap((read) => read?.calls ?? []),
  ];
  if (revision !== recorderRevision) {
    again = true;
    return;
  }
  for (const [key, watch] of subscriptions) {
    if (watchers.get(key) !== watch) continue;
    const id = watch.eventId;
    const health = healthByAccount.get(watch.identity);
    const evidence: Evidence = {
      native: items.find((item) => item.eventId === id) ?? null,
      server: calls.find((call) => call.event_id === id) ?? null,
      unavailable: recent === null,
      ...phone,
      folder: health
        ? { pick: phone.folder?.pick ?? false, health }
        : phone.folder,
    };
    watch.listeners.forEach((tell) => tell(evidence));
  }
}
function look(): void {
  if (reading) {
    again = true;
    return;
  }
  reading = readAll()
    .catch(() => undefined)
    .finally(() => {
      reading = null;
      if (again) {
        again = false;
        look();
      }
    });
}
export function watchCapture(
  eventId: string,
  tell: (evidence: Evidence) => void,
  identity: string | null = null,
): () => void {
  const key = JSON.stringify([identity, eventId]);
  const watch: Watch = watchers.get(key) ?? {
    eventId,
    identity,
    listeners: new Set(),
  };
  const set = watch.listeners;
  set.add(tell);
  watchers.set(key, watch);
  if (!stopTimer) {
    stopTimer = everyWhileSeen(look, 30_000);
    stopSignal = onPhoneSignal((signal) => {
      if (["recordings", "resume", "folder", "setup"].includes(signal)) {
        forgetRecorder();
        look();
      }
    });
  }
  look();
  return () => {
    set.delete(tell);
    if (!set.size) watchers.delete(key);
    if (!watchers.size && stopTimer) {
      stopTimer();
      stopTimer = null;
      stopSignal?.();
      stopSignal = null;
      forgetRecorder();
    }
  };
}

/** A lead call's state line. links: false in a row that is itself a link (Calls, Home). */
export function AutoCaptureState(
  props: React.ComponentProps<typeof LegacyAutoCaptureState>,
) {
  if (useCompanyApp()) return null;
  return <LegacyAutoCaptureState {...props} />;
}

function LegacyAutoCaptureState({
  eventId,
  links = true,
  connected,
  confirmation,
}: {
  eventId?: string | null;
  links?: boolean;
  connected?: boolean | null;
  confirmation?: string | null;
}) {
  const access = useWorkspaceAccess();
  const identity =
    access?.status === "ready" && access.authenticated && access.context
      ? `${access.context.tenantId}:${access.context.personId}`
      : null;
  const noRecording = confirmation === "call_log" && connected === false;
  const [shown, setShown] = useState<{
    id: string;
    identity: string | null;
    track: Track | null;
  } | null>(null);
  useEffect(() => {
    if (!eventId || noRecording) return;
    return watchCapture(
      eventId,
      (evidence) =>
        setShown({
          id: eventId,
          identity,
          track: trackFor(
            evidence.native,
            evidence.server,
            evidence.unavailable,
            evidence.recorder,
            evidence.folder,
          ),
        }),
      identity,
    );
  }, [eventId, noRecording, identity]);
  const track =
    shown && eventId && shown.id === eventId && shown.identity === identity
      ? shown.track
      : null;
  // In a list, a call with no evidence says nothing (an older app, or no capture here).
  if (noRecording || !track || (!links && track.done < 0)) return null;
  return <CallTrack track={track} links={links} />;
}
