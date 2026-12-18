"use client";

/**
 * Where a lead's payments show (19 Dec 2026): everywhere but the iPhone app, whose
 * App Privacy answers at Apple list no financial data. Before showing them there,
 * those answers change first (the App Store session does that).
 */
import { isIPhoneApp } from "../in-app";
import { useIPhoneApp } from "../in-app-client";

export function usePaymentsHere(): boolean {
  return !useIPhoneApp();
}

type Told = { payment?: boolean; kind?: string; note?: string | null };

/** In the iPhone app, a lead's history without what a payment wrote in it. */
export function withoutPaymentWords<T>(
  value: T,
  iPhone = typeof navigator !== "undefined" &&
    isIPhoneApp(navigator.userAgent, window),
): T {
  const events = (value as { events?: unknown } | null)?.events;
  if (!iPhone || !Array.isArray(events)) return value;
  return {
    ...value,
    events: (events as Told[])
      .filter((event) => !(event.payment && event.kind === "note"))
      .map((event) => (event.payment ? { ...event, note: null } : event)),
  };
}
