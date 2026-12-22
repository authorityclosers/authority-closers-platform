"use client";

import { useEffect } from "react";

import { handOverRecording } from "../report-library/upload-handoff";

type Launch = Readonly<{
  targetURL?: string | null;
  files?: readonly { getFile: () => Promise<File> }[];
}>;
type LaunchQueue = Readonly<{
  setConsumer: (consumer: (launch: Launch) => void) => void;
}>;

/** The unread count on the installed app's icon, in the Dock or the taskbar. */
function markIcon(unread: number) {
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
    const queue = (window as Window & { launchQueue?: LaunchQueue })
      .launchQueue;
    if (!queue) return;
    let here = true;
    queue.setConsumer((launch) => {
      if (!here) return;
      void (async () => {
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
        if (target.origin !== origin || place === "/") return;
        if (place !== pathname + search) openPlace(place);
      })();
    });
    return () => {
      here = false;
    };
  }, [openPlace]);
}
