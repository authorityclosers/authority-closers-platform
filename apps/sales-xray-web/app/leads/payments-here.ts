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

type Told = { payment?: unknown; kind?: unknown; event?: unknown };

const told = (value: unknown): Told | null =>
  value !== null && typeof value === "object" ? (value as Told) : null;

/** A history note a payment wrote, by itself or as a row of Search or Activity. */
function paymentNote(value: unknown): boolean {
  const row = told(value);
  const event = told(row?.event) ?? row;
  return event?.payment === true && event.kind === "note";
}

function strip(value: unknown): unknown {
  if (Array.isArray(value))
    return value.filter((item) => !paymentNote(item)).map(strip);
  const row = told(value);
  if (!row) return value;
  const kept = Object.fromEntries(
    Object.entries(row).map(([key, item]) => [key, strip(item)]),
  );
  // A stage move a payment made keeps its place, without the payment's words.
  return row.payment === true ? { ...kept, note: null } : kept;
}

/** In the phone apps, a Lead Desk answer without what a payment wrote in a history. */
export function withoutPaymentWords<T>(value: T, inApp = inPhoneApp()): T {
  return inApp ? (strip(value) as T) : value;
}
