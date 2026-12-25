"use client";

/**
 * One language for the phone's main pages (25 Dec 2026): the pieces Home,
 * Leads, a lead, Calls, Growth and Ask share. `one` goes on a page's own
 * outermost element, and on what it draws on the document's body; without it
 * the pieces have no colours. `look` holds the looks to put on a button or a
 * switch that is there already, so its handler, its focus and its name stay.
 * Phones only: on a computer they draw nothing of their own.
 */

import { ChevronDown, ChevronRight } from "lucide-react";
import Link from "next/link";
import {
  useLayoutEffect,
  useRef,
  type ReactNode,
  type MouseEventHandler,
} from "react";

import { watchSlide } from "../slide-fit";
import styles from "./one.module.css";

/** For a page's outermost element: `<div {...one()}>` or `one(styles.home)`. */
export const one = (className?: string) => ({
  className: className ? `${className} ${styles.one}` : styles.one,
  "data-one": "",
});

/** The same for a page or a sheet with older pieces on it: their greens become
 *  the one green (one.module.css, `.green`). */
export const oneGreen = (className?: string) => ({
  className: [className, styles.one, styles.green].filter(Boolean).join(" "),
  "data-one": "",
});

/** Looks for buttons and switches that keep their own markup. */
export const look = {
  plate: styles.plate,
  head: styles.head,
  rows: styles.rows,
  main: styles.main,
  quiet: styles.quiet,
  link: styles.link,
  track: styles.track,
  option: styles.option,
} as const;

/** A name on one line: longer than its room, it slides to its end and back. */
export function Slide({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (outer.current && inner.current)
      return watchSlide(outer.current, inner.current);
  }, [children]);
  return (
    <span ref={outer} className={styles.slide}>
      <span ref={inner}>{children}</span>
    </span>
  );
}

export type RowTone = "late" | "problem" | "new" | "good";

/** One row on a plate: an icon or a face, one or two lines, a value, and a
 *  chevron only where it opens another place (or, with `open`, its own fold). */
export function PlateRow({
  icon,
  face,
  tone,
  name,
  note,
  value,
  href,
  open,
  controls,
  onClick,
  label,
  "data-sx-feature": feature,
}: {
  /** A Lucide icon at 20 px, without a tile. */
  icon?: ReactNode;
  /** A person's face at 40 px, in place of the icon. */
  face?: ReactNode;
  /** The icon's colour, only when it says a state. */
  tone?: RowTone;
  name: ReactNode;
  note?: ReactNode;
  value?: ReactNode;
  href?: string;
  /** The row opens its own fold: whether it is open. */
  open?: boolean;
  /** The id of what it opens. */
  controls?: string;
  onClick?: MouseEventHandler<HTMLElement>;
  label?: string;
  "data-sx-feature": string;
}) {
  const words = (
    <>
      {face || icon ? (
        <span
          className={styles.mark}
          data-tone={face ? undefined : tone}
          aria-hidden="true"
        >
          {face ?? icon}
        </span>
      ) : null}
      <span className={styles.words}>
        <span className={styles.name}>
          <Slide>{name}</Slide>
        </span>
        {note ? <span className={styles.note}>{note}</span> : null}
      </span>
      {value === undefined || value === null ? null : (
        <span className={styles.value}>{value}</span>
      )}
      {open !== undefined ? (
        <ChevronDown className={styles.chevron} size={20} aria-hidden="true" />
      ) : href ? (
        <ChevronRight className={styles.chevron} size={16} aria-hidden="true" />
      ) : null}
    </>
  );
  const shared = {
    className: styles.row,
    "data-face": face ? "" : undefined,
    "data-sx-feature": feature,
    "aria-label": label,
    onClick,
  };
  return href ? (
    <Link href={href} {...shared}>
      {words}
    </Link>
  ) : (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      {...shared}
    >
      {words}
    </button>
  );
}

/** What a row opens in its place: always there, out of reach while closed. */
export function Fold({
  id,
  open,
  children,
}: {
  id?: string;
  open: boolean;
  children: ReactNode;
}) {
  return (
    <div id={id} className={styles.fold} data-open={open ? "" : undefined}>
      <div inert={!open}>{children}</div>
    </div>
  );
}

/** A number on a page, once: its icon, the figure, its unit, its word under
 *  it. Nought keeps its place and goes quiet. */
export function Figure({
  icon,
  value,
  unit,
  word,
  zero = false,
}: {
  icon?: ReactNode;
  value: ReactNode;
  unit?: string;
  word: ReactNode;
  zero?: boolean;
}) {
  return (
    <span className={styles.figure}>
      <span className={styles.number} data-zero={zero || undefined}>
        {icon}
        {value}
        {unit ? <small>{unit}</small> : null}
      </span>
      <span className={styles.word}>{word}</span>
    </span>
  );
}
