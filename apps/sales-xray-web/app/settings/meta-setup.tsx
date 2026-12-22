"use client";

/**
 * Facebook and Instagram lead ads: what their screen in Connected apps
 * (app-screens.tsx) says and does beside its rows. How to let Sales XRay read a
 * Page's leads, asking Meta for new ones now, and a Page's forms in words. The
 * Pages, their forms and older leads are managed in one place, Lead sources
 * (owner, 2 Nov 2026).
 */
import { notify } from "../notice-center";
import {
  AppsError,
  checkPage,
  type AppHealth,
  type MetaPage,
  type MetaRun,
} from "./connected-apps-client";
import styles from "./meta-setup.module.css";

const failed = (error: unknown) =>
  error instanceof AppsError
    ? error.message
    : "Check your connection and try again.";

const leads = (count: number) => `${count} lead${count === 1 ? "" : "s"}`;

/** Where a Page's older leads have got to: what was read, new, and already here. */
export function runWords(run: MetaRun | null | undefined): string | null {
  if (!run) return null;
  if (run.state === "blocked")
    return "Older leads stopped: see the Page's problem";
  const found = `${leads(run.seen)} read: ${run.created} new, ${run.here} already in your leads`;
  return run.state === "running"
    ? `Bringing in older leads… ${found} so far`
    : run.seen
      ? `Older leads, last 90 days: ${found}`
      : "Older leads: Meta has none from the last 90 days";
}

/** Which forms bring a Page's leads in, in a few words. */
export function formsWords(page: MetaPage): string {
  if (page.forms === "all") return "All forms, new ones too";
  const names = page.formsCovered.map((form) => form.name);
  if (names.length) return `Forms: ${names.join(", ")}`;
  const count = page.forms.length;
  return `${count} form${count === 1 ? "" : "s"} picked`;
}

/** The Pages as the health read has them, while /meta/status is on its way or can't be read. */
export function pagesFrom(app: AppHealth): MetaPage[] {
  return app.connections.map((item) => ({
    pageId: item.id,
    name: item.label,
    active: item.state !== "off",
    received: 0,
    lastPulledAt: null,
    forms: "all",
    formsCovered: [],
    problem:
      item.state === "problem" && item.words
        ? { kind: "other", text: item.words }
        : null,
  }));
}

/**
 * Meta's Leads Access Manager: once a business uses it, Sales Xray must be on
 * its list. `plain` where a heading of its own already says so (a computer).
 */
export function LeadAccessHelp({ plain = false }: { plain?: boolean }) {
  const steps = (
    <ol>
      <li>
        Open{" "}
        <a
          data-sx-feature="settings_meta_setup_settings_open"
          href="https://business.facebook.com/settings/leads-accesses"
          target="_blank"
          rel="noreferrer"
        >
          Meta Business settings → Integrations → Leads access
        </a>
        .
      </li>
      <li>Pick the Page your lead ads run on.</li>
      <li>
        On the CRMs tab, press Assign CRMs, choose Sales XRay Leads and save.
      </li>
      <li>Come back here and press Check for new leads now.</li>
    </ol>
  );
  return plain ? (
    <div className={styles.help}>{steps}</div>
  ) : (
    <details className={styles.help} open>
      <summary data-sx-feature="settings_meta_setup_allow_sales_xray_in">
        Allow Sales XRay in Leads Access Manager
      </summary>
      {steps}
    </details>
  );
}

/** Asks Meta for these Pages' new leads now and says what came. */
export async function checkPages(on: readonly MetaPage[]): Promise<boolean> {
  try {
    let count = 0;
    for (const page of on) count += await checkPage(page.pageId);
    notify({
      id: "meta-setup",
      tone: "success",
      title: count ? `${leads(count)} came in` : "No new leads yet",
      message: count
        ? "They’re in Leads now."
        : "Sales XRay also checks by itself every 10 minutes.",
      timeout: 6000,
    });
    return true;
  } catch (error) {
    notify({
      id: "meta-setup",
      tone: "error",
      title: "Couldn’t check for new leads",
      message: failed(error),
    });
    return false;
  }
}
