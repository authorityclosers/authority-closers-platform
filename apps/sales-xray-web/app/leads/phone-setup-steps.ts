/**
 * What "Set up this phone" still has to ask, from the phone's setup status:
 * its own module, so first-run onboarding can decide without loading the
 * flow's screens (cold start, 24 Oct 2026). phone-setup-flow.tsx re-exports it.
 */
import type { CallRecorderStatus, SetupStatus } from "./native-phone";

export type FlowStep =
  | "calls"
  | "notifications"
  | "recordings"
  | "battery"
  | "autostart"
  | "callLog"
  | "recorder";

export const done = (status: SetupStatus, key: string) =>
  status.checks[key] === true;

/** MIUI and HyperOS show their recordings only with All files access (download builds). */
export const allFiles = (status: SetupStatus) =>
  status.needsAllFiles && status.allFilesSupported;

/** The Play build picks the recordings folder instead (S8). */
export const folderPick = (status: SetupStatus) =>
  status.needsAllFiles &&
  !status.allFilesSupported &&
  status.folderPickSupported;

/** A recordings folder was picked: Call recordings is done, as the checklist says. */
export const folderChosen = (status: SetupStatus) =>
  status.folderPickSupported && status.folderPicked;

/** The only dialler is Google's Phone app, which keeps its recordings to itself. */
export const privateDialler = (status: SetupStatus) =>
  status.recorder?.kind === "private";

const PRIVATE_SEEN = "sales-xray:private-dialler-seen";

/** The private-recordings screen was shown once on this phone. */
export function privateDiallerSeen(): boolean {
  try {
    return window.localStorage.getItem(PRIVATE_SEEN) === "1";
  } catch {
    return false;
  }
}

export function markPrivateDiallerSeen() {
  try {
    window.localStorage.setItem(PRIVATE_SEEN, "1");
  } catch {
    /* storage blocked: the screen shows again next time, asking nothing */
  }
}

/** A permission Android no longer asks for: only the app's settings allow it now. */
export const blocked = (step: FlowStep, status: SetupStatus) =>
  (step === "calls" && status.blocked.calls) ||
  (step === "notifications" && status.blocked.notifications) ||
  (step === "recordings" &&
    !allFiles(status) &&
    !folderPick(status) &&
    status.blocked.recordings);

/** What this phone still needs, in the order the flow asks. */
export function flowSteps(
  status: SetupStatus,
  recorder: CallRecorderStatus | null,
  /**
   * In a company workspace (true), Personal (false) or not known (null).
   * Work-call logging is a company feature (Google Play Plan A, owner 10 Dec
   * 2026): Personal never sees its step.
   */
  company: boolean | null = null,
): FlowStep[] {
  const steps: FlowStep[] = [];
  if (!done(status, "calls")) steps.push("calls");
  if (!done(status, "notifications")) steps.push("notifications");
  // A private dialler's recordings step is said once, then left out; a picked
  // folder needs no recordings step (Redmi QA on production, 14 Nov 2026).
  if (
    !done(status, "recordings") &&
    !folderChosen(status) &&
    !(privateDialler(status) && privateDiallerSeen())
  )
    steps.push("recordings");
  if (!done(status, "battery")) steps.push("battery");
  if (status.autostartNeeded && !done(status, "autostart"))
    steps.push("autostart");
  if (status.callLogSupported && company !== false && !done(status, "callLog"))
    steps.push("callLog");
  const dialerOff =
    status.recorder?.kind === "folder" && status.recorder.recording !== "on";
  if (
    (recorder?.available && !recorder.enabled) ||
    (!recorder?.available && dialerOff && !done(status, "recorder"))
  )
    steps.push("recorder");
  return steps;
}
