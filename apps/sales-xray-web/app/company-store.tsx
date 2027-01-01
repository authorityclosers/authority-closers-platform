"use client";

import { useState, useSyncExternalStore } from "react";
import { APP_STORE_URL } from "./apps/iphone";
import { PLAY_STORE_URL } from "./apps/release";
import { looksLikeApp } from "./in-app";
import { inviteFromPath } from "./company-access";

export function invitationStore(
  ua: string,
  invite: string | null,
  win?: unknown,
) {
  if (!invite || looksLikeApp(ua, win)) return null;
  if (/\biPhone\b/.test(ua)) return APP_STORE_URL;
  return /\bAndroid\b/.test(ua) ? PLAY_STORE_URL : null;
}

const subscribe = () => () => {};
export function InvitationLanding({ children }: { children: React.ReactNode }) {
  const store = useSyncExternalStore(
    subscribe,
    () => invitationStore(navigator.userAgent, inviteFromPath(), window),
    () => null,
  );
  const [continued, setContinued] = useState(false);
  return store && !continued ? (
    <main className="xray-app simple-app">
      <h1>Open Sales XRay</h1>
      <p>
        Sign in with the address your company invited. Your invitation will be
        waiting.
      </p>
      <a
        href={store}
        data-sx-feature="company_invitation_store"
        rel="noreferrer"
      >
        Get the app
      </a>
      <button
        type="button"
        data-sx-feature="company_invitation_browser"
        onClick={() => setContinued(true)}
      >
        Continue in the browser
      </button>
    </main>
  ) : (
    children
  );
}
