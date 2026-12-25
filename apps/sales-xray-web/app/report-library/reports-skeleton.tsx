"use client";

/**
 * Calls while it loads, the one outline every way in shows: the page's own
 * fallback, the app's first load and the route's (owner, live bench, 18 Dec
 * 2026: the first load still drew the old library's boxes). A number opened
 * from Home gets the day's outline: its line and the rows, under a bar that
 * has the name and Back.
 */

import { useSyncExternalStore, type CSSProperties } from "react";

import { callsFilter } from "../calls/call-rows";
import { CALLS_PAGE_NAME } from "../calls-page-name";
import { useDesk } from "../ui/desk";
import { one } from "../ui/one/one";
import styles from "./report-library.module.css";

const still = () => () => undefined;

/** Whether the address names one day's calls, or the phone's own: a list
 *  with no card over it. "" while on the server and on Calls itself. */
const useListAsked = () =>
  useSyncExternalStore(
    still,
    () => {
      const asked = new URLSearchParams(window.location.search);
      if (callsFilter(asked)) return "day";
      return asked.get("view") === "calls" ? "calls" : "";
    },
    () => "",
  );

export function ReportsSkeleton() {
  const desk = useDesk();
  const asked = useListAsked();
  // A phone's own calls start with cards of their own there.
  const day = asked === "day" || (desk && asked === "calls");
  return (
    <div
      {...one(styles.page)}
      aria-busy="true"
      data-reports-loading=""
      // The page's own marks: a phone's shell shows no title row over it, so
      // nothing moves up when the calls arrive.
      data-reports-calls={day ? "day" : undefined}
    >
      <h1 className={styles.srOnly}>{CALLS_PAGE_NAME}</h1>
      {day ? (
        <GhostRows rows={8} />
      ) : (
        <>
          <GhostHero />
          <div className={styles.ghostSearch} aria-hidden="true">
            <i />
            <i />
            <i data-wide="" />
          </div>
          <GhostRows />
        </>
      )}
    </div>
  );
}

/** Calls while it loads, in the shape of what comes (owner, live bench, 15
 *  Dec 2026: "a proper skeleton, then a reveal like Ask Dipak's"): the card
 *  with its count, chip, button and a row of file tiles; then the calls. One
 *  soft light sweeps across; the real page rises in when it arrives. */
export function GhostHero() {
  return (
    <div
      className={styles.ghostHero}
      aria-busy="true"
      aria-label="Loading calls"
      data-calls-hero="loading"
    >
      <span className={styles.ghostCount}>
        <i />
        <i />
      </span>
      <i className={styles.ghostChip} />
      <i className={styles.ghostCta} />
      <i className={styles.ghostLimit} />
      <span className={styles.ghostTiles}>
        {Array.from({ length: 5 }, (_, index) => (
          <i key={index} />
        ))}
      </span>
    </div>
  );
}

/** A computer's rows are lower, so its page holds more of them. */
const WIDE_ROWS = 4;

export function GhostRows({ day = true, rows = 5 } = {}) {
  return (
    <div className={styles.ghostRows} aria-hidden="true">
      {day ? <i className={styles.ghostDay} /> : null}
      <div className={styles.ghostCard}>
        {Array.from({ length: rows }, (_, index) => (
          <span
            key={index}
            className={styles.ghostRow}
            style={{ "--i": index } as CSSProperties}
          >
            <i data-ghost="face" />
            <i data-ghost="name" />
            <i data-ghost="meta" />
            <i data-ghost="dial" />
            <i data-ghost="more" />
          </span>
        ))}
        {Array.from({ length: day ? WIDE_ROWS : 0 }, (_, index) => (
          <span
            key={`wide-${index}`}
            className={styles.ghostRow}
            data-wide=""
            style={{ "--i": rows + index } as CSSProperties}
          >
            <i data-ghost="face" />
            <i data-ghost="name" />
            <i data-ghost="meta" />
            <i data-ghost="dial" />
            <i data-ghost="more" />
          </span>
        ))}
      </div>
    </div>
  );
}
