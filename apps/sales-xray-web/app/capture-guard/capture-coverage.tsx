"use client";

import {
  useEffect,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { AudioLines, CircleHelp, PhoneOff, RefreshCwOff } from "lucide-react";

import { useLastAnswer } from "../shell/last-answer";
import { useOnPhone } from "../ui/desk";
import { look, PlateRow } from "../ui/one/one";
import { everyWhileSeen } from "../ui/while-seen";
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
      {/* One per window, each its share as a voice wave (owner, 15 Dec 2026:
          "terrible, make it clutter free and simple"); the words read the
          same to a screen reader. */}
      <ul
        className={styles.coveragePeriods}
        data-none={
          value.periods.every((period) => period.rate === null) ? "" : undefined
        }
      >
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
      {value.truncated ? (
        <p className={styles.note} data-shown="">
          {copy.truncated}
        </p>
      ) : null}
      {/* The same notes as marks in equal columns; the words above stay for a
          screen reader (owner, 18 Dec 2026: "better icons and text").
          That old calls are left out shows in words. */}
      <CoverageMarks value={value} language={language} />
    </div>
  );
}
/** A mark for each note that has something to say; none for a zero. */
function CoverageMarks({
  value,
  language,
}: {
  value: CaptureCoverage;
  language: CoverageLanguage;
}) {
  const copy = COVERAGE_COPY[language];
  const { no_sync_24h, dials_without_outcome, unmatched_calls } = value.notes;
  if (!no_sync_24h && !dials_without_outcome && !unmatched_calls) return null;
  return (
    <ul className={styles.coverageMarks} aria-hidden="true">
      {no_sync_24h ? (
        <li data-warn="">
          <span>
            <RefreshCwOff size={18} strokeWidth={2} />
            <strong>{copy.short.day}</strong>
          </span>
          <small>{copy.short.sync}</small>
        </li>
      ) : null}
      {dials_without_outcome ? (
        <li>
          <span>
            <PhoneOff size={18} strokeWidth={2} />
            <strong>{dials_without_outcome}</strong>
          </span>
          <small>{copy.short.outcome}</small>
        </li>
      ) : null}
      {unmatched_calls ? (
        <li>
          <span>
            <CircleHelp size={18} strokeWidth={2} />
            <strong>{unmatched_calls}</strong>
          </span>
          <small>{copy.short.unconfirmed}</small>
        </li>
      ) : null}
    </ul>
  );
}
/** Calls were answered and not one recording was found, in any window: three
 *  noughts say it once, as a row that opens the phone's own call uploads. */
const noneFound = ({ periods }: CaptureCoverage) =>
  periods.some((period) => period.rate !== null) &&
  periods.every((period) => !period.found);
/** While they are read: the three windows where they will stand, their waves
 *  still unfilled. */
function CoverageWait({ title, days }: { title: string; days: string }) {
  return (
    <div className={styles.coverage} role="status" aria-label={title}>
      <ul className={styles.coveragePeriods} aria-hidden="true">
        {[7, 30, 90].map((window) => (
          <li key={window}>
            <span className={styles.coverageDays}>
              {window} {days}
            </span>{" "}
            <i className={styles.coverageWait} />
          </li>
        ))}
      </ul>
    </div>
  );
}
/** No answered call in any window and nothing to say about them. */
const nothing = ({ periods, notes }: CaptureCoverage) =>
  periods.every((period) => period.rate === null) &&
  !notes.unmatched_calls &&
  !notes.dials_without_outcome &&
  !notes.no_sync_24h;
const subscribeLanguage = (change: () => void) => {
  window.addEventListener("languagechange", change);
  return () => window.removeEventListener("languagechange", change);
};
function OwnCoverage({ visual }: { visual: boolean }) {
  const language = useSyncExternalStore(
    subscribeLanguage,
    () => coverageLanguage(navigator.language),
    () => "en" as const,
  );
  const copy = COVERAGE_COPY[language];
  const phone = useOnPhone();
  // Undefined until the first answer; null when the counts can't be had.
  const [read, setValue] = useState<CaptureCoverage | null>();
  const { last, keep } = useLastAnswer<CaptureCoverage>("growth:recordings");
  // The last ones stand until the new ones answer; if those can't be had, it
  // says so.
  const value = read === undefined ? (last ?? undefined) : read;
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
        // Counts already shown stay when reading them again fails.
        if (controller.signal.aborted) return;
        if (data) keep(data);
        setValue((shown) => data ?? shown ?? null);
      } catch {
        if (!controller.signal.aborted) setValue((shown) => shown ?? null);
      }
    };
    void read();
    const stop = everyWhileSeen(() => void read(), 60_000);
    return () => {
      controller.abort();
      stop();
    };
  }, [keep]);
  // Someone who makes no calls has no recordings to look for: no card.
  if (value && nothing(value)) return null;
  if (value && visual && phone && noneFound(value))
    return (
      <section
        className={`${look.plate} ${styles.noneFound}`}
        aria-label={copy.short.title}
        lang={language}
      >
        <PlateRow
          data-sx-feature="growth_recordings_none"
          icon={<AudioLines size={20} strokeWidth={1.75} />}
          name={copy.short.none}
          href="/settings/call-uploads"
        />
        <CoverageMarks value={value} language={language} />
      </section>
    );
  return (
    <Panel
      title={copy.short.title}
      className={visual ? styles.found : undefined}
    >
      <div className={styles.content}>
        {value ? (
          <CaptureCoverageView value={value} language={language} compact />
        ) : value === undefined ? (
          <CoverageWait title={copy.short.title} days={copy.days} />
        ) : (
          <p className={styles.note}>{copy.unavailable}</p>
        )}
      </div>
    </Panel>
  );
}
/** `visual`: beside Growth's cards, so it takes their look. */
export function CaptureCoveragePanel({
  visual = false,
}: { visual?: boolean } = {}) {
  const access = useWorkspaceAccess();
  if (access?.status !== "ready" || !access.authenticated || !access.context)
    return null;
  return (
    <OwnCoverage
      key={`${access.context.tenantId}:${access.context.personId}`}
      visual={visual}
    />
  );
}
