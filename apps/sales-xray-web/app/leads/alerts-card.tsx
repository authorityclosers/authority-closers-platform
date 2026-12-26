"use client";

/**
 * Lead alerts on the phone (UX study item 4): inside the Sales Xray Android
 * app, a one-time card asks to turn on alerts for a new lead or a call that is
 * due. Once the phone allows notifications (phone setup asks for them), alerts
 * start without that card and the phone's alert address is re-sent quietly
 * each visit, so a renewed address keeps working. Nothing shows in a browser,
 * in an older app or while alerts aren't set up on this server.
 *
 * The iPhone app gets the same card (iphone-alerts.ts). Apple's question comes
 * up once: after a no, the button opens the app's page in Settings.
 */

import { BellRing, X } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "../ui/kit";
import {
  readPushConfig,
  registerDevice,
  type PushConfig,
} from "./leads-client";
import {
  buzz,
  inPhoneApp,
  phoneStatus,
  pushEnable,
  pushStatus,
} from "./native-phone";
import { ALERTS_PHONE_ON } from "../settings/notifications-client";
import {
  allowIPhoneAlerts,
  hasIPhoneAlerts,
  iPhoneAlerts,
  openIPhoneSettings,
} from "../shell/iphone-alerts";
import styles from "./leads.module.css";

const HIDE_KEY = "sx-leads-alerts-card";

async function keep(
  token: string,
  iPhoneVersion?: string | null,
): Promise<boolean> {
  try {
    if (iPhoneVersion === undefined)
      await registerDevice(token, (await phoneStatus())?.version);
    else await registerDevice(token, iPhoneVersion ?? undefined, "ios");
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(ALERTS_PHONE_ON));
  return true;
}

type Ready = {
  project_id: string;
  app_id: string;
  api_key: string;
  sender_id: string;
};

function ready(config: PushConfig | null): Ready | null {
  if (!config?.enabled) return null;
  const { project_id, app_id, api_key, sender_id } = config;
  return project_id && app_id && api_key && sender_id
    ? { project_id, app_id, api_key, sender_id }
    : null;
}

function hiddenBefore(): boolean {
  try {
    return localStorage.getItem(HIDE_KEY) === "hidden";
  } catch {
    // Storage blocked: offer it this visit.
    return false;
  }
}

export function AlertsCard() {
  const [offer, setOffer] = useState<Ready | "iphone" | null>(null);
  const [state, setState] = useState<"idle" | "busy" | "off" | "on">("idle");

  useEffect(() => {
    if (!hasIPhoneAlerts()) return;
    let alive = true;
    void (async () => {
      const config = await readPushConfig();
      if (!alive || !config?.iphone || hiddenBefore()) return;
      const phone = await iPhoneAlerts();
      // Allowed: PushKeeper has sent the address, nothing to offer.
      if (!alive || !phone || phone.allowed) return;
      if (phone.asked) setState("off");
      setOffer("iphone");
    })();
    // Allowed in Settings since: the card has done its work.
    const on = () => setState("on");
    window.addEventListener(ALERTS_PHONE_ON, on);
    return () => {
      alive = false;
      window.removeEventListener(ALERTS_PHONE_ON, on);
    };
  }, []);

  useEffect(() => {
    if (!inPhoneApp()) return;
    let alive = true;
    void (async () => {
      const [phone, config] = await Promise.all([
        pushStatus(),
        readPushConfig(),
      ]);
      const settings = ready(config);
      if (!alive || !phone?.supported || !settings) return;
      if (phone.allowed) {
        // Notifications allowed: start alerts if this phone has no address
        // yet (no second ask), then keep the address current on the server.
        // Only this card's button used to start them, so a seller who allowed
        // notifications in phone setup never got an alert (Redmi QA on the
        // owner's production build, 13 Nov 2026: one alert phone in all of
        // production, and Phone & alerts said this phone gets none).
        const token =
          phone.token ?? (await pushEnable(settings))?.token ?? null;
        if (!alive) return;
        if (token) {
          void keep(token);
          return;
        }
      }
      if (!hiddenBefore()) setOffer(settings);
    })();
    return () => {
      alive = false;
    };
  }, []);

  if (!offer || state === "on") return null;

  const refused = offer === "iphone" && state === "off";

  const turnOn = async () => {
    if (refused) return openIPhoneSettings();
    setState("busy");
    if (offer === "iphone") {
      const phone = await allowIPhoneAlerts();
      const on =
        phone?.allowed === true &&
        phone.token !== null &&
        (await keep(phone.token, phone.version));
      // Allowed, but no address yet (no network): PushKeeper sends it later.
      setState(on ? "on" : phone?.allowed ? "idle" : "off");
      return;
    }
    const phone = await pushEnable(offer);
    if (!phone?.allowed || !phone.token) {
      setState("off");
      return;
    }
    if (await keep(phone.token)) {
      buzz("done");
      setState("on");
    } else {
      setState("off");
    }
  };

  return (
    <section
      className={styles.alertsCard}
      data-card=""
      aria-label="Lead alerts"
    >
      <BellRing size={20} aria-hidden="true" />
      <span>
        <strong>Know the moment a lead comes in.</strong>{" "}
        {refused ? (
          "Alerts are off for Sales XRay on this iPhone. Turn on Allow Notifications in Settings."
        ) : state === "off" ? (
          "Alerts are off. Allow notifications for Sales XRay in your phone's settings, then try again."
        ) : (
          <span data-explain="">
            Get an alert for a new lead or a call that is due. Tap it to open
            the lead.
          </span>
        )}
      </span>
      <Button
        variant="primary"
        className={styles.bannerAction}
        disabled={state === "busy"}
        onClick={() => void turnOn()}
      >
        {state === "busy"
          ? "Turning on…"
          : refused
            ? "Open Settings"
            : "Turn on alerts"}
      </Button>
      <button
        type="button"
        className={styles.bannerClose}
        aria-label="Not now"
        onClick={() => {
          try {
            localStorage.setItem(HIDE_KEY, "hidden");
          } catch {
            // Storage blocked: hidden for this visit only.
          }
          setOffer(null);
        }}
      >
        <X size={16} aria-hidden="true" />
      </button>
    </section>
  );
}
