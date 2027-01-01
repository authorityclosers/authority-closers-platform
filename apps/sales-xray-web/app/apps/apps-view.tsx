"use client";

import { ChevronLeft, Globe, Smartphone, Video } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import Link from "next/link";
import { useSyncExternalStore } from "react";

import { Badge } from "../ui/kit";
import { inPhoneApp } from "../leads/native-phone";
import { useIPhoneApp } from "../in-app-client";
import { usePhoneStore } from "../purchase-policy";
import { useCompanyApp } from "../company-app";
import { useAppRouter } from "../shell/app-router";
import { cameFromTheApp, markStep, stepBack } from "../shell/step-back";
import { ComputerApp } from "./computer-app";
import { APP_STORE_URL, IPHONE_APP_LINE } from "./iphone";
import { PLAY } from "./play";
import { UnsentBeforeSwitch } from "./unsent-before-switch";
import styles from "./apps.module.css";

const never = () => () => undefined;

/** Device facts read after hydration only, so the first paint matches the server's. */
function useDevice() {
  const android = useSyncExternalStore(
    never,
    () => /Android/i.test(navigator.userAgent),
    () => false,
  );
  const iPhone = useSyncExternalStore(
    never,
    () => /iPhone|iPad/i.test(navigator.userAgent),
    () => false,
  );
  const app = useSyncExternalStore(never, inPhoneApp, () => false);
  return { android, iPhone, app };
}

/* ---------- The page ---------- */

const SOON = [
  {
    key: "meetings",
    name: "Meeting recorder",
    icon: Video,
    line: "Records Zoom, Meet and Teams sales calls",
  },
  {
    key: "chrome",
    name: "Chrome extension",
    icon: Globe,
    line: "Add leads from any page, call in one click",
  },
] as const;

/** This page is a step of the visit too, counted as it shows: only then does
 *  an older browser know whether a page of the app is before it. */
const asStep = (tell: () => void) => {
  markStep();
  tell();
  return () => undefined;
};

/** The name, and Back for someone who came here from inside the app. */
function AppsTop() {
  const router = useAppRouter();
  const fromTheApp = useSyncExternalStore(asStep, cameFromTheApp, () => false);
  return (
    <header className={styles.top}>
      {fromTheApp ? (
        <button
          data-sx-feature="apps_main_back"
          type="button"
          className={styles.back}
          aria-label="Back"
          onClick={() => stepBack("/settings/devices", router)}
        >
          <ChevronLeft size={26} strokeWidth={2.25} aria-hidden="true" />
        </button>
      ) : null}
      <Link
        data-sx-feature="apps_main_sales_x_ray"
        className={styles.brand}
        href="/"
      >
        Sales XRay
      </Link>
    </header>
  );
}

/** The same address inside the iPhone app: only what is true on an iPhone. */
function IPhoneApps() {
  return (
    <main className={styles.page} data-apps-page="iphone">
      <AppsTop />
      <section className={styles.hero}>
        <h1>Sales XRay on your iPhone</h1>
        <p className={styles.lead}>
          Apple lets no app read call recordings. Save the call&apos;s recording
          to Files, then upload it in Sales XRay to analyse it.
        </p>
      </section>
      <section className={styles.android} aria-label="iPhone">
        <div className={styles.androidHead}>
          <span className={styles.icon}>
            <Smartphone size={24} aria-hidden="true" />
          </span>
          <span>
            <strong>iPhone</strong>
            <small>From the App Store</small>
          </span>
        </div>
        <p className={styles.note} role="status">
          {IPHONE_APP_LINE}
        </p>
      </section>
      <AppsFooter />
    </main>
  );
}

/** The iPhone app for someone who isn't in it: the App Store, or its code from a computer. */
function GetForIPhone({ code }: { code: boolean }) {
  return (
    <section className={styles.android} aria-label="iPhone">
      <div className={styles.androidHead}>
        <span className={styles.icon}>
          <Smartphone size={24} aria-hidden="true" />
        </span>
        <span>
          <strong>iPhone</strong>
          <small>On the App Store</small>
        </span>
        <Badge tone="good">Ready</Badge>
      </div>
      <div className={styles.get}>
        <a
          data-sx-feature="apps_main_app_store"
          className={`${styles.download} ${styles.play}`}
          href={APP_STORE_URL}
        >
          Get it on the App Store
        </a>
        {code ? (
          <figure className={styles.qrBox}>
            <QRCodeSVG
              value={APP_STORE_URL}
              size={112}
              marginSize={2}
              className={styles.qr}
              title="Scan with your iPhone's camera"
            />
            <figcaption>Scan with your iPhone&apos;s camera</figcaption>
          </figure>
        ) : null}
      </div>
    </section>
  );
}

function AppsFooter() {
  return (
    <footer className={styles.footer}>
      <Link data-sx-feature="apps_main_privacy" href="/privacy">
        Privacy
      </Link>
      <Link data-sx-feature="apps_main_terms" href="/terms">
        Terms
      </Link>
      <Link data-sx-feature="apps_main_contact" href="/contact">
        Contact
      </Link>
    </footer>
  );
}

export function AppsView() {
  const iPhone = useIPhoneApp();
  return iPhone ? <IPhoneApps /> : <AllApps />;
}

function AllApps() {
  const device = useDevice();
  const source = usePhoneStore();
  const offerPlay =
    !useCompanyApp() && (source === "browser" || source === "direct");

  return (
    <main className={styles.page} data-apps-page="">
      <AppsTop />

      <section className={styles.hero}>
        <p className={styles.eyebrow}>Sales XRay apps</p>
        <h1>Get Sales XRay on your phone</h1>
        <p className={styles.lead}>
          Keep your company’s leads and calls together.
        </p>
      </section>

      {device.iPhone ? <GetForIPhone code={false} /> : null}

      <section className={styles.android} aria-label="Android">
        <div className={styles.androidHead}>
          <span className={styles.icon}>
            <Smartphone size={24} aria-hidden="true" />
          </span>
          <span>
            <strong>Android</strong>
            <small>{source === "browser" ? PLAY.where : "Installed"}</small>
          </span>
        </div>
        {!offerPlay ? (
          <p className={styles.note} role="status">
            You’re using Sales XRay for Android.
          </p>
        ) : (
          <>
            <div className={styles.get}>
              <a
                data-sx-feature="apps_main_download"
                className={`${styles.download} ${styles.play}`}
                href={PLAY.url}
              >
                {PLAY.get}
              </a>
              {!device.android && !device.iPhone && (
                <figure className={styles.qrBox}>
                  <QRCodeSVG
                    value={PLAY.url}
                    size={112}
                    marginSize={2}
                    className={styles.qr}
                    title="Scan with your Android phone's camera"
                  />
                  <figcaption>Scan to open Google Play</figcaption>
                </figure>
              )}
            </div>
            <p className={styles.small}>
              {PLAY.switching}
              <UnsentBeforeSwitch />
            </p>
          </>
        )}
      </section>

      {/* Inside the Android app there is nothing to get for an iPhone. */}
      {device.iPhone || device.app ? null : (
        <GetForIPhone code={!device.android} />
      )}

      <ComputerApp />

      <section className={styles.soon} aria-label="Coming soon">
        <h2>More apps</h2>
        <ul>
          {SOON.map(({ key, name, icon: Icon, line }) => (
            <li key={key} data-platform={key}>
              <span className={styles.icon}>
                <Icon size={20} aria-hidden="true" />
              </span>
              <span>
                <strong>{name}</strong>
                <small>{line}</small>
              </span>
              <span className={styles.soonButton} aria-disabled="true">
                Coming soon
              </span>
            </li>
          ))}
        </ul>
      </section>

      <AppsFooter />
    </main>
  );
}
