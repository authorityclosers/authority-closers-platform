"use client";

/**
 * The banner behind your card on the You sheet, and where you pick it (owner,
 * 18 Dec 2026). The ready-made ones are drawn here, in the app's own colours,
 * so they weigh nothing and move softly; with reduced motion they hold still.
 * One tap puts a banner on; there is no Save.
 */
import { Ban, Check, ChevronLeft, ImageUp } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { notify } from "../notice-center";
import {
  BANNER_TYPES,
  BannerError,
  prepareBanner,
  saveBannerPreset,
  uploadBanner,
  type ProfileBannerChoice,
} from "./profile-banner-client";
import styles from "./profile-banner.module.css";

/** A voice's loudness along the banner, 0 to 1. */
const VOICE = [
  0.18, 0.3, 0.22, 0.46, 0.7, 0.52, 0.86, 0.6, 0.34, 0.5, 0.78, 1, 0.72, 0.48,
  0.64, 0.4, 0.26, 0.44, 0.68, 0.9, 0.62, 0.38, 0.54, 0.3, 0.2, 0.36, 0.24,
  0.14,
];

const svg = (children: ReactNode) => (
  <svg viewBox="0 0 300 100" preserveAspectRatio="xMidYMid slice">
    {children}
  </svg>
);

const SILK = svg(
  <>
    <path
      data-drift="1"
      d="M-60 70C20 10 90 110 170 52S320 6 380 46V130H-60Z"
    />
    <path
      data-drift="2"
      d="M-60 88C30 40 110 118 190 70S320 34 380 66V130H-60Z"
    />
    <path
      data-drift="3"
      d="M-60 100C40 72 120 124 210 88S330 62 380 86V130H-60Z"
    />
  </>,
);
const RIDGE = svg(
  <>
    <circle data-sun="" cx="206" cy="52" r="24" />
    <path
      data-drift="1"
      d="M-60 76 -10 52 34 68 92 38 146 66 198 48 262 72 318 46 380 70V130H-60Z"
    />
    <path
      data-drift="2"
      d="M-60 90 4 70 62 86 120 62 178 84 240 66 300 86 380 68V130H-60Z"
    />
  </>,
);
const WAVE = svg(
  VOICE.map((loud, index) => (
    <rect
      key={index}
      x={11 + index * 10}
      y={50 - loud * 34}
      width="4.4"
      height={loud * 68}
      rx="2.2"
      style={{ animationDelay: `${(index % 7) * -0.37}s` }}
    />
  )),
);
const ORBIT = svg(
  <g>
    {[18, 34, 50, 66, 82, 98, 114].map((radius) => (
      <circle key={radius} cx="228" cy="92" r={radius} />
    ))}
  </g>,
);
const AURORA = svg(
  <>
    <path data-drift="1" d="M-60 62C10 18 70 84 140 48S260 14 380 58" />
    <path data-drift="2" d="M-60 30C30 66 100 12 180 40S300 72 380 26" />
    <path data-drift="3" d="M-60 70C10 26 70 92 140 56S260 22 380 66" />
  </>,
);
const CLIMB = svg(
  <>
    <path
      data-fill=""
      d="M-10 88C40 84 62 70 96 72S150 48 186 50 244 22 310 12V130H-10Z"
    />
    <path
      data-line=""
      pathLength="100"
      d="M-10 88C40 84 62 70 96 72S150 48 186 50 244 22 310 12"
    />
  </>,
);

export const BANNERS: readonly {
  key: string;
  name: string;
  art: ReactNode;
}[] = [
  { key: "silk", name: "Silk", art: SILK },
  { key: "aurora", name: "Aurora", art: AURORA },
  { key: "ridge", name: "Sunrise", art: RIDGE },
  { key: "voice", name: "Voice", art: WAVE },
  { key: "climb", name: "Climb", art: CLIMB },
  { key: "orbit", name: "Orbit", art: ORBIT },
  { key: "dusk", name: "Dusk", art: SILK },
  { key: "ember", name: "Ember", art: SILK },
];
/** Until someone picks one. */
const FIRST = "silk";

/** What to draw: your own picture, a ready-made one, or nothing ("none"). */
export function shownBanner(choice: ProfileBannerChoice): string | null {
  if (choice.url) return "own";
  if (choice.preset === "none") return null;
  return BANNERS.some((banner) => banner.key === choice.preset)
    ? choice.preset
    : FIRST;
}

function Art({ banner, still }: { banner: string; still?: boolean }) {
  return (
    <span
      className={styles.art}
      data-banner={banner}
      data-still={still ? "" : undefined}
      aria-hidden="true"
    >
      {BANNERS.find((item) => item.key === banner)?.art}
    </span>
  );
}

/** The banner itself; its box is the same height whatever it shows. */
export function ProfileBanner({ choice }: { choice: ProfileBannerChoice }) {
  const [failed, setFailed] = useState<string | null>(null);
  const shown = shownBanner(choice);
  if (shown === "own" && choice.url && failed !== choice.url)
    return (
      <picture className={styles.own}>
        {choice.animated && choice.url.includes("?v=") ? (
          <source
            media="(prefers-reduced-motion: reduce)"
            srcSet={`${choice.url}&still=1`}
          />
        ) : null}
        {/* A private picture, read with the signed-in session. */}
        <img
          src={choice.url}
          alt=""
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(choice.url)}
        />
      </picture>
    );
  if (!shown) return null;
  return <Art banner={shown === "own" ? FIRST : shown} />;
}

const WORDS: Record<number, string> = {
  0: "This file could not be read. Choose a JPG, PNG, WebP or GIF.",
  401: "Your session ended. Sign in again to save.",
  413: "Choose a file up to 5 MB.",
};

export function BannerPicker({
  choice,
  onChoose,
  onSaved,
  onBack,
}: {
  choice: ProfileBannerChoice;
  /** Shows it at once; null puts back what the server has. */
  onChoose: (choice: ProfileBannerChoice | null) => void;
  onSaved: () => void;
  onBack: () => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const shown = shownBanner(choice);

  const keep = async (next: ProfileBannerChoice, save: Promise<void>) => {
    onChoose(next);
    // Straight back to your card, to see it there (owner, 18 Dec 2026); the
    // save carries on, and a failed one puts the old banner back.
    onBack();
    setBusy(true);
    try {
      await save;
      onSaved();
    } catch (error) {
      const status = error instanceof BannerError ? error.status : -1;
      // The live bench's server may be older than the app: show it anyway.
      if (
        process.env.NODE_ENV === "development" &&
        (status === 404 || status === 405)
      )
        return;
      onChoose(null);
      notify({
        id: "profile-banner",
        tone: "error",
        title: "Banner not saved",
        message:
          WORDS[status] ??
          (status === 422 && error instanceof Error && error.message
            ? error.message
            : "Try again in a moment."),
      });
    } finally {
      setBusy(false);
    }
  };

  const pick = (preset: string) => {
    if (busy) return;
    if (shown === (preset === "none" ? null : preset)) return onBack();
    void keep({ preset, url: null, animated: false }, saveBannerPreset(preset));
  };
  const upload = async (picked: File | undefined) => {
    if (!picked || busy) return;
    setBusy(true);
    try {
      const { picture, animated } = await prepareBanner(picked);
      await keep(
        { preset: null, url: URL.createObjectURL(picture), animated },
        uploadBanner(picture),
      );
    } catch (error) {
      const status = error instanceof BannerError ? error.status : 0;
      notify({
        id: "profile-banner",
        tone: "error",
        title: "Banner not changed",
        message: WORDS[status] ?? WORDS[0],
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={styles.picker} aria-labelledby="banner-title">
      <button
        type="button"
        data-sx-feature="shell_banner_picker_back"
        className={styles.back}
        onClick={onBack}
      >
        <ChevronLeft size={18} aria-hidden="true" />
        <b id="banner-title">Your banner</b>
      </button>
      <span className={styles.preview} data-empty={shown ? undefined : ""}>
        <ProfileBanner choice={choice} />
      </span>
      <div className={styles.grid} aria-busy={busy || undefined}>
        <button
          type="button"
          className={styles.choice}
          data-sx-feature="shell_banner_picker_upload"
          data-on={shown === "own" ? "" : undefined}
          onClick={() => file.current?.click()}
        >
          <ImageUp size={22} aria-hidden="true" />
          <span>Upload your own</span>
        </button>
        <button
          type="button"
          className={styles.choice}
          data-sx-feature="shell_banner_picker_none"
          data-on={shown === null ? "" : undefined}
          aria-pressed={shown === null}
          onClick={() => pick("none")}
        >
          <Ban size={22} aria-hidden="true" />
          <span>No banner</span>
        </button>
        {BANNERS.map((banner) => (
          <button
            key={banner.key}
            type="button"
            data-sx-feature="shell_banner_picker_choose"
            className={styles.choice}
            data-on={shown === banner.key ? "" : undefined}
            aria-pressed={shown === banner.key}
            aria-label={banner.name}
            onClick={() => pick(banner.key)}
          >
            <Art banner={banner.key} still />
            {shown === banner.key ? (
              <span className={styles.tick} aria-hidden="true">
                <Check size={15} strokeWidth={3} />
              </span>
            ) : null}
          </button>
        ))}
      </div>
      <input
        ref={file}
        className={styles.file}
        type="file"
        accept={BANNER_TYPES}
        data-sx-feature="shell_banner_picker_file"
        aria-label="Choose a banner"
        tabIndex={-1}
        onChange={(event) => {
          const picked = event.target.files?.[0];
          event.target.value = "";
          void upload(picked);
        }}
      />
    </section>
  );
}
