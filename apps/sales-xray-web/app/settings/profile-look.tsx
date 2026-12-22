"use client";

/**
 * The look and the app's language on Settings → Profile, shown instead of
 * explained (owner, 18 Dec 2026): a sun and moon switch, and each language as
 * its own first letter. English is the app's only language today; the others
 * stand there, faint, until they work.
 */
import { Check, Languages, SunMoon } from "lucide-react";

import { useTheme } from "../lightbox/theme-provider";
import styles from "./profile-details.module.css";
import { ThemePills } from "./theme-pills";

const LANGUAGES = [
  { code: "en", letter: "A", name: "English", ready: true },
  { code: "hi", letter: "अ", name: "हिन्दी", ready: false },
  { code: "mr", letter: "म", name: "मराठी", ready: false },
] as const;

export function ProfileLook() {
  const theme = useTheme();
  return (
    <div className={styles.card} data-look="">
      {theme ? (
        <div className={styles.lookRow}>
          <span className={styles.icon} aria-hidden="true">
            <SunMoon size={22} strokeWidth={1.8} />
          </span>
          <span className={styles.label} id="profile-look">
            Look
          </span>
          <ThemePills labelledBy="profile-look" />
        </div>
      ) : null}
      <div className={styles.languageRow}>
        <span className={styles.icon} aria-hidden="true">
          <Languages size={22} strokeWidth={1.8} />
        </span>
        <span className={styles.label} id="profile-language">
          Language
        </span>
        <div
          className={styles.languages}
          role="radiogroup"
          aria-labelledby="profile-language"
        >
          {LANGUAGES.map(({ code, letter, name, ready }) => (
            <button
              key={code}
              data-sx-feature="settings_profile_language"
              type="button"
              role="radio"
              aria-checked={code === "en"}
              aria-label={ready ? name : `${name}, not ready yet`}
              disabled={!ready}
              className={styles.language}
              lang={code}
            >
              <b aria-hidden="true">{letter}</b>
              <span aria-hidden="true">{ready ? name : "Soon"}</span>
              {code === "en" ? (
                <Check size={13} strokeWidth={3} aria-hidden="true" />
              ) : null}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
