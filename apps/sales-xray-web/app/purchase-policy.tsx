"use client";

import { useCompanyApp } from "./company-app";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";

import { useInApp, useIPhoneApp } from "./in-app-client";
import { phoneStatus, setupStatus } from "./leads/native-phone";
import { useCanHere } from "./workspace-role";

/**
 * The Google Play build is consumption only (owner-approved Play path, 23 Oct 2026). Play
 * counts business-software subscriptions as digital goods, India has no link-out exception,
 * and User Choice Billing would need Play Billing. So inside the Play app nothing shows
 * plans, prices, checkout, top-ups or links to them. The website and the download-link app
 * sell as before. Inside the app, purchases stay hidden until the phone says which store
 * it came from. The iPhone app never sells (App Store 3.1.1, iOS QA 18 Nov 2026): no
 * plans, prices, checkout or top-ups, whatever store it reports.
 */
export const PLANS_ON_WEB = "Your workspace owner manages plans on the web.";

/** The same place for whoever pays (an owner, or anyone in Personal): their own plan. */
export const YOUR_PLANS_ON_WEB = "You manage your plan and minutes on the web.";

/**
 * Which of the two lines this person reads, by their role here (persona QA ph1-42).
 * None in the iPhone app: App Store 3.1.1/3.1.3 can read "on the web" as steering
 * people to buy elsewhere (orchestrator, 18 Nov 2026), so there it says nothing.
 */
export function usePlansOnWebLine(): string | null {
  const canHere = useCanHere();
  const company = useCompanyApp();
  if (useIPhoneApp() || company) return null;
  return canHere("billing.view") === false ? PLANS_ON_WEB : YOUR_PLANS_ON_WEB;
}

/**
 * What a member of an organisation sees where plans and prices would be:
 * billing belongs to whoever pays (roles.ts "billing.view"), never a price.
 */
export const BILLING_WITH_OWNER =
  "Only your organisation's owner can see billing.";

type Store = "direct" | "play";
let store: Store | null = null;
let asked = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

async function readStore(): Promise<Store | null> {
  const status = await phoneStatus();
  if (status?.store) return status.store;
  return (await setupStatus())?.store ?? null;
}

function askStore(): void {
  if (asked) return;
  asked = true;
  void readStore().then((found) => {
    store = found;
    listeners.forEach((listener) => listener());
  });
}

/** True where Sales X-Ray may show plans, prices and purchases. */
export function usePurchasesAllowed(): boolean {
  const company = useCompanyApp();
  const inApp = useInApp();
  const iPhoneApp = useIPhoneApp();
  const known = useSyncExternalStore(
    subscribe,
    () => store,
    () => null,
  );
  useEffect(() => {
    if (inApp) askStore();
  }, [inApp]);
  if (company || iPhoneApp) return false;
  return !inApp || known === "direct";
}

/**
 * True where Sales X-Ray may link to the download-link app (the APK). A Play app updates
 * only through Google Play (Play's Device and Network Abuse policy), so the Play app, and
 * an app that hasn't said its store yet, offer no APK download.
 */
export function useApkLinksAllowed(): boolean {
  return usePurchasesAllowed();
}

/** Its children where purchases are allowed, else the fallback. */
export function PurchaseGate({
  children,
  fallback,
}: {
  children: ReactNode;
  fallback: ReactNode;
}) {
  const allowed = usePurchasesAllowed();
  if (useCompanyApp()) return null;
  return <>{allowed ? children : fallback}</>;
}

/** Tests only: forget what the phone reported. */
export function resetPurchaseStoreForTests(): void {
  store = null;
  asked = false;
}
