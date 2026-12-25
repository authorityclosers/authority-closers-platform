"use client";

/**
 * One screen of Team: what its picture shows, its words and its foot. The
 * picture itself stands in the page (team-steps.tsx), so it glides from one
 * screen to the next instead of starting again.
 */
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  type ReactNode,
} from "react";

import type { PictureSize } from "./people-picture";
import type { Shot } from "./shots";
import styles from "./steps.module.css";

export type Drawn = {
  shot: Shot;
  size: PictureSize;
  alt: string;
};
export const DrawContext = createContext<(drawn: Drawn | null) => void>(
  () => undefined,
);

const useBefore = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function Screen({
  shot = null,
  size = "",
  alt = "",
  foot,
  children,
}: {
  /** Null: this screen has no people in its picture. */
  shot?: Shot | null;
  size?: PictureSize;
  alt?: string;
  foot?: ReactNode;
  children: ReactNode;
}) {
  const draw = useContext(DrawContext);
  const key = JSON.stringify([shot, size, alt]);
  useBefore(() => {
    draw(shot ? { shot, size, alt } : null);
    // The picture is the same while it says the same.
  }, [key, draw]);
  return (
    <>
      <section className={styles.say}>{children}</section>
      {foot ? <footer className={styles.foot}>{foot}</footer> : null}
    </>
  );
}
