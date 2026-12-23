/**
 * Calls that stopped reaching their leads, said out loud (B02, 10 Dec 2026
 * sweep: testers on old Android builds lost recordings without a word; one
 * phone was signed out, so every upload failed, another was refused on the
 * phone book, and its call logging switched itself off).
 *
 * The phone says why it is holding calls back (call logging's state, and the
 * automatic uploads' held calls), and this turns that into one banner with the
 * one thing that fixes it: sign in again, or update the app. The calls stay
 * queued on the phone either way and go by themselves once it is fixed.
 * Pure, so the shell decides without drawing anything.
 */

import type { AutoCaptureStatus, CallLogStatus } from "../leads/native-phone";

export type UploadsBlocked = Readonly<{
  /** sign_in: the phone has no session; turn_on: signing out switched its
   *  uploads off, and signing in again does not switch them on; update: the
   *  server refuses this app. */
  kind: "sign_in" | "turn_on" | "update";
  /** Calls known to wait on the phone (0: not known, or call logging only). */
  calls: number;
}> | null;

/** Where "Turn uploads on" goes. */
export const TURN_ON_PAGE = "/settings/call-uploads";

/** The pages the banner may show on: where sellers work, never a call report (the phone's report screens stay as they are). */
export function bannerPage(
  pathname: string,
  kind?: NonNullable<UploadsBlocked>["kind"],
): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  // The page with the switch says it itself.
  if (kind === "turn_on" && path === TURN_ON_PAGE) return false;
  return (
    path === "/" ||
    path === "/dashboard" ||
    path === "/leads" ||
    path.startsWith("/settings")
  );
}

/**
 * `company` is the workspace on screen (company-call-log.ts): Personal has no
 * leads to log calls on, so the server says no there to every app, a current
 * one too, and no update would change it.
 */
export function uploadsBlocked(
  log: CallLogStatus | null,
  capture: AutoCaptureStatus | null,
  company: boolean | null = null,
): UploadsBlocked {
  const held = capture?.held ?? {};
  const signedOut =
    (held.signed_out ?? 0) ||
    (capture?.health === "signed_out" ? (capture.healthCalls ?? 0) : 0);
  if (log?.on && log.state === "refused" && company !== false)
    return { kind: "update", calls: signedOut };
  if (capture?.health === "signed_out" && !capture.on)
    return { kind: "turn_on", calls: signedOut };
  if (
    (log?.on && log.state === "signed_out") ||
    signedOut > 0 ||
    capture?.health === "signed_out"
  )
    return { kind: "sign_in", calls: signedOut };
  return null;
}

export type BlockedWords = Readonly<{
  title: string;
  message: string;
  action: string;
}>;

export function blockedWords(
  blocked: NonNullable<UploadsBlocked>,
): BlockedWords {
  const waiting =
    blocked.calls === 1
      ? "1 lead call waits on this phone."
      : blocked.calls > 1
        ? `${blocked.calls} lead calls wait on this phone.`
        : "Your lead calls wait on this phone.";
  if (blocked.kind === "turn_on")
    return {
      title: "Uploads stopped when you signed out",
      message: `${waiting} Turn uploads on and they go by themselves.`,
      action: "Turn uploads on",
    };
  return blocked.kind === "update"
    ? {
        title: "Calls aren't reaching your leads",
        message: `${waiting} Sales XRay was refused when it checked your leads. Update the app, or sign in again to your company workspace; they go by themselves after.`,
        action: "Update the app",
      }
    : {
        title: "Sign in again to send your calls",
        message: `${waiting} Sales XRay is signed out on this phone. Sign in again; they go by themselves after.`,
        action: "Try again",
      };
}
