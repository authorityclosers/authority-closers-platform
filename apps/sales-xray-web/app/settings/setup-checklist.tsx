"use client";

/**
 * What's left to set up, on top of Settings (owner's round-2 board 7, option
 * A with B's checklist, 20 Nov 2026; sx-redesign pick C, 21 Nov 2026: a ring
 * and "Your company is 4 of 5 set up"). Every step left is one tap from here,
 * the next one first with the solid button (22 Dec 2026: "3 of 5" said how far
 * and gave no quick way through).
 * Owners, admins and managers of an organisation; read from what the app
 * already reads (the company, seats, connected apps, working hours, sellers'
 * phones). Each answer shows as it comes; the count waits for all of them. A
 * read that fails leaves its line out rather than guessing.
 */
import Link from "next/link";
import {
  Building2,
  CheckCircle2,
  Clock,
  Plug,
  Smartphone,
  UserRoundPlus,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import {
  phoneNeedsHelp,
  readCaptureTeam,
} from "../capture-setup/capture-setup-client";
import {
  readOrganisationSettings,
  readSeats,
} from "../organisation/organisation-api";
import type { Capability } from "../organisation/roles";
import { Skeleton } from "../ui/kit";
import { useWorkspaceAccess } from "../workspace-access";
import { useCanHere } from "../workspace-role";
import { readHealth, type AppKey } from "./connected-apps-client";
import { readNotify } from "./notifications-client";
import { useOrgName } from "./scope-chip";
import styles from "./setup-checklist.module.css";

export type SetupItem = {
  key: "company" | "team" | "sources" | "hours" | "phones";
  done: boolean;
  /** What to do, said as the action. */
  todo: string;
  /** Its name once done. */
  name: string;
  href: string;
};

/**
 * What the hub's cards say in one short line (sx-redesign pick C, 21 Nov
 * 2026: "Sellers' phones 4 of 6 ready"), from the same reads as the checklist.
 * A read that failed leaves its fact out; the card keeps its plain line.
 */
export type SetupFacts = {
  people?: number;
  invited?: number;
  phonesReady?: number;
  phonesTotal?: number;
  appsConnected?: number;
  /** Connected before, and stopped working. */
  appsToFix?: number;
  /** Apps that bring new leads by themselves: lead ads, forms, websites. */
  sourcesOn?: number;
  companyDone?: boolean;
  hoursSet?: boolean;
};

export type Setup = {
  items: SetupItem[];
  facts: SetupFacts;
  /** Every read answered, or failed: the count is the whole count. */
  whole: boolean;
  /** The steps still being read, until then. */
  waiting?: readonly SetupItem["key"][];
};

/**
 * Whether the card can show: all is in, or only the sellers' phones are still
 * read (each phone is asked about, so they answer last).
 */
export const setupShows = (setup: Setup | null): setup is Setup =>
  setup !== null &&
  setup.items.length > 0 &&
  (setup.whole ||
    (setup.waiting?.length === 1 && setup.waiting[0] === "phones"));

/** The steps in the order a new company does them. */
const ORDER: readonly SetupItem["key"][] = [
  "company",
  "team",
  "sources",
  "hours",
  "phones",
];

/** Team with its invite form up. */
export const INVITE_HREF = "/settings/team?invite=1";
/** Who gets new leads with the work hours open, ready to save. */
export const HOURS_HREF = "/settings/lead-rules?part=hours";

type Part = { item: SetupItem; facts: SetupFacts };

/** The apps new leads come in from by themselves (Settings > Lead sources). */
const LEAD_APPS: ReadonlySet<AppKey> = new Set([
  "meta_leads",
  "google_ads",
  "webhook_sources",
]);

/** One read for each step, what it says about it and the cards' facts. */
const PARTS: Record<
  SetupItem["key"],
  (tenantId: string, signal?: AbortSignal, account?: string) => Promise<Part>
> = {
  company: async (tenantId, signal) => {
    const value = await readOrganisationSettings(tenantId, signal);
    const done = Boolean(value.logo_url || value.legal_name || value.gstin);
    return {
      facts: { companyDone: done },
      item: {
        key: "company",
        done,
        todo: "Add your company's logo and details",
        name: "Company",
        href: "/settings/organisation",
      },
    };
  },
  team: async (_, signal) => {
    const seats = await readSeats(signal);
    return {
      facts: { people: seats.activeMembers, invited: seats.pendingInvites },
      item: {
        key: "team",
        done: seats.activeMembers + seats.pendingInvites > 1,
        todo: "Invite your team",
        name: "Team",
        href: INVITE_HREF,
      },
    };
  },
  sources: async (_, signal) => {
    const { apps } = await readHealth(signal);
    const on = apps.filter(
      (app) => app.state === "ready" || app.connections.length > 0,
    );
    const connected = on.length;
    return {
      facts: {
        appsConnected: connected,
        appsToFix: apps.filter((app) => app.state === "problem").length,
        sourcesOn: on.filter((app) => LEAD_APPS.has(app.app)).length,
      },
      item: {
        key: "sources",
        done: connected > 0,
        todo: "Connect where your leads come from",
        name: "Lead sources",
        href: "/settings/apps",
      },
    };
  },
  hours: async (_, signal) => {
    const done = (await readNotify(signal)).working_hours !== null;
    return {
      facts: { hoursSet: done },
      item: {
        key: "hours",
        done,
        todo: "Set your team's working hours",
        name: "Working hours",
        href: HOURS_HREF,
      },
    };
  },
  phones: async (_, signal, account) => {
    const { people } = await readCaptureTeam(signal, account);
    const waiting = people.filter(phoneNeedsHelp);
    return {
      facts: {
        phonesTotal: people.length,
        phonesReady: people.length - waiting.length,
      },
      item: {
        key: "phones",
        done: waiting.length === 0,
        todo:
          waiting.length === 1
            ? `Turn on phone setup for ${waiting[0].name}`
            : `Turn on phone setup for ${waiting.length} sellers`,
        name: "Sellers' phones",
        href: "/settings/phones",
      },
    };
  },
};

/**
 * The checklist and the cards' facts from whatever answered. `onPart` hears
 * what is known so far after each answer, so one slow read holds back only
 * its own line.
 */
export async function readSetupFacts(
  tenantId: string,
  signal?: AbortSignal,
  onPart?: (setup: Setup) => void,
  /** A part this person may not read (the seats, for a sales manager). */
  skip: readonly SetupItem["key"][] = [],
  /** Whose reading it is: Sellers' phones then opens with it. */
  account?: string,
): Promise<Setup> {
  const known: Part[] = [];
  const waiting = new Set(ORDER.filter((key) => !skip.includes(key)));
  const setup = (whole: boolean): Setup => ({
    items: known
      .map((part) => part.item)
      .sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key)),
    facts: Object.assign({}, ...known.map((part) => part.facts)),
    whole,
    ...(whole ? {} : { waiting: [...waiting] }),
  });
  await Promise.allSettled(
    [...waiting].map(async (key) => {
      try {
        known.push(await PARTS[key](tenantId, signal, account));
      } finally {
        waiting.delete(key);
        onPart?.(setup(false));
      }
    }),
  );
  return setup(true);
}

/** The checklist alone; one rejected read leaves its line out. */
export async function readSetup(
  tenantId: string,
  signal?: AbortSignal,
): Promise<SetupItem[]> {
  return (await readSetupFacts(tenantId, signal)).items;
}

/** A step's picture and the word on its button. */
const STEP: Record<SetupItem["key"], { icon: LucideIcon; action: string }> = {
  company: { icon: Building2, action: "Add details" },
  team: { icon: UserRoundPlus, action: "Invite" },
  sources: { icon: Plug, action: "Connect" },
  hours: { icon: Clock, action: "Set hours" },
  phones: { icon: Smartphone, action: "Set up phones" },
};

/** The steps only some of them may take: the server's own rule for each. */
const STEP_NEEDS: Partial<Record<SetupItem["key"], Capability>> = {
  company: "org.manage",
  team: "members.manage",
};

/**
 * The setup as one person can act on it: a step left that they may not take (a
 * sales manager and the company's logo) is no step of theirs, and nothing says
 * it waits for them.
 */
export function setupFor(
  setup: Setup,
  may: (capability: Capability) => boolean,
): Setup {
  const closed = setup.items.filter((item) => {
    const needs = STEP_NEEDS[item.key];
    return !item.done && needs !== undefined && !may(needs);
  });
  if (closed.length === 0) return setup;
  const facts = { ...setup.facts };
  for (const { key } of closed) {
    if (key === "company") delete facts.companyDone;
    if (key === "team") {
      delete facts.people;
      delete facts.invited;
    }
  }
  return {
    ...setup,
    items: setup.items.filter((item) => !closed.includes(item)),
    facts,
  };
}

/**
 * The setup and the cards' facts for an organisation's owners, admins and
 * managers; null for everyone else and until the first read answers.
 */
export function useSetup(): Setup | null {
  const canHere = useCanHere();
  const org = useOrgName();
  const context = useWorkspaceAccess()?.context;
  const tenantId = context?.tenantId ?? null;
  const account = context ? `${context.tenantId}:${context.personId}` : "";
  const manages =
    org !== null && tenantId !== null && canHere("leads.manage") === true;
  const company = canHere("org.manage") === true;
  const invites = canHere("members.manage") === true;
  const seats = invites || canHere("billing.view") === true;
  const [setup, setSetup] = useState<{ tenant: string; value: Setup } | null>(
    null,
  );
  useEffect(() => {
    if (!manages || !tenantId) return;
    const controller = new AbortController();
    const show = (value: Setup) => {
      if (controller.signal.aborted) return;
      setSetup((now) =>
        // Read again on the way back: what is on screen stays until all is in.
        now?.tenant === tenantId && now.value.whole && !value.whole
          ? now
          : { tenant: tenantId, value },
      );
    };
    void readSetupFacts(
      tenantId,
      controller.signal,
      show,
      seats ? [] : ["team"],
      account,
    ).then(show);
    return () => controller.abort();
  }, [account, manages, seats, tenantId]);
  const here = manages && setup?.tenant === tenantId ? setup.value : null;
  return useMemo(
    () =>
      here &&
      setupFor(here, (capability) =>
        capability === "org.manage" ? company : invites,
      ),
    [here, company, invites],
  );
}

/** The ring: how many of the setup steps are done. */
function SetupRing({ done, total }: { done: number; total: number }) {
  const r = 34;
  const length = 2 * Math.PI * r;
  const part = total > 0 ? done / total : 0;
  return (
    <span
      className={styles.ring}
      role="progressbar"
      aria-label="Set up"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
    >
      <svg viewBox="0 0 80 80" width="80" height="80" aria-hidden="true">
        <circle className={styles.ringTrack} cx="40" cy="40" r={r} />
        <circle
          className={styles.ringFill}
          cx="40"
          cy="40"
          r={r}
          strokeDasharray={`${length * part} ${length}`}
        />
      </svg>
      <span className={styles.ringWords} aria-hidden="true">
        <b>
          {done} of {total}
        </b>
        <small>set up</small>
      </span>
    </span>
  );
}

/** The same card before the count is known, so nothing below it moves. */
export function SetupOutline() {
  return (
    <div className={styles.card} data-outline="" aria-hidden="true">
      <span className={styles.ring}>
        <svg viewBox="0 0 80 80" width="80" height="80">
          <circle className={styles.ringTrack} cx="40" cy="40" r="34" />
        </svg>
      </span>
      <span className={styles.words}>
        <Skeleton width="52%" height={20} />
        <Skeleton width="38%" height={14} />
      </span>
    </div>
  );
}

/**
 * The hub's one hero (sx-redesign pick C, owner 21 Nov 2026): the ring, how
 * far the company is, and every step left with its own button.
 */
export function SetupHero({ setup }: { setup: Setup | null }) {
  const org = useOrgName();
  const shows = setupShows(setup);
  const checking = shows && !setup.whole;
  // The line that said "Checking" says what came of it, so nothing moves.
  const [checked, setChecked] = useState(false);
  if (checking && !checked) setChecked(true);
  if (!shows) return null;
  const { items } = setup;
  const done = items.filter((item) => item.done);
  const left = items.filter((item) => !item.done);
  const total = items.length + (checking ? 1 : 0);
  const open = left.length > 0 || checking;
  const phonesReady =
    checked && !checking && done.some((item) => item.key === "phones");
  return (
    <section
      className={styles.card}
      aria-label="Setup"
      data-done={open ? undefined : ""}
    >
      <SetupRing done={done.length} total={total} />
      <div className={styles.words}>
        <h2>
          {open ? (
            <>
              Your company is {done.length} of {total} set up
            </>
          ) : (
            <>{org ?? "Your company"} is all set up</>
          )}
        </h2>
        {open ? (
          <ul className={styles.steps}>
            {left.map(({ key, todo, href }, at) => {
              const { icon: Icon, action } = STEP[key];
              return (
                <li key={key} data-next={at === 0 || undefined}>
                  <Icon size={18} aria-hidden="true" />
                  <span>{todo}</span>
                  <Link
                    href={href}
                    className={styles.go}
                    aria-label={`${action}: ${todo}`}
                    data-sx-feature={`setup_${key}`}
                  >
                    {action}
                  </Link>
                </li>
              );
            })}
            {checking || phonesReady ? (
              <li>
                {checking ? (
                  <Smartphone size={18} aria-hidden="true" />
                ) : (
                  <CheckCircle2
                    size={18}
                    aria-hidden="true"
                    className={styles.ok}
                  />
                )}
                <span role="status">
                  {checking
                    ? "Checking your sellers' phones"
                    : "Your sellers' phones are ready"}
                </span>
              </li>
            ) : null}
          </ul>
        ) : (
          <p>
            <CheckCircle2 size={16} aria-hidden="true" className={styles.ok} />
            <span className={styles.next}>Everything is ready.</span>
          </p>
        )}
      </div>
    </section>
  );
}

/** The setup hero on its own, reading for itself. */
export function SetupChecklist() {
  return <SetupHero setup={useSetup()} />;
}
