"use client";

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { everyWhileSeen } from "./ui/while-seen";
import {
  type AppConfig,
  type FeatureKey,
  REMIND_AFTER_MS,
  reminderHeld,
  updateState,
  validConfig,
} from "./app-compatibility";
import { isIPhoneApp, namesAndroid } from "./in-app";
import { useIPhoneApp } from "./in-app-client";
import { afterFirstPaint } from "./shell/after-first-paint";
import { BrandMark } from "./shell/brand-lockup";
import { Button } from "./ui/kit";
import styles from "./app-compatibility.module.css";

const FeaturesOff = createContext<readonly FeatureKey[]>([]);
export function useFeatureEnabled(key: FeatureKey): boolean {
  return !useContext(FeaturesOff).includes(key);
}
export function FeatureGate({
  feature,
  children,
}: {
  feature: FeatureKey;
  children: ReactNode;
}) {
  return useFeatureEnabled(feature) ? children : null;
}
export const PLAY_LISTING =
  "https://play.google.com/store/apps/details?id=com.authorityclosers.salesxray";
const REMINDER_KEY = "sx-app-update-remind-after";
/** How often an open app asks for its settings; it also asks on every return. */
const CONFIG_EVERY_MS = 5 * 60 * 1000;
const NAME = "Sales XRay";

/** The product's name never splits at its hyphen (orchestrator, 29 Oct 2026). */
function withName(text: string): ReactNode {
  return text.split(NAME).flatMap((part, index) =>
    index === 0
      ? [part]
      : [
          <span key={index} className={styles.name}>
            {NAME}
          </span>,
          part,
        ],
  );
}

export function UpdateCard({
  required,
  message,
  onLater,
}: {
  required: boolean;
  message?: string | null;
  onLater: () => void;
}) {
  // The iPhone app updates from the App Store: no Google Play words or link.
  const iPhone = useIPhoneApp();
  const said = iPhone && message && namesAndroid(message) ? null : message;
  return (
    <main className={styles.screen}>
      <section className={styles.card} aria-labelledby="app-update-title">
        {/* The app's own mark, as its icon on the phone shows it. */}
        <span className={styles.icon}>
          <BrandMark markOnly />
        </span>
        <h1 id="app-update-title">{withName(`Update ${NAME}`)}</h1>
        <p>
          {withName(
            said ||
              (required
                ? iPhone
                  ? `Update the app in the App Store to keep using ${NAME}.`
                  : `Update the app to keep using ${NAME}.`
                : iPhone
                  ? "A newer version is in the App Store. Update when you have a moment."
                  : "A newer version is ready. Update when you have a moment."),
          )}
        </p>
        {iPhone ? null : (
          <a
            data-sx-feature="shell_update_provider_open_google_play"
            className={styles.update}
            href={PLAY_LISTING}
          >
            Open Google Play
          </a>
        )}
        {!required && (
          <Button
            data-sx-feature="shell_update_provider_not_now"
            variant="ghost"
            onClick={onLater}
          >
            Not now
          </Button>
        )}
      </section>
    </main>
  );
}

export function AppCompatibilityProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    async function refresh() {
      try {
        const response = await fetch("/v1/app/config", {
          credentials: "omit",
          signal: controller.signal,
        });
        if (!response.ok) return;
        const next: unknown = await response.json();
        if (active && validConfig(next)) {
          setConfig(next);
          try {
            setHeld(
              reminderHeld(localStorage.getItem(REMINDER_KEY), Date.now()),
            );
          } catch {
            setHeld(false);
          }
        }
      } catch {
        /* An unreachable config must not block the app. */
      }
    }
    // The first read after the page's first paint, then every five minutes.
    const cancel = afterFirstPaint(() => void refresh());
    const stop = everyWhileSeen(() => void refresh(), CONFIG_EVERY_MS);
    const focus = () => void refresh();
    window.addEventListener("focus", focus);
    return () => {
      active = false;
      cancel();
      controller.abort();
      stop();
      window.removeEventListener("focus", focus);
    };
  }, []);
  const state = config
    ? updateState(
        typeof navigator === "undefined" ? "" : navigator.userAgent,
        config,
        typeof navigator !== "undefined" &&
          isIPhoneApp(navigator.userAgent, window)
          ? "ios"
          : "android",
      )
    : null;
  const show = state === "required" || (state === "recommended" && !held);
  function later() {
    try {
      localStorage.setItem(REMINDER_KEY, String(Date.now() + REMIND_AFTER_MS));
    } catch {
      /* Still dismiss for this visit. */
    }
    setHeld(true);
  }
  return (
    <FeaturesOff.Provider value={config?.features_off ?? []}>
      {show ? (
        <UpdateCard
          required={state === "required"}
          message={config?.message}
          onLater={later}
        />
      ) : (
        children
      )}
    </FeaturesOff.Provider>
  );
}
