"use client";

/**
 * Where a lead's payments show (19 Dec 2026): on the website, not in the iPhone or
 * Android app. Apple's App Privacy and Google Play's Data safety answers for the apps
 * name no such data yet; they change before payments show there (the App Store and
 * Play Console sessions do that).
 */
import { isIPhoneApp, looksLikeApp } from "../in-app";
import { useInApp, useIPhoneApp } from "../in-app-client";

export function usePaymentsHere(): boolean {
  const inApp = useInApp();
  return !useIPhoneApp() && !inApp;
}

function inPhoneApp(): boolean {
  if (typeof navigator === "undefined") return false;
  const agent = navigator.userAgent;
  return looksLikeApp(agent, window) || isIPhoneApp(agent, window);
}

type Told = { payment?: boolean; kind?: string; note?: string | null };

/** In the phone apps, a lead's history without what a payment wrote in it. */
export function withoutPaymentWords<T>(value: T, inApp = inPhoneApp()): T {
  const events = (value as { events?: unknown } | null)?.events;
  if (!inApp || !Array.isArray(events)) return value;
  return {
    ...value,
    events: (events as Told[])
      .filter((event) => !(event.payment && event.kind === "note"))
      .map((event) => (event.payment ? { ...event, note: null } : event)),
  };
}
