"use client";

import {
  useEffect,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { Panel } from "../ui/kit";
import { useWorkspaceAccess } from "../workspace-access";
import { CAPTURE_SETUP_PATH } from "../capture-setup/capture-setup-client";
import styles from "./capture-guard.module.css";

import {
  parseCaptureCoverage,
  type CaptureCoverage,
} from "./capture-coverage-client";
export type { CaptureCoverage } from "./capture-coverage-client";
import {
  COVERAGE_COPY,
  coverageLanguage,
  type CoverageLanguage,
} from "./capture-coverage-copy";

export function CaptureCoverageView({
  value,
  language = "en",
  compact = false,
}: {
  value: CaptureCoverage;
  language?: CoverageLanguage;
  /** Growth alone uses the compact rows; Organisation keeps its existing view. */
  compact?: boolean;
}) {
  if (!compact) {
    return (
      <div>
        <p>Recording capture · recordings found / answered lead calls</p>
        <div className={styles.state}>
          {value.periods.map((period) => (
            <span key={period.days}>
              {period.days} days:{" "}
              {period.rate === null
                ? "No answered calls"
                : `${period.rate}% (${period.found}/${period.answered})`}
            </span>
          ))}
        </div>
        <p>Found recordings count even when you choose Don&apos;t upload.</p>
        <p>
          Data quality · last 7 days: {value.notes.unmatched_calls} calls the
          phone could not confirm · {value.notes.dials_without_outcome} dials
          without an outcome.
        </p>
        {value.notes.no_sync_24h ? (
          <p>No call-history sync in 24 hours. Counts may be incomplete.</p>
        ) : null}
        {value.truncated ? (
          <p>
            High call volume: these counts cover the most recent calls only.
          </p>
        ) : null}
      </div>
    );
  }
  const copy = COVERAGE_COPY[language];
  return (
    <div className={styles.coverage} lang={language}>
      {/* Three tiles, one per window, each its share as a ring (owner, 15 Dec
          2026: "terrible, make it clutter free and simple"); the words read
          the same to a screen reader. */}
      <ul className={styles.coveragePeriods}>
        {value.periods.map((period) => (
          <li
            key={period.days}
            style={
              {
                "--share": period.rate === null ? 0 : period.rate / 100,
              } as CSSProperties
            }
            data-empty={period.rate === null ? "" : undefined}
          >
            <span className={styles.coverageFound}>{copy.found} · </span>
            <span className={styles.coverageDays}>
              {period.days} {copy.days}
            </span>{" "}
            {period.rate === null ? (
              <small className={styles.coverageNone}>{copy.noCalls}</small>
            ) : (
              <>
                <strong className={styles.coverageRate}>{period.rate}%</strong>{" "}
                <small className={styles.coverageOf}>
                  (
                  {language === "en"
                    ? `${period.found} ${copy.of} ${period.answered}`
                    : `${period.answered} ${copy.of} ${period.found}`}
                  )
                </small>
              </>
            )}
          </li>
        ))}
      </ul>
      {value.notes.no_sync_24h ? (
        <p className={styles.coverageWarn}>{copy.noSync}</p>
      ) : null}
      <p className={styles.note}>
        {copy.quality}: {value.notes.unmatched_calls} {copy.unconfirmed} ·{" "}
        {value.notes.dials_without_outcome} {copy.noOutcome}.
      </p>
      <p className={styles.note}>{copy.includes}</p>
      {value.truncated ? <p className={styles.note}>{copy.truncated}</p> : null}
    </div>
  );
}
const subscribeLanguage = (change: () => void) => {
  window.addEventListener("languagechange", change);
  return () => window.removeEventListener("languagechange", change);
};
function OwnCoverage() {
  const language = useSyncExternalStore(
    subscribeLanguage,
    () => coverageLanguage(navigator.language),
    () => "en" as const,
  );
  const copy = COVERAGE_COPY[language];
  const [value, setValue] = useState<CaptureCoverage | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const read = async () => {
      try {
        const response = await fetch(`${CAPTURE_SETUP_PATH}/coverage`, {
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        });
        const data = response.ok
          ? parseCaptureCoverage(await response.json())
          : null;
        if (!controller.signal.aborted) setValue(data);
      } catch {
        if (!controller.signal.aborted) setValue(null);
      }
    };
    void read();
    const timer = setInterval(() => void read(), 60_000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, []);
  return (
    <Panel title={copy.title}>
      <div className={styles.content}>
        {value ? (
          <CaptureCoverageView value={value} language={language} compact />
        ) : (
          <p className={styles.note}>{copy.unavailable}</p>
        )}
      </div>
    </Panel>
  );
}
export function CaptureCoveragePanel() {
  const access = useWorkspaceAccess();
  if (access?.status !== "ready" || !access.authenticated || !access.context)
    return null;
  return (
    <OwnCoverage
      key={`${access.context.tenantId}:${access.context.personId}`}
    />
  );
}
