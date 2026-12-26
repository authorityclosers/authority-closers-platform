"use client";

/**
 * Sales XRay on a computer: the browser's own install. It opens in its own
 * window with its own icon, needs no download and is always the newest
 * version. The button works where the browser hands us its install prompt
 * (Chrome, Edge); elsewhere one line says where that browser keeps it.
 */

import { Download, Monitor } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import { desktopApp } from "../shell/desktop-app";
import { Badge } from "../ui/kit";
import styles from "./apps.module.css";

type InstallPrompt = Event & {
  prompt: () => Promise<unknown>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

let offer: InstallPrompt | null = null;
let done = false;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());

function onOffer(event: Event) {
  // Android's own install banner stays Android's: the phone has a real app.
  if (/Android/i.test(navigator.userAgent)) return;
  event.preventDefault();
  offer = event as InstallPrompt;
  tell();
}

function onInstalled() {
  offer = null;
  done = true;
  tell();
}

// The browser may offer before React has started, so listen as the file loads.
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", onOffer);
  window.addEventListener("appinstalled", onInstalled);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Where this browser keeps its own install, in the words on its own menus. */
export function installHint(userAgent: string): string {
  if (/Firefox/i.test(userAgent))
    return "Open this page in Chrome, Edge or Safari to install it.";
  if (/Macintosh/i.test(userAgent) && !/Chrome|Chromium|Edg/i.test(userAgent))
    return "In the menu bar, choose File, then Add to Dock.";
  return "Click the install icon at the right end of the address bar, then Install.";
}

const isPhone = () =>
  /Android|iPhone|iPad|Mobi/i.test(navigator.userAgent) ||
  // An iPad says it is a Mac.
  (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const inItsWindow = () =>
  desktopApp() !== null ||
  window.matchMedia?.("(display-mode: standalone)").matches === true;

export function ComputerApp() {
  const prompt = useSyncExternalStore(
    subscribe,
    () => offer,
    () => null,
  );
  const installed = useSyncExternalStore(
    subscribe,
    () => done || inItsWindow(),
    () => false,
  );
  const phone = useSyncExternalStore(subscribe, isPhone, () => false);
  const [hint, setHint] = useState<string | null>(null);

  async function install() {
    if (!prompt) {
      setHint(installHint(navigator.userAgent));
      return;
    }
    // A prompt answers once; the browser sends a new one if it was closed.
    offer = null;
    tell();
    await prompt.prompt().catch(() => undefined);
  }

  return (
    <section className={styles.android} aria-label="Windows and Mac">
      <div className={styles.androidHead}>
        <span className={styles.icon}>
          <Monitor size={24} aria-hidden="true" />
        </span>
        <span>
          <strong>Windows and Mac</strong>
          <small>Its own window and icon, always up to date</small>
        </span>
        {installed && !phone ? <Badge tone="good">Installed</Badge> : null}
      </div>
      {phone ? (
        <p className={styles.note}>
          Open app.salesxray.in/apps on your computer to install it there.
        </p>
      ) : installed ? null : (
        <div className={styles.get}>
          <button
            data-sx-feature="apps_main_install_on_this_computer"
            type="button"
            className={`${styles.download} ${styles.install}`}
            onClick={() => void install()}
          >
            <Download size={20} aria-hidden="true" />
            Install on this computer
          </button>
        </div>
      )}
      {hint && !installed && !phone ? (
        <p className={styles.note} role="status">
          {hint}
        </p>
      ) : null}
    </section>
  );
}
