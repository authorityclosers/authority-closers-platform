"use client";

/**
 * Get the Sales Xray apps (owner order 18 Oct: "extremely easy to download and
 * install"). One public page, phone-first: a big button per platform, a QR
 * code for the Android file, its version, size and SHA-256, and three install
 * steps with pictures of the prompts people actually meet. A computer installs
 * the site itself (computer-app.tsx); the meeting recorder and the Chrome
 * extension say "Coming soon" until they ship.
 */

import {
  Check,
  ChevronLeft,
  Copy,
  Download,
  Globe,
  Smartphone,
  Video,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import Link from "next/link";
import { useState, useSyncExternalStore } from "react";

import { Badge } from "../ui/kit";
import { inPhoneApp } from "../leads/native-phone";
import { useIPhoneApp } from "../in-app-client";
import { useApkLinksAllowed } from "../purchase-policy";
import { useAppRouter } from "../shell/app-router";
import { cameFromTheApp, markStep, stepBack } from "../shell/step-back";
import { ComputerApp } from "./computer-app";
import { APP_STORE_URL, IPHONE_APP_LINE } from "./iphone";
import { PLAY } from "./play";
import { UnsentBeforeSwitch } from "./unsent-before-switch";
import { formatSize, type AndroidRelease } from "./release";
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

function shortDate(iso: string | null): string | null {
  if (!iso) return null;
  return new Date(iso).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  });
}

function CopyValue({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      data-sx-feature="apps_copy_value_copied"
      type="button"
      className={styles.copy}
      aria-label={`Copy ${label}`}
      onClick={() =>
        navigator.clipboard
          ?.writeText(value)
          .then(() => setCopied(true))
          .catch(() => undefined)
      }
    >
      {copied ? (
        <Check size={14} aria-hidden="true" />
      ) : (
        <Copy size={14} aria-hidden="true" />
      )}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/* ---------- Pictures of the prompts (drawn, so they match any phone's words) ---------- */

function AndroidPrompt() {
  return (
    <svg
      className={styles.picture}
      viewBox="0 0 220 150"
      role="img"
      aria-label="Android asks to allow installs from this source; turn on Allow from this source"
    >
      <rect
        x="1"
        y="1"
        width="218"
        height="148"
        rx="14"
        className={styles.pPhone}
      />
      <rect
        x="14"
        y="14"
        width="192"
        height="122"
        rx="10"
        className={styles.pCard}
      />
      <text x="26" y="36" className={styles.pTitle}>
        Install unknown apps
      </text>
      <text x="26" y="56" className={styles.pText}>
        Chrome
      </text>
      <rect
        x="26"
        y="70"
        width="168"
        height="34"
        rx="8"
        className={styles.pRow}
      />
      <text x="36" y="91" className={styles.pText}>
        Allow from this source
      </text>
      <rect
        x="158"
        y="79"
        width="28"
        height="16"
        rx="8"
        className={styles.pOn}
      />
      <circle cx="178" cy="87" r="6" className={styles.pKnob} />
      <circle cx="172" cy="87" r="17" className={styles.pTap} />
      <text x="26" y="124" className={styles.pHint}>
        Then go back and tap Install
      </text>
    </svg>
  );
}

function OpenPrompt() {
  return (
    <svg
      className={styles.picture}
      viewBox="0 0 220 150"
      role="img"
      aria-label="When the download finishes, tap Open, then Install"
    >
      <rect
        x="1"
        y="1"
        width="218"
        height="148"
        rx="14"
        className={styles.pPhone}
      />
      <rect
        x="14"
        y="78"
        width="192"
        height="58"
        rx="10"
        className={styles.pCard}
      />
      <text x="26" y="100" className={styles.pTitle}>
        sales-xray-android.apk
      </text>
      <text x="26" y="120" className={styles.pText}>
        Download complete
      </text>
      <rect
        x="150"
        y="106"
        width="46"
        height="22"
        rx="11"
        className={styles.pButton}
      />
      <text x="161" y="121" className={styles.pButtonText}>
        Open
      </text>
      <circle cx="173" cy="117" r="17" className={styles.pTap} />
    </svg>
  );
}

function SignInPrompt() {
  return (
    <svg
      className={styles.picture}
      viewBox="0 0 220 150"
      role="img"
      aria-label="Open Sales XRay and sign in with the code sent to your email"
    >
      <rect
        x="1"
        y="1"
        width="218"
        height="148"
        rx="14"
        className={styles.pPhone}
      />
      <rect
        x="14"
        y="14"
        width="192"
        height="122"
        rx="10"
        className={styles.pCard}
      />
      <text x="26" y="38" className={styles.pTitle}>
        Sales XRay
      </text>
      <rect
        x="26"
        y="52"
        width="168"
        height="26"
        rx="7"
        className={styles.pRow}
      />
      <text x="36" y="69" className={styles.pText}>
        {/* Two spans: Cloudflare's email obfuscation must not rewrite the
            example address (its decoder fails on SVG links). */}
        <tspan>you@</tspan>
        <tspan>company.com</tspan>
      </text>
      <rect
        x="26"
        y="88"
        width="168"
        height="28"
        rx="14"
        className={styles.pButton}
      />
      <text x="62" y="106" className={styles.pButtonText}>
        Email me a code
      </text>
      <circle cx="110" cy="102" r="17" className={styles.pTap} />
    </svg>
  );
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

export function AppsView({ android }: { android: AndroidRelease }) {
  const iPhone = useIPhoneApp();
  return iPhone ? <IPhoneApps /> : <AllApps android={android} />;
}

function AllApps({ android }: { android: AndroidRelease }) {
  const device = useDevice();
  const apkLinks = useApkLinksAllowed();
  const facts = [
    android.version ? `Version ${android.version}` : null,
    formatSize(android.sizeBytes),
    android.updatedAt ? `updated ${shortDate(android.updatedAt)}` : null,
  ].filter(Boolean);

  return (
    <main className={styles.page} data-apps-page="">
      <AppsTop />

      <section className={styles.hero}>
        <p className={styles.eyebrow}>Sales XRay apps</p>
        <h1>Get Sales XRay on your phone</h1>
        <p className={styles.lead}>
          Call leads with one tap. The app notes who picked up and for how long,
          logs every work call, and sends the phone&apos;s own recording for
          analysis.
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
            <small>{!apkLinks ? "From Google Play" : PLAY.where}</small>
          </span>
          <Badge tone="good">Ready</Badge>
        </div>

        {!apkLinks ? (
          <p className={styles.note} role="status">
            You&apos;re using Sales XRay from Google Play. Updates come from
            Google Play.
          </p>
        ) : null}

        {/* The Google Play app updates only through Play (Play policy): no file to download. */}
        {apkLinks ? (
          <>
            {/* Google Play first (24 Oct 2026): Android won't update the file's
                app from Play; the file stays for people without a Play invite. */}
            <div className={styles.get}>
              <a
                data-sx-feature="apps_main_download"
                className={`${styles.download} ${styles.play}`}
                href={PLAY.url}
              >
                {PLAY.get}
              </a>
            </div>
            <p className={styles.small}>
              {PLAY.switching}
              <UnsentBeforeSwitch />
            </p>
            <details className={styles.fallback}>
              <summary data-sx-feature="apps_main_file">{PLAY.file}</summary>
              <p className={styles.small}>
                {facts.length ? facts.join(" · ") : "Newest build"}
              </p>
              <>
                <div className={styles.get}>
                  <a
                    data-sx-feature="apps_main_download_for_android"
                    className={styles.download}
                    href={android.url}
                    download
                  >
                    <Download size={20} aria-hidden="true" />
                    Download for Android
                  </a>
                  {device.android ? null : (
                    <figure className={styles.qrBox}>
                      <QRCodeSVG
                        value={android.url}
                        size={148}
                        marginSize={2}
                        className={styles.qr}
                        title="Scan with your Android phone's camera"
                      />
                      <figcaption>
                        Scan with your phone&apos;s camera
                      </figcaption>
                    </figure>
                  )}
                </div>

                {android.sha256 ? (
                  <details className={styles.check}>
                    <summary data-sx-feature="apps_main_check_the_file_sha">
                      Check the file (SHA-256)
                    </summary>
                    <p>
                      <code>{android.sha256}</code>
                      <CopyValue value={android.sha256} label="SHA-256" />
                    </p>
                  </details>
                ) : null}

                <ol className={styles.steps} aria-label="Install on Android">
                  <li>
                    <OpenPrompt />
                    <span>
                      <strong>1. Download and open</strong>
                      Tap Download, then Open when it finishes.
                    </span>
                  </li>
                  <li>
                    <AndroidPrompt />
                    <span>
                      <strong>2. Allow the install</strong>
                      If the phone asks, tap Settings, turn on &ldquo;Allow from
                      this source&rdquo;, go back and tap Install.
                    </span>
                  </li>
                  <li>
                    <SignInPrompt />
                    <span>
                      <strong>3. Sign in</strong>
                      Open Sales XRay and sign in with the code we email you. On
                      a lead, tap Call and allow Phone, Call history and Music
                      and audio.
                    </span>
                  </li>
                </ol>
                <p className={styles.small}>
                  Works best on phones that record calls by themselves: Samsung,
                  Xiaomi, Redmi, POCO, OnePlus, Realme, Oppo, Vivo and Motorola.
                </p>
              </>
            </details>
          </>
        ) : null}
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
