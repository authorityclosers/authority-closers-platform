"use client";

/**
 * The Settings hub: which list this person gets, and what stands on top of it
 * on a computer. Everyone gets the same list (settings-index.tsx), every
 * setting by its name with what it is set to:
 *
 * - An owner, admin or manager: the set-up ring first, with a button for every
 *   step left.
 * - A seller (or a personal workspace): whether their calls are recorded, with
 *   a button only when something is wrong.
 *
 * Nothing here deletes anything; every section keeps its own address.
 */
import { companySettingAllowed } from "./settings-sections";
import { useCompanyApp } from "../company-app";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PhoneCall } from "lucide-react";
import { useEffect, useState } from "react";

import {
  readCaptureSetup,
  type CaptureSetup,
} from "../capture-setup/capture-setup-client";
import { useWorkspaceAccess } from "../workspace-access";
import { useCanHere } from "../workspace-role";
import { useDesk } from "../ui/desk";
import { readAiApps } from "./ai-apps-client";
import {
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
  groupPageGroups,
  type SettingsGroup,
  type SettingsSection,
} from "./settings-sections";
import {
  SettingsGroupIndex,
  SettingsIndex,
  SettingsIndexOutline,
} from "./settings-index";
import { LayoutChoice } from "../shell/layout-choice/layout-choice";
import styles from "./settings-hub.module.css";
import shellStyles from "./settings-shell.module.css";
import { Skeleton } from "../ui/kit";
import { CompanyHistory } from "../capture-setup/company-start";

/**
 * Whether the open workspace is an organisation: true outside the app frame
 * (tests, previews) and while it isn't known, so nothing flickers away.
 */
export function useInOrganisation(): boolean {
  const access = useWorkspaceAccess();
  const here = access?.workspaces?.find(
    (workspace) => workspace.tenant_id === access.context?.tenantId,
  );
  return here ? here.kind === "organisation" : true;
}

/** The sections of each group this person may open, groups with none left out. */
export function useVisibleGroups(): {
  group: SettingsGroup;
  sections: SettingsSection[];
}[] {
  // A section the server would refuse your role isn't listed (Plan & billing
  // for a member of an organisation), nor while your role is unknown (v1.96
  // device polish, lane P: a seller saw the owner's sections for 30 s).
  const companyApp = useCompanyApp();
  const canHere = useCanHere();
  const inOrganisation = useInOrganisation();
  return SETTINGS_GROUPS.map((group) => ({
    group,
    sections: SETTINGS_SECTIONS.filter(
      (item) =>
        (!companyApp || companySettingAllowed(item.id)) &&
        item.group === group &&
        !item.within &&
        (!item.org || inOrganisation) &&
        (!item.needs || canHere(item.needs) === true),
    ),
  })).filter((entry) => entry.sections.length > 0);
}

/** The groups that set things for the whole company, not just you. */
const PERSONAL_GROUPS: readonly SettingsGroup[] = ["Just me", "This phone"];

/**
 * Which hub this person gets: the owner's (setup and company cards) where
 * they can set the company up; the seller's everywhere else, a personal
 * workspace included; "unknown" while the role is still on its way and this
 * browser has never seen one (v1.96 device polish, lane P: a seller saw the
 * owner's groups for 30 s on slow 3G). workspace-role.ts keeps the last role.
 */
export function useHubKind(): "owner" | "personal" | "unknown" {
  const canHere = useCanHere();
  const inOrganisation = useInOrganisation();
  if (!inOrganisation) return "personal";
  const manages = canHere("leads.manage");
  if (manages === null) return "unknown";
  return manages ? "owner" : "personal";
}

/** The hub before the role is known: plain outlines, no one's groups. */
function HubOutline() {
  return (
    <div
      className={shellStyles.loading}
      role="status"
      aria-busy="true"
      aria-label="Loading settings"
      data-hub-outline=""
    >
      {[3, 2].map((rows, panel) => (
        <div
          key={panel}
          className={shellStyles.skeletonPanel}
          aria-hidden="true"
        >
          <span className={shellStyles.skeletonHead}>
            <Skeleton width="34%" height={12} />
          </span>
          {Array.from({ length: rows }, (_, row) => (
            <span key={row} className={shellStyles.skeletonRow}>
              <Skeleton width={36} height={36} />
              <span className={shellStyles.skeletonLines}>
                <Skeleton width="46%" height={12} />
                <Skeleton width="72%" height={10} />
              </span>
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * The Layout row, beside Look (computers only; nothing below 900 px): Classic
 * or New, kept for you on every computer (owner, 11 Dec 2026).
 */
export function LayoutRow() {
  return <LayoutChoice variant="settings" as="li" />;
}

/** What call recording on your phone needs, if anything. */
export type RecordingState =
  | { kind: "on"; app: string | null }
  | { kind: "no-phone" }
  | { kind: "fix" }
  | { kind: "off" };

export function recordingState(setup: CaptureSetup): RecordingState | null {
  if (setup.consent !== "on")
    return setup.required && setup.consent !== "unavailable"
      ? { kind: "off" }
      : null;
  const newest = [...setup.phones].sort((a, b) => b.at.localeCompare(a.at))[0];
  if (!newest) return setup.required ? { kind: "no-phone" } : null;
  if (!newest.recordings) return { kind: "fix" };
  return { kind: "on", app: newest.app_version || null };
}

const RECORDING: Record<
  RecordingState["kind"],
  { title: string; line?: string; action?: string; href?: string }
> = {
  on: { title: "Call recording is on" },
  "no-phone": {
    title: "Set up your phone",
    line: "Then your calls are recorded and get reports.",
    action: "Set up phone",
    href: "/settings/notifications",
  },
  fix: {
    title: "Call recording needs a fix",
    line: "Your phone's recordings are not reaching us.",
    action: "Fix phone setup",
    href: "/settings/notifications",
  },
  off: {
    title: "Call recording is off",
    line: "Turn it on so your calls get reports.",
    action: "Turn on call recording",
    href: "/settings/privacy",
  },
};

/** What the server says of your call recording. */
export type Recording = {
  /** Null when there is nothing to say. */
  state: RecordingState | null;
  /** Your answer to it: "off" ends this phone's uploads, "ask" holds its calls. */
  consent: CaptureSetup["consent"];
};

/**
 * Your call recording, read once: undefined while on its way, null when the
 * read failed.
 */
export function useRecording(enabled: boolean): Recording | null | undefined {
  const [recording, setRecording] = useState<Recording | null | undefined>(
    undefined,
  );
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const say = (value: Recording | null) => {
      if (!controller.signal.aborted) setRecording(value);
    };
    readCaptureSetup(controller.signal).then(
      (setup) => say({ state: recordingState(setup), consent: setup.consent }),
      () => say(null),
    );
    return () => controller.abort();
  }, [enabled]);
  return enabled ? recording : undefined;
}

/**
 * On top of a seller's list on a computer: recording on (no button), or what
 * to fix (one button). Its room is held while it is on its way.
 */
export function RecordingHero({
  state,
}: {
  state: RecordingState | null | undefined;
}) {
  if (state === undefined)
    return (
      <div className={styles.hero} data-outline="" aria-hidden="true">
        <span className={styles.heroTile} />
        <span className={styles.heroWords}>
          <Skeleton width="38%" height={18} />
          <Skeleton width="24%" height={14} />
        </span>
      </div>
    );
  if (!state) return null;
  const words = RECORDING[state.kind];
  const ok = state.kind === "on";
  return (
    <section
      className={styles.hero}
      data-tone={ok ? "good" : "warn"}
      aria-label="Call recording"
    >
      <span className={styles.heroTile} aria-hidden="true">
        <PhoneCall size={24} strokeWidth={1.9} />
      </span>
      <div className={styles.heroWords}>
        <h2>{words.title}</h2>
        {ok ? (
          <p className={styles.chips}>
            <span className={styles.chip} data-tone="good">
              Phone setup done
            </span>
            {state.app ? (
              <span className={styles.chip}>App {state.app}</span>
            ) : null}
          </p>
        ) : (
          <p className={styles.heroLine}>{words.line}</p>
        )}
      </div>
      {!ok && words.href && words.action ? (
        <Link
          data-sx-feature="settings_hub_go"
          href={words.href}
          className={styles.go}
        >
          {words.action}
        </Link>
      ) : null}
    </section>
  );
}

/** How many AI apps you connected: "2 on", "Off"; null while unknown. */
export function useAiAppsValue(): string | null {
  const signedIn = useWorkspaceAccess()?.authenticated === true;
  const [value, setValue] = useState<string | null>(null);
  useEffect(() => {
    if (!signedIn) return;
    const controller = new AbortController();
    readAiApps(controller.signal).then(
      (apps) => {
        if (!controller.signal.aborted)
          setValue(apps.length > 0 ? `${apps.length} on` : "Off");
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [signedIn]);
  return value;
}

/** Sections of a group as rows: those listed on their own and those that open inside another. */
function groupSections(group: SettingsGroup, listed: SettingsSection[]) {
  const ids = new Set(listed.map((section) => section.id));
  return SETTINGS_SECTIONS.filter(
    (section) =>
      section.group === group && (ids.has(section.id) || section.within),
  );
}

/** /settings: the list for whoever opened it. */
export function SettingsHub() {
  const kind = useHubKind();
  const desk = useDesk();
  if (kind !== "unknown")
    return (
      <>
        <CompanyHistory />
        <SettingsIndex kind={kind} desk={desk} />
      </>
    );
  return (
    <div className={styles.hub} data-hub={kind}>
      {/* The top bar already says Settings: the heading is for readers. */}
      <h1 className={styles.readerOnly}>Settings</h1>
      <HubOutline />
      <SettingsIndexOutline />
    </div>
  );
}

/** A group with nothing in it for you (a shared link): the screen that has yours. */
function Elsewhere({ group }: { group: SettingsGroup }) {
  const router = useRouter();
  const to =
    group === "Calls & phones" ? "/settings/call-uploads" : "/settings";
  useEffect(() => router.replace(to), [router, to]);
  return <HubOutline />;
}

/**
 * A group's own page (/settings/group/<slug>, an old link or a hint's door):
 * its sections as the list's own rows. "Just me" lists "This phone" too, then
 * Look and Sign out.
 */
export function SettingsGroupView({ group }: { group: SettingsGroup }) {
  const companyApp = useCompanyApp();
  const groups = useVisibleGroups();
  const kind = useHubKind();
  const listed = (name: SettingsGroup) =>
    groups.find((entry) => entry.group === name)?.sections ?? [];
  const shown = groupPageGroups(group);
  if (shown.every((name) => listed(name).length === 0))
    return kind === "unknown" ? <HubOutline /> : <Elsewhere group={group} />;
  return (
    <SettingsGroupIndex
      groups={shown.map((name) => ({
        name,
        ids: (PERSONAL_GROUPS.includes(name)
          ? groupSections(name, listed(name))
          : listed(name)
        )
          .filter((section) => !companyApp || companySettingAllowed(section.id))
          .map((section) => section.id),
      }))}
      mine={group === "Just me"}
    />
  );
}
