// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
"use client";

import Link from "next/link";
import { Check, ChevronRight } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { analysisTimeHeadline } from "../settings/analysis-time";
import { readAllowance } from "../dashboard/dashboard-data";
import type { Allowance } from "../acquisition-client";
import { readAiApps } from "../settings/ai-apps-client";
import { useRecording } from "../settings/settings-hub";
import { liveBilling } from "../billing/billing-api";
import type { MePlan } from "../billing/contract";
import {
  LEVEL_NAMES,
  readCallAi,
  type CallAiSettings,
} from "../call-ai/call-ai-client";
import { readRouting, type Routing } from "../leads/routing-client";
import { useTheme } from "../lightbox/theme-provider";
import type { SalesXrayWorkspace } from "../sales-xray-workspaces";
import { splitLine } from "../settings/lead-split-line";
import { readNotify, type NotifyPrefs } from "../settings/notifications-client";
import { SetupHero, useSetup } from "../settings/setup-checklist";
import { useCanHere } from "../workspace-role";
import type { DesktopSettingsArea, SettingsSpace } from "./settings-catalog";
import type { SettingsPerson } from "./settings-frame";
import styles from "./settings-frame.module.css";

const PHONE_PATH = "/settings/phones";
const ROUTING_PATH = "/settings/lead-rules";
const TEAM_PATH = "/settings/team";
const PLAN_PATH = "/settings/plan";
const CALL_AI_PATH = "/settings/call-ai";
const PROFILE_PATH = "/settings/profile";

type HomeReads = {
  plan: MePlan | null;
  routing: Routing | null;
  callAi: CallAiSettings | null;
  notifications: NotifyPrefs | null;
  allowance: Allowance | null;
  apps: number | null;
};
const EMPTY: HomeReads = {
  plan: null,
  routing: null,
  callAi: null,
  notifications: null,
  allowance: null,
  apps: null,
};

function useHomeReads(
  space: SettingsSpace,
  tenant: string | undefined,
  canBill: boolean,
  canRoute: boolean,
) {
  const [result, setResult] = useState<{
    key: string;
    value: HomeReads;
  } | null>(null);
  const key = `${tenant ?? ""}:${space}:${canBill}:${canRoute}`;
  useEffect(() => {
    if (!tenant) return;
    const controller = new AbortController();
    const { signal } = controller;
    const company = space === "company";
    const tasks = Promise.all([
      company && canBill
        ? liveBilling.readMePlan(signal).catch(() => null)
        : null,
      company && canRoute ? readRouting(signal).catch(() => null) : null,
      company && canRoute ? readCallAi(signal).catch(() => null) : null,
      !company ? readNotify(signal).catch(() => null) : null,
      !company ? readAllowance(signal).catch(() => null) : null,
      !company
        ? readAiApps(signal).then(
            (apps) => apps.length,
            () => null,
          )
        : null,
    ] as const);
    void tasks.then(
      ([plan, routing, callAi, notifications, allowance, apps]) => {
        if (!signal.aborted)
          setResult({
            key,
            value: { plan, routing, callAi, notifications, allowance, apps },
          });
      },
    );
    return () => controller.abort();
  }, [canBill, canRoute, key, space, tenant]);
  return result?.key === key ? result.value : EMPTY;
}

function formsWithoutRules(routing: Routing) {
  const assigned = new Set(
    routing.rules
      .filter((rule) => rule.enabled && rule.give_to.length)
      .flatMap((rule) =>
        rule.when.flatMap((condition) =>
          condition.field === "form" ? condition.values : [],
        ),
      ),
  );
  return (
    routing.forms?.filter(
      (form) =>
        form.status.toUpperCase() === "ACTIVE" && !assigned.has(form.id),
    ).length ?? 0
  );
}

const count = (n: number, singular: string, plural = `${singular}s`) =>
  `${n} ${n === 1 ? singular : plural}`;

export function DesktopSettingsHome({
  space,
  person,
  avatar,
  workspace,
  areas,
}: {
  space: SettingsSpace;
  person: SettingsPerson;
  avatar: ReactNode;
  workspace: SalesXrayWorkspace | undefined;
  areas: DesktopSettingsArea[];
}) {
  const canHere = useCanHere();
  const company = space === "company";
  const theme = useTheme();
  const recording = useRecording(!company);
  const setup = useSetup();
  const live = useHomeReads(
    space,
    workspace?.tenant_id,
    canHere("billing.view") === true,
    canHere("leads.manage") === true,
  );
  const available = new Map(
    areas.flatMap((area) =>
      area.rows.map((row) => [row.href, { row, tone: area.tone }] as const),
    ),
  );
  const needs: { href: string; title: string; line: string }[] = [];
  const values: { href: string; value: string; label?: string }[] = [];
  if (company) {
    const { phonesTotal, phonesReady, invited, people, appsConnected } =
      setup?.facts ?? {};
    const phonesWaiting =
      phonesTotal !== undefined && phonesReady !== undefined
        ? phonesTotal - phonesReady
        : 0;
    const forms = live.routing ? formsWithoutRules(live.routing) : 0;
    if (invited)
      needs.push({
        href: TEAM_PATH,
        title: `${count(invited, "invitation")} waiting`,
        line: "See who has yet to join.",
      });
    if (phonesWaiting)
      needs.push({
        href: PHONE_PATH,
        title: `${count(phonesWaiting, "phone")} awaiting setup`,
        line: "See what each salesperson needs to turn on.",
      });
    if (forms)
      needs.push({
        href: ROUTING_PATH,
        title: `${count(forms, "form")} without a named assignment`,
        line: "Choose who gets leads from these forms.",
      });
    if (workspace)
      values.push({ href: "/settings/organisation", value: workspace.name });
    if (people !== undefined)
      values.push({
        href: TEAM_PATH,
        value: count(people, "person", "people"),
      });
    if (phonesTotal !== undefined && phonesReady !== undefined)
      values.push({
        href: PHONE_PATH,
        value: `${phonesReady} of ${phonesTotal} ready`,
      });
    if (live.routing)
      values.push({ href: ROUTING_PATH, value: splitLine(live.routing) });
    if (live.callAi)
      values.push({
        href: CALL_AI_PATH,
        value: LEVEL_NAMES[live.callAi.default],
      });
    if (appsConnected !== undefined)
      values.push({
        href: "/settings/apps",
        value: count(appsConnected, "connected app"),
      });
    if (live.plan) {
      const time = live.plan.allowance;
      const left = time.unlimited
        ? "Unlimited minutes"
        : `${Math.max(0, Math.floor(time.availableSeconds / 60))} min left`;
      values.push({
        href: PLAN_PATH,
        value: `${live.plan.plan.name} · ${left}`,
      });
    }
  } else {
    values.push({
      href: PROFILE_PATH,
      label: "Appearance",
      value: theme?.resolved === "dark" ? "Dark" : "Light",
    });
    if (live.allowance)
      values.push({
        href: "/settings/analysis-time",
        value: analysisTimeHeadline(live.allowance),
      });
    if (live.apps !== null)
      values.push({
        href: "/settings/ai-apps",
        value: count(live.apps, "connected app"),
      });
    if (recording?.kind === "off")
      needs.push({
        href: "/settings/privacy",
        title: "Call recording is off",
        line: "Turn it on so your calls get reports.",
      });
    if (recording?.kind === "no-phone" || recording?.kind === "fix")
      needs.push({
        href: "/settings/notifications",
        title:
          recording.kind === "no-phone"
            ? "Set up your phone"
            : "Call recording needs a fix",
        line: "Check recording and uploads on your phone.",
      });
    if (live.notifications) {
      const enabled = [
        live.notifications.new_enquiry,
        live.notifications.follow_up_due,
        live.notifications.missed_follow_up,
      ].filter(Boolean).length;
      values.push({
        href: "/settings/notifications",
        label: "Lead alerts",
        value: enabled ? `${enabled} of 3 on` : "Off",
      });
    }
  }
  const shownNeeds = needs.filter(({ href }) => available.has(href));
  return (
    <div className={styles.home} data-settings-home={space}>
      <section
        className={styles.hero}
        aria-label={company ? "Your company" : "Your account"}
      >
        <span className={styles.heroAvatar}>
          {company ? workspace?.name?.trim().slice(0, 2).toUpperCase() : avatar}
        </span>
        <div className={styles.heroWords}>
          <h1>{company ? (workspace?.name ?? "Manage") : person.name}</h1>
          <p>{company ? "Company settings" : person.line}</p>
        </div>
        {(!company || available.has("/settings/organisation")) && (
          <Link
            href={company ? "/settings/organisation" : PROFILE_PATH}
            scroll={false}
            className={styles.heroLink}
          >
            {company ? "Workspace" : "Your account"}
            <ChevronRight size={16} aria-hidden="true" />
          </Link>
        )}
      </section>
      {company && setup?.items.some(({ done }) => !done) && (
        <SetupHero setup={setup} />
      )}
      {shownNeeds.length ? (
        <section aria-label="Needs you">
          <h2>Needs you</h2>
          <ul className={styles.needs}>
            {shownNeeds.map(({ href, title, line }) => (
              <li key={href}>
                <Link href={href} scroll={false}>
                  <i aria-hidden="true" />
                  <span>
                    <strong>{title}</strong>
                    <small>{line}</small>
                  </span>
                  <ChevronRight size={16} aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : company &&
        setup?.items.length &&
        setup.items.every(({ done }) => done) ? (
        <p className={styles.allSet}>
          <Check size={16} aria-hidden="true" />
          Nothing needs you right now.
        </p>
      ) : null}
      <section aria-label="Most used">
        <h2>Most used</h2>
        <ul className={styles.values}>
          {values.map(({ href, value, label }) => {
            const item = available.get(href);
            if (!item && href !== PROFILE_PATH) return null;
            const Icon = item?.row.Icon;
            return (
              <li key={href}>
                <Link href={href} scroll={false}>
                  {Icon && (
                    <span className={styles.tile} data-tone={item?.tone}>
                      <Icon size={18} aria-hidden="true" />
                    </span>
                  )}
                  <span>
                    <small>{label ?? item?.row.label}</small>
                    <strong>{value}</strong>
                  </span>
                  <ChevronRight size={16} aria-hidden="true" />
                </Link>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
