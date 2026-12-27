"use client";

/**
 * The one big card a computer's list keeps beside it (26 Dec 2026): who is
 * next, in letters read from across a desk, what happened, how long it has
 * waited, whose it is, and one green button. Computers only: a phone has the
 * person's own page for this. It says only what it is given; nothing in it is
 * guessed.
 */

import type { CSSProperties, ReactNode } from "react";

import { greeting } from "../../chats/template-parts";
import styles from "./desk-card.module.css";

/** A verb and whom it is for, short enough for a button: "Call Asha", "Call Dr.
 *  Mehta"; the verb alone for a number, for nobody's name and a very long one. */
export function forWhom(verb: string, name: string): string {
  const words = greeting(name).split(" ").slice(0, 2).join(" ");
  return words && [...words].length <= 18 ? `${verb} ${words}` : verb;
}

/** The longest word decides how big the letters may be, so none breaks. */
export const longestWord = (name: string): number =>
  Math.max(4, ...name.split(/[\s-]+/).map((word) => [...word].length));

export function DeskCard({
  label,
  name,
  about,
  said,
  late,
  who,
  wide = false,
  children,
}: {
  /** What a screen reader hears for the card. */
  label: string;
  name: string;
  /** What they want, where they are: one quiet line. */
  about?: ReactNode;
  /** What happened last, in white. */
  said?: ReactNode;
  /** What is overdue about it, in orange. */
  late?: ReactNode;
  /** Whose it is: a face and a name. */
  who?: ReactNode;
  /** One low slab across the page, above a table, in place of the tall card. */
  wide?: boolean;
  /** The one green button, and at most one mark beside it. */
  children?: ReactNode;
}) {
  return (
    <section
      className={styles.card}
      data-wide={wide || undefined}
      aria-label={label}
    >
      <div className={styles.top}>
        <h2
          className={styles.name}
          data-long={[...name].length > 24 || undefined}
          style={{ "--letters": longestWord(name) } as CSSProperties}
        >
          {name}
        </h2>
        {about ? <p className={styles.about}>{about}</p> : null}
      </div>
      <div className={styles.foot}>
        {said || late ? (
          <p
            className={styles.said}
            data-long={
              (typeof said === "string" && said.length > 80) || undefined
            }
          >
            {said ? <span>{said}</span> : null}
            {late ? <strong>{late}</strong> : null}
          </p>
        ) : null}
        {who ? <div className={styles.who}>{who}</div> : null}
        {children ? <div className={styles.acts}>{children}</div> : null}
      </div>
    </section>
  );
}

/** The slab's own room while the list under it is read: nothing moves after. */
export function DeskCardWait() {
  return (
    <div className={styles.wait} aria-hidden="true">
      <i />
      <i />
      <i />
    </div>
  );
}

/** Looks for its buttons, which keep their own element, name and handler. */
export const deskCard = { main: styles.main, mark: styles.mark } as const;
