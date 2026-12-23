"use client";

import { useEffect } from "react";

import { readAccountProfile } from "../account-profile-client";
import { readCallSummary } from "../dashboard/dashboard-data";
import { useUploadSession } from "../hooks/upload-session";
import { looksLikeApp } from "../in-app";
import { profileDetails } from "../settings/profile-details-client";
import { useWorkspaceAccess } from "../workspace-access";
import {
  ABOUT_PATH,
  forgetFreshSignIn,
  freshSignIn,
  holdFirstRun,
  markSetup,
  needsAbout,
  needsPick,
  needsSetup,
  PICK_PATH,
  readSetupMark,
  WELCOME_PATH,
} from "./setup-state";

/**
 * On Home, right after a sign-in: someone with two or more workspaces is asked
 * where to work (/welcome?pick=1); a brand-new account (no organisation, no
 * calls) goes to /welcome once; someone already in a business who has never
 * added a role or a photo is asked for those two (/welcome?about=1, owner,
 * 10 Dec 2026). Everyone else, and every later visit, stays. On the website
 * only two companies make a question: everyone has their own calls beside
 * theirs, and a member of one company would be asked at every sign-in.
 * While it decides, the page carries data-sx-first-run, so "Set up this phone"
 * waits and the two never open together (one flow, owner 25 Oct 2026).
 *
 * Drawn by "/" and by Home itself: a sign-in lands on /dashboard, and on the
 * website "/" only leads there. `website`: on Home the phone apps are left
 * out for now, so their first minutes stay what the stores are reviewing.
 */
export function FirstRunGate({ website = false }: { website?: boolean }) {
  const access = useWorkspaceAccess();
  const upload = useUploadSession();
  const personId =
    access?.authenticated === true && access.status === "ready"
      ? access.context?.personId
      : undefined;
  const organisations = access?.workspaces
    ? access.workspaces.filter((item) => item.kind === "organisation").length
    : null;
  const places = access?.workspaces
    ? access.workspaces.filter(
        (item) =>
          item.sales_xray_enabled && (!website || item.kind === "organisation"),
      ).length
    : null;

  useEffect(() => {
    if (!personId || organisations === null || !freshSignIn()) return;
    if (website && looksLikeApp(window.navigator.userAgent, window)) return;
    // A recording is on its way up: nobody is taken away from it.
    if (website && upload && upload.getSnapshot().phase !== "idle") {
      forgetFreshSignIn();
      return;
    }
    holdFirstRun(true);
    if (needsPick(places ?? 0)) {
      forgetFreshSignIn();
      window.location.replace(PICK_PATH);
      return;
    }
    if (readSetupMark(personId) !== null) {
      forgetFreshSignIn();
      holdFirstRun(false);
      return;
    }
    const controller = new AbortController();
    if (organisations > 0) {
      void readAccountProfile(controller.signal)
        .then((profile) => {
          if (controller.signal.aborted) return;
          forgetFreshSignIn();
          if (needsAbout(profileDetails(profile))) {
            window.location.replace(ABOUT_PATH);
            return;
          }
          markSetup(personId, "not-needed");
          holdFirstRun(false);
        })
        .catch(() => {
          // Unread: nothing is asked, and the app opens as before.
          if (controller.signal.aborted) return;
          forgetFreshSignIn();
          markSetup(personId, "not-needed");
          holdFirstRun(false);
        });
      return () => {
        controller.abort();
        holdFirstRun(false);
      };
    }
    void readCallSummary(controller.signal)
      .then((summary) => {
        if (controller.signal.aborted) return;
        forgetFreshSignIn();
        const calls = summary?.total ?? null;
        if (needsSetup({ organisations, calls })) {
          window.location.replace(WELCOME_PATH);
          return;
        }
        if (calls !== null) markSetup(personId, "not-needed");
        holdFirstRun(false);
      })
      .catch(() => holdFirstRun(false));
    return () => {
      controller.abort();
      holdFirstRun(false);
    };
  }, [personId, organisations, places, website, upload]);

  return null;
}
