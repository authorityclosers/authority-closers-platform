"use client";

import { useCallback } from "react";

import { useAppRouter } from "./app-router";
import { useLaunchesWithoutFrame } from "./computer-window";
import { leaveTo } from "./leave-to";

/** In the root layout: what is opened with the installed app on a computer
 *  also opens while a page without the app frame shows. Draws nothing. */
export function LaunchKeeper() {
  const router = useAppRouter();
  const openPlace = useCallback(
    (href: string) => leaveTo(href, router),
    [router],
  );
  useLaunchesWithoutFrame(openPlace);
  return null;
}
