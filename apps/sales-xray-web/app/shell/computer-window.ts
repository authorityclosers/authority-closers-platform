"use client";

import { useEffect } from "react";

import { IN_APP_ATTRIBUTE } from "../in-app";
import { handOverRecording } from "../report-library/upload-handoff";
import { hasIPhoneAlerts, markIPhoneIcon } from "./iphone-alerts";

type Launch = Readonly<{
  targetURL?: string | null;
  files?: readonly { getFile: () => Promise<File> }[];
}>;
type LaunchQueue = Readonly<{
  setConsumer: (consumer: (launch: Launch) => void) => void;
}>;
type Read = (launch: Launch) => void;

// The window hears once for all: the app frame reads what was opened with it
// while the frame is on screen, else the reader for pages without it does.
let frame: Read | null = null;
let alone: Read | null = null;
let heard: LaunchQueue | null = null;

function hear() {
  const queue = (window as Window & { launchQueue?: LaunchQueue }).launchQueue;
  if (!queue || queue === heard) return;
  heard = queue;
  queue.setConsumer((launch) => (frame ?? alone)?.(launch));
}

/** Takes what was opened with the app: a recording goes to New analysis, and a
 *  place opens unless it is the one on screen. */
async function take(launch: Launch, openPlace: (href: string) => void) {
  const opened = await Promise.allSettled(
    (launch.files ?? []).map((handle) => handle.getFile()),
  );
  const files = opened.flatMap((file) =>
    file.status === "fulfilled" ? [file.value] : [],
  );
  if (files.length) handOverRecording(...files);
  if (!launch.targetURL) return;
  const target = new URL(launch.targetURL, window.location.href);
  const place = target.pathname + target.search;
  const { origin, pathname, search } = window.location;
  // The icon alone ("/") only brings the window forward.
  if (target.origin !== origin || (place === "/" && !target.hash)) return;
  // A lead's own link names it after "#": only the browser hands that on, to
  // the page on screen (hashchange) as to any other.
  if (target.hash) window.location.assign(target.href);
  else if (place !== pathname + search) openPlace(place);
}

/** The unread count on the installed app's icon, in the Dock or the taskbar,
 *  and on the iPhone app's. */
function markIcon(unread: number) {
  if (hasIPhoneAlerts()) return markIPhoneIcon(unread);
  if (!("setAppBadge" in navigator)) return;
  if (!window.matchMedia?.("(display-mode: standalone)").matches) return;
  const marked =
    unread > 0 ? navigator.setAppBadge(unread) : navigator.clearAppBadge();
  void marked.catch(() => undefined);
}

/**
 * What Sales XRay does as an installed app on a computer and a browser tab
 * does not: its icon carries the unread count, and what is opened with it (a
 * recording from the computer, a place from its icon's menu) comes to the
 * window that is already open, which otherwise stays on its page.
 */
export function useComputerWindow(
  unread: number,
  openPlace: (href: string) => void,
) {
  useEffect(() => {
    markIcon(unread);
  }, [unread]);
  // Signed out: the icon says nothing about the account that left.
  useEffect(() => () => markIcon(0), []);

  useEffect(() => {
    const read: Read = (launch) => void take(launch, openPlace);
    frame = read;
    hear();
    return () => {
      if (frame === read) frame = null;
    };
  }, [openPlace]);
}

/**
 * The same for a page without the app frame (signing in, the plans), so what
 * was opened there is not lost. Only in the installed app's own window on a
 * computer: a browser tab and the phone apps have nothing of this.
 */
export function useLaunchesWithoutFrame(openPlace: (href: string) => void) {
  useEffect(() => {
    if (!window.matchMedia?.("(display-mode: standalone)").matches) return;
    if (document.documentElement.hasAttribute(IN_APP_ATTRIBUTE)) return;
    const read: Read = (launch) => void take(launch, openPlace);
    alone = read;
    hear();
    return () => {
      if (alone === read) alone = null;
    };
  }, [openPlace]);
}
