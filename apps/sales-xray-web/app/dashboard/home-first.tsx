"use client";

import { type ReactNode, useSyncExternalStore } from "react";

import { useDesktopUiState } from "../shell/calm/desktop-ui";
import { DeskWait } from "./desk-wait";
import css from "./home-first.module.css";

const noSubscribe = () => () => {};

/** False on the server and while hydrating, true from the first client render after. */
export const useStarted = () =>
  useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );

/**
 * Home, or its outline, from the page's first paint. The server draws the
 * phone's Home; until the app knows the window's width and layout a computer
 * shows desk-wait.tsx in its place, and a Classic one then its own Home.
 */
export function HomeFirst({
  children,
  classic,
}: {
  children: ReactNode;
  classic: ReactNode;
}) {
  const { wide, current } = useDesktopUiState();
  const started = useStarted();
  if (started && wide && current !== "calm") return classic;
  return (
    <>
      <div className={css.pick} data-pending={started ? undefined : ""}>
        {children}
      </div>
      {started ? null : <DeskWait />}
    </>
  );
}
