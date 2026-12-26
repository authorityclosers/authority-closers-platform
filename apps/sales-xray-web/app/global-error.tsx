"use client";

import "@fontsource-variable/plus-jakarta-sans/wght.css";
import { PhoneCall, PhoneOff } from "lucide-react";
import { useEffect } from "react";

import "./styles.css";
import styles from "./error-page.module.css";
import { webFailed } from "./leads/native-phone";
import { filesReplaced, tryScreenAgain } from "./try-screen-again";

/**
 * When the app can't render at all (the connection lost mid-move, a crash in
 * the root layout), Next shows this in place of the whole document. It is a
 * proper page: a title and its language (the test robot, 31 Oct 2026: axe
 * found Next's bare error document with neither), calm words and a retry.
 *
 * The owner, live bench, 12 Dec 2026 ("poora ka poora ghatiya dikh raha hai
 * ... aur bhi bahut achha immersive feel de sakta hai"): the whole screen in
 * the app's own colour and type, slow soft light behind, and the dropped call
 * the screens' own error draws (error.tsx), so it never reads as a blank page
 * in the phone's serif font.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  // The phone app goes back to the copy before an update that fails like this.
  useEffect(() => webFailed(), []);
  // As on a screen's own error (error.tsx): what this device keeps is let go.
  useEffect(() => {
    if (!filesReplaced(error))
      void import("./shell/forget-device").then(
        ({ forgetDevice }) => forgetDevice(),
        () => undefined,
      );
  }, [error]);
  return (
    <html lang="en" data-lx-root="" data-theme="light">
      <body className={styles.globalBody}>
        <title>Sales XRay · Authority Closers</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <main className={styles.global}>
          <span className={styles.glow} aria-hidden="true" />
          <span className={styles.glow} aria-hidden="true" />
          <section
            className={`${styles.card} ${styles.dropped} ${styles.globalCard}`}
            role="alert"
          >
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
            <p className={styles.eyebrow}>This screen didn’t load</p>
            <h1>Oops, the line dropped</h1>
            <p>
              Sales XRay hit a snag on our side. Your calls, leads and reports
              are safe. Give it another ring.
            </p>
            <div className={styles.actions}>
              <button
                data-sx-feature="shell_error_global_try_again"
                type="button"
                className={styles.primary}
                onClick={() => tryScreenAgain(reset, error)}
              >
                <PhoneCall size={18} aria-hidden="true" />
                Try again
              </button>
            </div>
            {error.digest ? (
              <p className={styles.ref}>Reference {error.digest}</p>
            ) : null}
          </section>
        </main>
      </body>
    </html>
  );
}
