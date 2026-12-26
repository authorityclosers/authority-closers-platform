"use client";

/** The Mac and Windows app's part of the shell; a browser and the phone app
 *  don't even load it. */

import dynamic from "next/dynamic";
import { useSyncExternalStore } from "react";

import { desktopApp } from "./desktop-app";
import type { DesktopLinkProps } from "./desktop-watch";

const DesktopWatch = dynamic(
  () => import("./desktop-watch").then((m) => m.DesktopWatch),
  { ssr: false },
);

const never = () => () => undefined;

export function DesktopLink(props: DesktopLinkProps) {
  const here = useSyncExternalStore(
    never,
    () => desktopApp() !== null,
    () => false,
  );
  return here ? <DesktopWatch {...props} /> : null;
}
