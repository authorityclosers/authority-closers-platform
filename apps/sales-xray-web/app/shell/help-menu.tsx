"use client";

import { useRef, type KeyboardEvent } from "react";

import styles from "./help-menu.module.css";
import { CALL_LIMIT_MINUTES } from "../call-limit";

/** The former "Need help?" card and footer links, behind one compact control. */
export function HelpMenu() {
  const details = useRef<HTMLDetailsElement>(null);
  function closeOnEscape(event: KeyboardEvent<HTMLDetailsElement>) {
    if (event.key !== "Escape" || !details.current?.open) return;
    event.preventDefault();
    details.current.open = false;
    details.current.querySelector("summary")?.focus();
  }
  return (
    <details
      ref={details}
      className={styles.help}
      data-help-menu
      onKeyDown={closeOnEscape}
    >
      <summary
        data-sx-feature="shell_help_menu_help"
        className={styles.trigger}
        aria-label="Help"
      >
        <span aria-hidden="true">?</span>
      </summary>
      <div className={styles.popover}>
        <p className={styles.title}>Help</p>
        <ul className={styles.tips}>
          <li>
            {`Choose an audio or video file up to 100 MB and ${CALL_LIMIT_MINUTES} minutes long.`}
          </li>
          <li>Review the language and privacy details before analysis.</li>
          <li>Open saved calls to revisit completed reports.</li>
        </ul>
        <nav className={styles.links} aria-label="Legal and support">
          <a
            data-sx-feature="shell_help_menu_privacy"
            href="https://app.authorityclosers.com/privacy"
          >
            Privacy
          </a>
          <a
            data-sx-feature="shell_help_menu_terms"
            href="https://app.authorityclosers.com/terms"
          >
            Terms
          </a>
          <a
            data-sx-feature="shell_help_menu_email_the_ac_team"
            href="mailto:admin@authorityclosers.com?subject=Sales%20Xray%20help"
          >
            Email the AC team
          </a>
        </nav>
      </div>
    </details>
  );
}
