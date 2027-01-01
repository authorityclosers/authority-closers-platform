"use client";

import Link from "next/link";
import type { CallsClosed } from "./leads-client";
import styles from "./calls-closed-note.module.css";

/** A new seller who may not call yet: one kind sentence, and the way on. */
export function CallsClosedNote({ closed }: { closed: CallsClosed }) {
  return (
    <div className={styles.closed} role="status">
      <p>{closed.words}</p>
      <Link
        className={styles.go}
        href={closed.href}
        data-sx-feature="calls_closed_learn"
      >
        {closed.label}
      </Link>
    </div>
  );
}
