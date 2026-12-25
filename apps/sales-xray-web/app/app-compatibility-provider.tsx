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
  updateState,
  validConfig,
} from "./app-compatibility";
import { APP_STORE_URL } from "./apps/iphone";
import { isIPhoneApp, namesAndroid } from "./in-app";
import { useIPhoneApp } from "./in-app-client";
import { afterFirstPaint } from "./shell/after-first-paint";
import { BrandMark } from "./shell/brand-lockup";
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
/**
 * The store's newer version of this app, when the server names one: Settings →
 * App updates and its pop-up say it (24 Dec 2026). It never covers the app;
 * only a version too old to work does.
 */
const StoreVersion = createContext<string | null>(null);
export const useStoreVersion = () => useContext(StoreVersion);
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

export function UpdateCard({ message }: { message?: string | null }) {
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
              (iPhone
                ? `Update the app in the App Store to keep using ${NAME}.`
                : `Update the app to keep using ${NAME}.`),
          )}
        </p>
        <a
          data-sx-feature="shell_update_provider_open_google_play"
          className={styles.update}
          href={iPhone ? APP_STORE_URL : PLAY_LISTING}
        >
          {iPhone ? "Open App Store" : "Open Google Play"}
        </a>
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
  const platform =
    typeof window !== "undefined" && isIPhoneApp(navigator.userAgent, window)
      ? "ios"
      : "android";
  const state = config
    ? updateState(
        typeof window === "undefined" ? "" : navigator.userAgent,
        config,
        platform,
      )
    : null;
  return (
    <FeaturesOff.Provider value={config?.features_off ?? []}>
      <StoreVersion.Provider
        value={
          config && state === "recommended"
            ? config.recommended_app_version[platform]
            : null
        }
      >
        {state === "required" ? (
          <UpdateCard message={config?.message} />
        ) : (
          children
        )}
      </StoreVersion.Provider>
    </FeaturesOff.Provider>
  );
}
