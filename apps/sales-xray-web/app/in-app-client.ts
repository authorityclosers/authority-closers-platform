"use client";

import { useSyncExternalStore } from "react";

import {
  IN_APP_ATTRIBUTE,
  isIPhoneApp,
  keepInAppMark,
  looksLikeApp,
} from "./in-app";

type AppWindow = Window & {
  __sxPhone?: { openCalls?: () => void };
};

function readInApp(): boolean {
  return (
    document.documentElement.hasAttribute(IN_APP_ATTRIBUTE) ||
    looksLikeApp(navigator.userAgent, window)
  );
}

const subscribeNothing = () => () => {};

/** Keeps the app's mark on the page while anything asks (in-app.ts keepInAppMark). */
const subscribeInApp = (listener: () => void) =>
  keepInAppMark(window, listener);

/** True inside the phone app. The server render is the website. */
export function useInApp(): boolean {
  return useSyncExternalStore(subscribeInApp, readInApp, () => false);
}

function readIPhoneApp(): boolean {
  return isIPhoneApp(navigator.userAgent, window);
}

/** True inside the iPhone app (in-app.ts isIPhoneApp). The server render is the website. */
export function useIPhoneApp(): boolean {
  return useSyncExternalStore(subscribeNothing, readIPhoneApp, () => false);
}

/**
 * The app's own list of calls recorded on the phone, when this build of the
 * app offers it; null on the website and in older builds.
 */
export function phoneCallsOpener(): (() => void) | null {
  if (typeof window === "undefined") return null;
  const open = (window as AppWindow).__sxPhone?.openCalls;
  return typeof open === "function" ? () => open() : null;
}
