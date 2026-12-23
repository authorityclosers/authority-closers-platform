"use client";

/**
 * One banner while the phone holds calls back for the seller's sign-in or the
 * app's version (B02; uploads-blocked-rules.ts). Mounted once in the shell for
 * a signed-in seller, it reads the phone at start, on return to the app and
 * when the phone logs calls, and shows a notice card on Home, Leads and
 * Settings only (never over a call report). "Update the app" opens Google
 * Play, and is asked only in a company's workspace, where calls are logged;
 * "Turn uploads on" opens Call uploads, where that switch is; "Try again"
 * asks the phone to look again at once. The X keeps it away
 * for this app open. In a browser, or an app too old to say, it does nothing:
 * there the server's minimum-version card (app-compatibility-provider.tsx)
 * asks for the update.
 */

import { useEffect, useRef } from "react";

import { PLAY_LISTING } from "../app-compatibility-provider";
import { inCompanyWorkspace } from "../capture-setup/company-call-log";
import {
  autoCaptureRetry,
  autoCaptureStatus,
  callLogStatus,
  callLogSyncNow,
  inPhoneApp,
  onPhoneSignal,
} from "../leads/native-phone";
import { dismissNotice, notify } from "../notice-center";
import { useWorkspaceAccess } from "../workspace-access";
import {
  bannerPage,
  blockedWords,
  TURN_ON_PAGE,
  uploadsBlocked,
  type UploadsBlocked,
} from "./uploads-blocked-rules";

export const UPLOADS_BLOCKED_ID = "uploads-blocked";
const LOOK_MS = 60_000;

export function UploadsBlockedBanner() {
  // Closed with its X: not again for this kind until the app opens again.
  const closed = useRef<Set<string>>(new Set());
  const shown = useRef<string | null>(null);
  const company = inCompanyWorkspace(useWorkspaceAccess());

  useEffect(() => {
    if (!inPhoneApp()) return;
    let live = true;
    function show(blocked: UploadsBlocked) {
      const kind = blocked?.kind ?? null;
      if (
        !blocked ||
        !kind ||
        closed.current.has(kind) ||
        !bannerPage(window.location.pathname) ||
        (kind === "turn_on" && window.location.pathname === TURN_ON_PAGE)
      ) {
        if (shown.current) dismissNotice(UPLOADS_BLOCKED_ID);
        shown.current = null;
        return;
      }
      const words = blockedWords(blocked);
      const key = `${kind}:${blocked.calls}`;
      if (shown.current === key) return;
      shown.current = key;
      notify({
        id: UPLOADS_BLOCKED_ID,
        tone: "info",
        title: words.title,
        message: words.message,
        noReport: true,
        timeout: 0,
        action:
          kind === "update"
            ? {
                label: words.action,
                icon: "open",
                run: () => {
                  window.location.href = PLAY_LISTING;
                },
              }
            : kind === "turn_on"
              ? {
                  label: words.action,
                  icon: "open",
                  href: TURN_ON_PAGE,
                  run: () => undefined,
                }
              : {
                  label: words.action,
                  icon: "retry",
                  run: () => {
                    shown.current = null;
                    void Promise.all([callLogSyncNow(), autoCaptureRetry()])
                      .catch(() => null)
                      .then(() => read());
                  },
                },
        onDismiss: async () => {
          closed.current.add(kind);
          shown.current = null;
        },
      });
    }
    async function read() {
      const [log, capture] = await Promise.all([
        callLogStatus(),
        autoCaptureStatus(),
      ]);
      if (live) show(uploadsBlocked(log, capture, company));
    }
    void read();
    const stop = onPhoneSignal((event) => {
      if (event === "resume" || event === "calls" || event === "recordings")
        void read();
    });
    const look = window.setInterval(() => void read(), LOOK_MS);
    const moved = () => void read();
    window.addEventListener("popstate", moved);
    return () => {
      live = false;
      stop();
      window.clearInterval(look);
      window.removeEventListener("popstate", moved);
      if (shown.current) dismissNotice(UPLOADS_BLOCKED_ID);
      shown.current = null;
    };
  }, [company]);

  return null;
}
