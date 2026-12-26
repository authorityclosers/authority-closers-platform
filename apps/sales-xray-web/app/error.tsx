"use client";

import { PhoneCall, PhoneOff } from "lucide-react";

import { useEffect } from "react";

import styles from "./error-page.module.css";
import { forgetDevice } from "./shell/forget-device";
import { filesReplaced, tryScreenAgain } from "./try-screen-again";

/**
 * A screen that failed to render (owner, live bench, 11 Dec 2026: "more fun
 * and playful"): a dropped call, wobbling, its signal fading out; calm words
 * and one big "Ring again". The app's tabs stay around it: the way home.
 *
 * What it opened with may be what broke it: the answers this device keeps are
 * let go at once, so the next try, a reload and the next start read afresh.
 */
export default function ScreenError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    if (!filesReplaced(error)) void forgetDevice();
  }, [error]);
  return (
    <div className={styles.wrap} data-screen-failed="">
      <section className={`${styles.card} ${styles.dropped}`} role="alert">
        <span className={styles.scene} aria-hidden="true">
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
            onClick={() => tryScreenAgain(reset, error)}
          >
            <PhoneCall size={18} aria-hidden="true" />
            Ring again
          </button>
        </div>
        {error.digest ? (
          <p className={styles.ref}>Reference {error.digest}</p>
        ) : null}
      </section>
    </div>
  );
}
