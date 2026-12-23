"use client";

/**
 * "/leads#fix-recording": the alert that this phone stopped recording opens
 * Leads with the one thing that fails on this phone (recording-check.tsx
 * fixRecording: the recordings folder, call history, …). A tap on the phone
 * alert starts the app at that address; a tap in the bell goes through leaveTo
 * (shell/leave-to.ts), which hands the ask over, since the router's own moves
 * raise no hashchange. The mark leaves the address once read, so Back or a
 * reload doesn't open it again. In a browser and in the iPhone app it is Leads
 * and nothing more: only the phone that records can mend itself.
 */
import { useEffect } from "react";

import { useIPhoneApp } from "../in-app-client";
import { PERMISSIONS_ATTRIBUTE } from "./permissions-rules";

const HASH = "#fix-recording";
const ASKED = "sx-fix-recording";
const CONSENT_ATTRIBUTE = "data-sx-consent";
/** The permission screens decide within this; still up after it, they ask themselves. */
const LET_FIRST_MS = 6_000;
const LOOK_MS = 200;

let handed = false;

/** The page a link to the fix goes to, the ask handed over; null: another link. */
export function handOverFix(href: string): string | null {
  const [path, hash = ""] = href.split(/(?=#)/, 2);
  if (path.replace(/\/$/, "") !== "/leads" || hash !== HASH) return null;
  handed = true;
  window.dispatchEvent(new Event(ASKED));
  return "/leads";
}

const leadsPage = () =>
  window.location.pathname.replace(/\/$/, "") === "/leads";

/** Whether Leads was asked for the fix, once: the ask is spent by reading it. */
function takeAsk(): boolean {
  if (!leadsPage()) return false;
  const linked = window.location.hash === HASH;
  if (linked)
    window.history.replaceState(
      window.history.state,
      "",
      window.location.pathname + window.location.search,
    );
  const asked = linked || handed;
  handed = false;
  return asked;
}

export function useFixRecordingLink(ready: boolean, pathname: string | null) {
  const iPhone = useIPhoneApp();
  useEffect(() => {
    if (!ready || iPhone) return;
    let timer: number | undefined;
    const html = document.documentElement;
    const open = (left: number) => {
      if (
        !html.hasAttribute(PERMISSIONS_ATTRIBUTE) &&
        !html.hasAttribute(CONSENT_ATTRIBUTE)
      )
        void import("./recording-check")
          .then((module) => module.fixRecording())
          .catch(() => undefined);
      // The walk is up and asks for what is missing: one screen, not two.
      else if (left > 0)
        timer = window.setTimeout(() => open(left - LOOK_MS), LOOK_MS);
    };
    const look = () => {
      if (!takeAsk()) return;
      window.clearTimeout(timer);
      // After the gates beside this one have said whether they are up.
      timer = window.setTimeout(() => open(LET_FIRST_MS), LOOK_MS);
    };
    look();
    window.addEventListener("hashchange", look);
    window.addEventListener(ASKED, look);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("hashchange", look);
      window.removeEventListener(ASKED, look);
    };
  }, [ready, iPhone, pathname]);
}
