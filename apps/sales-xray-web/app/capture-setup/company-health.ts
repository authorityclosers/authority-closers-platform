"use client";

import { useEffect, useState } from "react";
import { isIPhoneApp } from "../in-app";
import { isCompanyApp } from "../company-app";
import { phoneHistory } from "../leads/native-phone";
import { can } from "../organisation/roles";
import { useWorkspaceAccess } from "../workspace-access";
import { inCompanyWorkspace } from "./company-call-log";

export const HEALTH = "sx:call-log-health";
export const SETUP = "sx:call-history-setup";
export const HEALTH_PATH =
  "/v1/sales-xray/call-ai/capture-setup/call-log-health";
const states = [
  "on",
  "paused_signed_out",
  "paused_permission",
  "paused_other_company",
  "off",
  "unsupported",
] as const;
export type Health = {
  state: (typeof states)[number];
  lastCheckedAt: number | null;
  lastLoggedAt: number | null;
  waiting: number;
  sim: "single" | "chosen" | "ask";
  sims: { id: string; label: string }[];
};

export function parseHealth(input: unknown): Health | null {
  if (typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      return null;
    }
  }
  if (!input || typeof input !== "object") return null;
  const raw = input as Health & { v?: number };
  const time = (v: unknown) =>
    v === null || (typeof v === "number" && Number.isSafeInteger(v) && v >= 0);
  if (
    raw.v !== 1 ||
    !states.includes(raw.state) ||
    !time(raw.lastCheckedAt) ||
    !time(raw.lastLoggedAt) ||
    !Number.isSafeInteger(raw.waiting) ||
    raw.waiting < 0 ||
    !["single", "chosen", "ask"].includes(raw.sim) ||
    !Array.isArray(raw.sims) ||
    !raw.sims.every(
      (s) =>
        s && typeof s.id === "string" && s.id && typeof s.label === "string",
    )
  )
    return null;
  return raw.state === "unsupported" ? null : raw;
}

export function usePhoneIdentity() {
  const access = useWorkspaceAccess();
  const ctx = access?.context;
  return access?.authenticated &&
    access.status === "ready" &&
    access.confirmed !== false &&
    ctx &&
    inCompanyWorkspace(access) &&
    can(ctx.role, "leads.work")
    ? ctx.tenantId + ":" + ctx.personId
    : null;
}

export function usePhoneHealth(identity: string | null) {
  const [read, setRead] = useState<{
    key: string;
    health: Health | null;
  } | null>(null);
  const supported =
    identity &&
    isCompanyApp() &&
    !isIPhoneApp(window.navigator.userAgent, window);
  useEffect(() => {
    if (!identity || !supported) return;
    let seq = 0;
    const refresh = () => {
      const request = ++seq;
      void phoneHistory("callLogHealth").then(
        (value) => {
          if (seq === request)
            setRead({ key: identity, health: parseHealth(value) });
        },
        () => {
          if (seq === request) setRead({ key: identity, health: null });
        },
      );
    };
    refresh();
    window.addEventListener(HEALTH, refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      seq++;
      window.removeEventListener(HEALTH, refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [identity, supported]);
  return !supported ? null : read?.key === identity ? read.health : undefined;
}

export type TeamPhone = {
  personId: string;
  name: string;
  state: string;
  lastCheckedAt?: number | null;
};

export async function readPhones(
  account: { personId: string; tenantId: string },
  signal: AbortSignal,
) {
  const response = await fetch(HEALTH_PATH, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
  });
  if (!response.ok) throw Error();
  const data = await response.json();
  if (
    data.tenantId !== account.tenantId ||
    data.personId !== account.personId ||
    !Array.isArray(data.people)
  )
    throw Error();
  return data.people as TeamPhone[];
}
