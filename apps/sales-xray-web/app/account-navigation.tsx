"use client";

import { CALLS_PAGE_NAME } from "./calls-page-name";
import { ArrowRight, LogOut } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";

import {
  rememberPendingUpload,
  rememberSubmission,
} from "./acquisition-client";
import {
  useUploadSession,
  type UploadSessionStore,
} from "./hooks/upload-session";
import { rememberDoor } from "./door/door-mark";
import { useWorkspaceAccess } from "./workspace-access";
import { clearLegacySpeakerProfiles } from "./speaker-profiles";
import { forgetAccess } from "./last-access";
import { forgetLeadData } from "./leads/list-cache-slot";
import { forgetTyped } from "./leads/typed-text";
import { forgetIPhoneAddress, stopIPhoneAlerts } from "./shell/iphone-alerts";
import { stopTalk } from "./shell/iphone-tools";
import { forgetKept } from "./shell/kept-data";
import { confirmLogOutWithUnsent } from "./sync/write-queue";

const SIGN_OUT_ERROR = "We couldn’t confirm sign out. Try again.";
const SIGN_OUT_UPLOAD_WARNING = `The upload is still in progress or unconfirmed. Signing out will stop it and clear this tab’s recovery state. If the server already received it, you can find it in ${CALLS_PAGE_NAME}. Continue?`;

export class UploadNeedsSignOutConfirmationError extends Error {
  constructor() {
    super("upload_needs_sign_out_confirmation");
    this.name = "UploadNeedsSignOutConfirmationError";
  }
}

/** Signed out on this iPhone: no more alerts, and a recording that is going on
 *  ends. It stays on the phone for its own person only. */
export function leaveIPhone() {
  void stopIPhoneAlerts();
  void stopTalk();
}

/**
 * Confirm the server's logout contract before discarding the current document.
 * The only browser state owned by this surface is the opaque submission id.
 */
export async function requestSalesXrayLogout(
  upload: UploadSessionStore | null = null,
  confirmedUnresolved = false,
) {
  if (upload && !upload.beginSignOut(confirmedUnresolved))
    throw new UploadNeedsSignOutConfirmationError();
  try {
    // The next person on this iPhone hears nothing meant for this one.
    await forgetIPhoneAddress();
    const response = await fetch("/v1/auth/logout", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: { accept: "application/json" },
    });
    if (response.status !== 204) throw new Error("logout_unconfirmed");
    rememberSubmission(null);
    rememberPendingUpload(null);
    // The sign-in page stands from the first paint of what opens next.
    rememberDoor("out");
    clearLegacySpeakerProfiles();
    // The leads kept on this device for a quick start (list-cache.ts).
    forgetLeadData();
    // Drafts, half-filled answers and what was opened last.
    forgetTyped();
    forgetAccess();
    leaveIPhone();
    // Every screen kept on this device for a quick start.
    await forgetKept();
    upload?.completeSignOut();
  } catch (error) {
    upload?.cancelSignOut();
    throw error;
  }
}

/**
 * Server-confirmed sign out with the same upload guard as the account menus:
 * an unresolved upload needs explicit confirmation, and a confirmed logout
 * replaces the document so private report state cannot linger.
 */
export function useSalesXraySignOut() {
  const upload = useUploadSession();
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  async function signOut() {
    if (inFlight.current) return;
    // Changes not on the server yet: ask first (owner's P0, 24 Oct 2026).
    if (!confirmLogOutWithUnsent()) return;
    const unresolved = upload?.requiresSignOutConfirmation() ?? false;
    if (unresolved && !window.confirm(SIGN_OUT_UPLOAD_WARNING)) return;
    inFlight.current = true;
    setSigningOut(true);
    setError("");
    try {
      await requestSalesXrayLogout(upload, unresolved);
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- Confirmed sign out must discard the privileged document and route cache.
      window.location.assign("/");
    } catch (caught) {
      setError(
        caught instanceof UploadNeedsSignOutConfirmationError
          ? "Check the upload and confirm sign out again."
          : SIGN_OUT_ERROR,
      );
      setSigningOut(false);
    } finally {
      inFlight.current = false;
    }
  }

  return { signOut, signingOut, error };
}

export function AccountNavigation({ compact = false }: { compact?: boolean }) {
  const access = useWorkspaceAccess();
  const upload = useUploadSession();
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  async function signOut() {
    if (inFlight.current) return;
    // Changes not on the server yet: ask first (owner's P0, 24 Oct 2026).
    if (!confirmLogOutWithUnsent()) return;
    const unresolved = upload?.requiresSignOutConfirmation() ?? false;
    if (unresolved && !window.confirm(SIGN_OUT_UPLOAD_WARNING)) return;
    inFlight.current = true;
    setSigningOut(true);
    setError("");
    try {
      await requestSalesXrayLogout(upload, unresolved);
      // A confirmed sign out must replace the document so report and playback
      // state cannot remain reachable through the current React tree.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- Confirmed sign out must discard the privileged document and route cache.
      window.location.assign("/");
    } catch {
      setError(SIGN_OUT_ERROR);
      setSigningOut(false);
    } finally {
      inFlight.current = false;
    }
  }

  const className = compact
    ? "account-navigation account-navigation-compact"
    : "account-navigation";

  if (access?.authenticated === true)
    return (
      <nav className={className} aria-label="Sales XRay account navigation">
        <Link
          data-sx-feature="account_navigation_saved_calls"
          href="/analysis/calls"
          className="account-nav-link"
        >
          Saved calls
        </Link>
        <button
          data-sx-feature="account_navigation_sign_out"
          type="button"
          className="account-nav-signout"
          onClick={() => void signOut()}
          disabled={signingOut}
        >
          <LogOut size={15} aria-hidden="true" />
          {signingOut ? "Signing out…" : "Sign out"}
        </button>
        {error ? (
          <span className="account-nav-error" role="alert">
            {error}
          </span>
        ) : null}
      </nav>
    );

  if (access?.authenticated === false)
    return (
      <nav className={className} aria-label="Sales XRay account navigation">
        <Link
          data-sx-feature="account_navigation_my_ac_account"
          href="/login"
          className="account-nav-link"
        >
          My AC account <ArrowRight size={15} aria-hidden="true" />
        </Link>
      </nav>
    );

  return null;
}
