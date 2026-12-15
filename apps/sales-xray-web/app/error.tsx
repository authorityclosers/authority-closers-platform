"use client";

import { House, PhoneCall, PhoneOff } from "lucide-react";
import Link from "next/link";

import styles from "./error-page.module.css";

/**
 * A screen that failed to render (owner, live bench, 11 Dec 2026: "more fun
 * and playful"): a dropped call, wobbling, its signal fading out; calm words,
 * one big "Ring again" and a way home.
 */
export default function ScreenError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className={styles.wrap}>
      <section className={`${styles.card} ${styles.dropped}`} role="alert">
        <span className={styles.scene} aria-hidden="true">
          <i className={styles.dot} />
          <i className={styles.dot} />
          <i className={styles.dot} />
          <span className={styles.bubble}>
            <PhoneOff size={40} strokeWidth={2} />
          </span>
          <span className={styles.signal}>
            <i />
            <i />
            <i />
          </span>
        </span>
        <h1>Oops, the call dropped</h1>
        <p>
          This screen hit a snag. Your calls and reports are safe. Give it
          another ring.
        </p>
        <div className={styles.actions}>
          <button
            data-sx-feature="shell_error_main_ring_again"
            type="button"
            className={styles.primary}
            onClick={reset}
          >
            <PhoneCall size={18} aria-hidden="true" />
            Ring again
          </button>
          <Link
            data-sx-feature="shell_error_main_back_to_home"
            className={styles.secondary}
            href="/dashboard"
          >
            <House size={18} aria-hidden="true" />
            Back to Home
          </Link>
        </div>
        {error.digest ? (
          <p className={styles.ref}>Reference {error.digest}</p>
        ) : null}
      </section>
    </div>
  );
}
