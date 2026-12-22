"use client";

/**
 * What a person says about a chosen call before it is analysed: the language of
 * its report, and yes to the terms. Then the one button. Under the call's voice
 * (acquisition-file-stage.tsx), in the thumb's reach (owner, 22 Dec 2026).
 *
 * The studio keeps every rule: which languages the server offers, which terms
 * were agreed to, and when Analyse may run. This only draws them.
 */
import { ArrowRight, Check, LoaderCircle, Plus } from "lucide-react";
import { useRef, type ReactNode } from "react";

import type { ReportLanguage } from "../report-language";
import { tick } from "../ui/haptics";
import { controlChoiceValue } from "../ui/kit";
import styles from "./call-choices.module.css";

/** The second language in its own letters, and in English for who reads that. */
const SECOND: Record<ReportLanguage, { own: string; name: string } | null> = {
  en: null,
  "hi-Deva+en": { own: "हिन्दी", name: "Hindi" },
  "mr-Deva+en": { own: "मराठी", name: "Marathi" },
};

export function LanguageChoice({
  offered,
  value,
  disabled,
  onChange,
}: {
  /** What the server offers; English alone leaves nothing to choose. */
  offered: readonly ReportLanguage[];
  /** null: none was seen (a review of an earlier screen). */
  value: ReportLanguage | null;
  disabled: boolean;
  onChange: (language: ReportLanguage) => void;
}) {
  // One seen earlier that is no longer offered still says what it was.
  const second = [
    ...(value && !offered.includes(value) ? [value] : []),
    ...offered,
  ].filter((language) => SECOND[language]);
  if (!second.length) return null;
  return (
    <div className={styles.language}>
      <span className={styles.label} id="report-language-label">
        Report language
      </span>
      <div
        className={styles.languages}
        id="report-language"
        role="group"
        aria-labelledby="report-language-label"
        aria-describedby="report-language-help"
        data-value={value ?? ""}
      >
        <span className={styles.always}>
          <Check size={16} strokeWidth={2.6} aria-hidden="true" />
          English
        </span>
        {second.map((language) => {
          const chosen = language === value;
          return (
            <button
              key={language}
              data-sx-feature="analysis_studio_report_language"
              data-sx-kind="change"
              data-sx-value={controlChoiceValue(
                { "hi-Deva+en": "hi_deva_en", "mr-Deva+en": "mr_deva_en" },
                language,
              )}
              data-key={language}
              className={styles.second}
              type="button"
              aria-pressed={chosen}
              aria-label={`${SECOND[language]!.name} too`}
              disabled={disabled}
              // English is always written: a second tap leaves it alone.
              onClick={() => {
                tick();
                onChange(chosen ? "en" : language);
              }}
            >
              {chosen ? (
                <Check size={16} strokeWidth={2.6} aria-hidden="true" />
              ) : (
                <Plus size={16} strokeWidth={2.4} aria-hidden="true" />
              )}
              <span lang={language.slice(0, 2)}>{SECOND[language]!.own}</span>
            </button>
          );
        })}
      </div>
      <p className="visually-hidden" id="report-language-help">
        The report is always in English. A second language is written in
        Devanagari with familiar English sales terms. Quotes stay as spoken; the
        call’s own language is detected automatically.
      </p>
    </div>
  );
}

export type CallChoicesProps = {
  language: ReactNode;
  /** The server's own privacy words for these terms. */
  privacy: ReactNode;
  privacyOpen: boolean;
  /** Told only when the person opens or closes them. */
  onPrivacyOpen?: (open: boolean) => void;
  agreed: boolean;
  agreeDisabled: boolean;
  onAgree: (agreed: boolean) => void;
  /** Under the terms: a guest's check, or what a review saw. */
  note?: ReactNode;
  noteId?: string;
  analyse: {
    disabled: boolean;
    busy: string;
    onClick: () => void;
  };
  /** Why Analyse is off, when it isn't the terms. */
  blocked: string | null;
};

export function CallChoices({
  language,
  privacy,
  privacyOpen,
  onPrivacyOpen,
  agreed,
  agreeDisabled,
  onAgree,
  note,
  noteId,
  analyse,
  blocked,
}: CallChoicesProps) {
  const box = useRef<HTMLInputElement>(null);
  // Analyse waits for one thing only: a tap on it points at the check box
  // instead of doing nothing ("it doesn't click here").
  const waitsForYes =
    analyse.disabled && !agreed && !agreeDisabled && !blocked && !analyse.busy;
  function askForYes() {
    tick();
    box.current?.focus({ preventScroll: true });
    box.current?.scrollIntoView?.({ block: "nearest" });
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    box.current?.animate?.(
      [
        { transform: "scale(1)" },
        { transform: "scale(1.22)", offset: 0.35 },
        { transform: "scale(1)" },
      ],
      { duration: 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  }
  return (
    <div className={`studio-consent ${styles.choices}`}>
      <h3 className="visually-hidden">Upload privately</h3>
      {language}
      <div className={styles.terms}>
        <label className={styles.agree}>
          <input
            ref={box}
            data-sx-feature="analysis_studio_enter"
            type="checkbox"
            checked={agreed}
            disabled={agreeDisabled}
            aria-describedby={noteId}
            onChange={(event) => {
              tick();
              onAgree(event.target.checked);
            }}
          />
          <span>
            I agree to the{" "}
            <a
              data-sx-feature="analysis_studio_terms"
              href="https://app.authorityclosers.com/terms"
            >
              Terms
            </a>{" "}
            and{" "}
            <a
              data-sx-feature="analysis_studio_privacy_policy"
              href="https://app.authorityclosers.com/privacy"
            >
              Privacy Policy
            </a>
            .
          </span>
        </label>
        <details
          data-sx-feature="analysis_studio_privacy_details"
          className={styles.privacy}
          open={privacyOpen}
          onClick={(event) => {
            if (!onPrivacyOpen) event.preventDefault();
          }}
          onToggle={(event) => onPrivacyOpen?.(event.currentTarget.open)}
        >
          <summary data-sx-feature="analysis_studio_privacy_details">
            Privacy details
          </summary>
          <div className={styles.words}>{privacy}</div>
        </details>
      </div>
      {note}
      <div className={styles.go} onClick={waitsForYes ? askForYes : undefined}>
        <button
          data-sx-feature="analysis_studio_upload"
          data-guide-here=""
          type="button"
          className={styles.analyse}
          disabled={analyse.disabled}
          onClick={analyse.onClick}
        >
          {analyse.busy ? (
            <>
              <LoaderCircle className="spin" size={20} aria-hidden="true" />
              {analyse.busy}
            </>
          ) : (
            <>
              <span>
                Analyse<span className="visually-hidden"> my call</span>
              </span>
              <ArrowRight size={20} strokeWidth={2.4} aria-hidden="true" />
            </>
          )}
        </button>
        {/* Off for want of minutes: why, under the button itself (Dipak, bugs
            200 and 201, 13 Nov 2026: "it doesn't click here"; his WAV was
            fine, the reason sat at the top, out of sight). */}
        {blocked ? (
          <p className={styles.blocked} role="status">
            {blocked}
          </p>
        ) : null}
      </div>
    </div>
  );
}
