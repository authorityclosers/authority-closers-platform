"use client";

/**
 * One look for the settings pages (26 Dec 2026): the ground, the plates and the
 * green of the Team screens, inside the title row Settings draws itself. A page
 * wears `Family` once; the pieces in it are Team's own (organisation/steps/kit),
 * so a line, a choice and a switch are the same everywhere.
 */
import type { LucideIcon } from "lucide-react";
import { ChevronRight, TriangleAlert } from "lucide-react";
import Link from "next/link";
import type { HTMLAttributes, ReactNode } from "react";

import styles from "./family.module.css";

export {
  Field,
  Go,
  Line,
  Lines,
  Pick,
  Soft,
  Toggle,
  styles as steps,
} from "../organisation/steps/kit";
export { styles as family };

export function Family({
  className,
  children,
  ...rest
}: { children: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...rest}
      className={className ? `${styles.family} ${className}` : styles.family}
      data-family=""
    >
      {children}
    </div>
  );
}

/** What the page says in one breath: a figure or a few words, then one line. */
export function Say({
  children,
  sub,
  tone,
  whole,
}: {
  children: ReactNode;
  sub?: ReactNode;
  tone?: "good" | "action";
  /** A word with a hyphen that stays on one line. */
  whole?: string;
}) {
  const parts =
    whole && typeof children === "string" ? children.split(whole) : null;
  return (
    <div className={styles.say}>
      <h2>
        {parts && parts.length === 2 ? (
          <>
            {parts[0]}
            <span className={styles.whole}>{whole}</span>
            {parts[1]}
          </>
        ) : (
          children
        )}
      </h2>
      {sub ? <p data-tone={tone}>{sub}</p> : null}
    </div>
  );
}

/** A few things that belong together, under a short name. */
export function Part({
  title,
  end,
  children,
  flat = false,
}: {
  title?: string;
  /** Beside the name: one small thing to do. */
  end?: ReactNode;
  children: ReactNode;
  /** Its children are plates themselves. */
  flat?: boolean;
}) {
  return (
    <section className={styles.part} aria-label={title}>
      {title || end ? (
        <div className={styles.partHead}>
          {title ? <h3>{title}</h3> : <i />}
          {end}
        </div>
      ) : null}
      {flat ? children : <div className={styles.plate}>{children}</div>}
    </section>
  );
}

/** One place to go to: a mark or an icon, its name, how it stands now. */
export function Door({
  mark,
  icon: Icon,
  name,
  said,
  tone,
  href,
  onClick,
  feature,
}: {
  mark?: ReactNode;
  icon?: LucideIcon;
  name: ReactNode;
  said?: ReactNode;
  tone?: "good" | "action" | "problem";
  href?: string;
  onClick?: () => void;
  feature: string;
}) {
  const inside = (
    <>
      {mark ??
        (Icon ? <Icon className={styles.doorIcon} aria-hidden="true" /> : null)}
      <span>
        <b>{name}</b>
        {said ? <small data-tone={tone}>{said}</small> : null}
      </span>
      <ChevronRight className={styles.chevron} aria-hidden="true" />
    </>
  );
  return href ? (
    <Link
      data-sx-feature={feature}
      className={styles.door}
      href={href}
      onClick={onClick}
    >
      {inside}
    </Link>
  ) : (
    <button
      data-sx-feature={feature}
      type="button"
      className={styles.door}
      onClick={onClick}
    >
      {inside}
    </button>
  );
}

/** Something is wrong: what, and the one thing that repairs it. */
export function Fault({
  children,
  act,
}: {
  children: ReactNode;
  act?: ReactNode;
}) {
  return (
    <div className={styles.fault} role="status">
      <TriangleAlert aria-hidden="true" />
      <p>{children}</p>
      {act}
    </div>
  );
}
