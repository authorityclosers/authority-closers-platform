"use client";

import {
  Check,
  Copy,
  Download,
  Monitor,
  Puzzle,
  Smartphone,
  X,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useState, useSyncExternalStore } from "react";

import { Badge, Button, Dialog } from "../ui/kit";
import { PLAY } from "../apps/play";
import { UnsentBeforeSwitch } from "../apps/unsent-before-switch";
import { inPhoneApp } from "./native-phone";
import { ANDROID_DOWNLOAD_READY } from "./phone-app-flag";
import styles from "./leads.module.css";

export { ANDROID_DOWNLOAD_READY };

export const ANDROID_APP = PLAY.url;
const BANNER_KEY = "sx-leads-app-banner";

const never = () => () => undefined;

/** Device facts read after hydration only, so the first paint matches the server's. */
function useDevice() {
  const android = useSyncExternalStore(
    never,
    () => /Android/i.test(navigator.userAgent),
    () => false,
  );
  const app = useSyncExternalStore(never, inPhoneApp, () => false);
  return { android, app };
}

function CopyLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      onClick={() => {
        navigator.clipboard
          ?.writeText(link)
          .then(() => setCopied(true))
          .catch(() => undefined);
      }}
    >
      {copied ? (
        <Check size={14} aria-hidden="true" />
      ) : (
        <Copy size={14} aria-hidden="true" />
      )}
      {copied ? "Link copied" : "Copy the link for your team"}
    </Button>
  );
}

export function PhoneAppDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { android, app } = useDevice();
  return (
    <Dialog
      open={open}
      title="Sales XRay on your phone"
      description="Keep your company’s leads and calls together."
      onClose={onClose}
    >
      <div className={styles.apps}>
        <section className={styles.appCard} aria-label="Android">
          <div className={styles.appHead}>
            <span className={styles.wayIcon}>
              <Smartphone size={22} aria-hidden="true" />
            </span>
            <span>
              <strong>Android</strong>
              <small>{PLAY.where}</small>
            </span>
          </div>
          {app ? (
            <p className={styles.hint}>
              You&apos;re using the app. On any lead, tap Call.
            </p>
          ) : (
            <>
              <a className={styles.downloadButton} href={ANDROID_APP}>
                <Download size={16} aria-hidden="true" />
                {PLAY.get}
              </a>
              <p className={styles.hint}>
                {PLAY.switching}
                <UnsentBeforeSwitch />
              </p>
              {!android && (
                <QRCodeSVG
                  value={ANDROID_APP}
                  size={112}
                  marginSize={2}
                  title="Scan to open Google Play"
                />
              )}
              <CopyLink link={ANDROID_APP} />
            </>
          )}
        </section>
        <ul className={styles.soon} aria-label="Coming next">
          <li>
            <Smartphone size={16} aria-hidden="true" />
            <span>
              <strong>iPhone</strong> · knows when the call connected and how
              long it lasted
            </span>
            <Badge>Coming</Badge>
          </li>
          <li>
            <Monitor size={16} aria-hidden="true" />
            <span>
              <strong>Mac and Windows</strong> · records Zoom, Meet and Teams
              sales calls
            </span>
            <Badge>Coming</Badge>
          </li>
          <li>
            <Puzzle size={16} aria-hidden="true" />
            <span>
              <strong>Chrome extension</strong> · add leads from any page and
              call with one click
            </span>
            <Badge>Coming</Badge>
          </li>
        </ul>
      </div>
    </Dialog>
  );
}

function readHidden(): boolean {
  try {
    return localStorage.getItem(BANNER_KEY) === "hidden";
  } catch {
    return false;
  }
}

/** A one-line nudge for sellers on an Android phone who aren't in the app yet. */
export function PhoneAppBanner({ onOpen }: { onOpen: () => void }) {
  const { android, app } = useDevice();
  const stored = useSyncExternalStore(never, readHidden, () => true);
  const [closed, setClosed] = useState(false);
  if (!ANDROID_DOWNLOAD_READY || !android || app || stored || closed)
    return null;
  return (
    <div className={styles.appBanner} role="note">
      <Smartphone size={18} aria-hidden="true" />
      <span>
        <strong>Sales XRay for Android</strong> · {PLAY.where}
      </span>
      {/* Tonal: Leads keeps one filled action, Start calling (Liquid Glass
          polish rubric, 22 Oct 2026). */}
      <Button className={styles.bannerAction} onClick={onOpen}>
        Get the app
      </Button>
      <button
        type="button"
        className={styles.bannerClose}
        aria-label="Hide this"
        onClick={() => {
          try {
            localStorage.setItem(BANNER_KEY, "hidden");
          } catch {
            // Storage blocked: it stays hidden for this visit only.
          }
          setClosed(true);
        }}
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
