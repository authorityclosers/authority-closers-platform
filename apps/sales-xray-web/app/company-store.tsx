"use client";

import { useEffect, useSyncExternalStore } from "react";
import { APP_STORE_URL } from "./apps/iphone";
import { PLAY_LISTING } from "./app-compatibility-provider";
import { looksLikeApp } from "./in-app";
import { inviteFromPath } from "./company-access";

export function invitationStore(
  ua: string,
  invite: string | null,
  win?: unknown,
) {
  if (!invite || looksLikeApp(ua, win)) return null;
  if (/\biPhone\b/.test(ua)) return APP_STORE_URL;
  return /\bAndroid\b/.test(ua) ? PLAY_LISTING : null;
}

const subscribe = () => () => {};
export function InvitationLanding({ children }: { children: React.ReactNode }) {
  const store = useSyncExternalStore(
    subscribe,
    () => invitationStore(navigator.userAgent, inviteFromPath(), window),
    () => null,
  );
  useEffect(() => {
    if (store) window.location.replace(store);
  }, [store]);
  return store ? (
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
    </main>
  ) : (
    children
  );
}
