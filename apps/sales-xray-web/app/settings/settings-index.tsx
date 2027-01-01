"use client";

/**
 * Settings: one list, every setting one tap away, as iPhone Settings is
 * (owner, 18 Dec 2026: "the navigation of Settings is bad"; "decide, from a
 * sales point of view, which setting an owner should see first"); on a
 * computer the same cards side by side.
 *
 * The cards, their order, pictures and colours are the map (settings-map.ts).
 * A row is an icon, a name and what it is set to now (settings-values.ts).
 * Amber words are the ones waiting for you.
 */
import { companySettingAllowed } from "./settings-sections";
import { useCompanyApp } from "../company-app";
import Link from "next/link";
import { ChevronRight, LogOut, Moon, Search, Sun, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Fragment, useMemo, useRef, useState, type ReactNode } from "react";

import { useSalesXraySignOut } from "../account-navigation";
import { useTheme } from "../lightbox/theme-provider";
import { accountInitials } from "../shell/account-initials";
import { OPEN_SWITCHER_EVENT } from "../shell/shell-store";
import { OrgLogo } from "../shell/org-logo";
import { useShellProfile } from "../shell/profile-store";
import { AccountAvatarImage } from "../speaker-avatar";
import { useDesk } from "../ui/desk";
import { useWorkspaceAccess } from "../workspace-access";
import { useCanHere } from "../workspace-role";
import { DaySummaryRow } from "./day-summary";
import { LayoutRow, RecordingHero, useInOrganisation } from "./settings-hub";
import {
  cardName,
  cardsFor,
  isSwitch,
  MAP_DESK,
  MAP_DESK_PERSONAL,
  MAP_OWNER,
  MAP_PERSONAL,
  settingIcon,
  settingTone,
  type SettingTone,
} from "./settings-map";
import { sectionById, type SettingsSectionId } from "./settings-sections";
import { useSettingValues, type SettingValue } from "./settings-values";
import { SetupHero, SetupOutline, setupShows } from "./setup-checklist";
import { ThemePills } from "./theme-pills";
import styles from "./settings-index.module.css";

/** What people type for it, beyond its name and its line. */
const WORDS: Partial<Record<SettingsSectionId, string>> = {
  "lead-rules":
    "lead rules split percent share assign routing round robin work hours working hours response time untouched limit leave",
  apps: "whatsapp facebook meta instagram messenger google ads connect calls",
  sources: "facebook lead form sheet webhook import website csv",
  stages: "pipeline status won lost",
  duplicates: "merge same person double repeat twice",
  phones: "recording call recording setup android sellers",
  "call-ai": "report analysis audio ai read",
  "analysis-time": "minutes hours top up usage left",
  team: "members invite roles permission admin manager seller leave people",
  organisation: "logo gst address domain name company",
  plan: "billing invoice payment price seats card",
  "ai-replies": "automatic reply whatsapp bot",
  email: "gmail mailbox template campaign",
  profile: "photo name phone number language theme",
  selling: "available free leave calling sim",
  sounds: "ringtone notification tone",
  security: "password login google apple sign out phone delete account",
  "ai-apps": "chatgpt claude mcp",
  notifications: "alerts reminder vibration quiet push daily summary report",
  "call-uploads": "recordings folder mobile data wifi failed",
  devices: "app download microphone dark light",
  "app-updates": "newest latest version new release play store refresh",
  "team-sounds": "sound everyone",
  developers: "api key webhook mcp docs",
  pulse: "vitals attendance link",
  privacy: "usage analytics tracking",
  help: "support contact guide",
};

function Tile({
  icon: Icon,
  tone,
}: {
  icon: LucideIcon;
  tone: SettingTone | "out";
}) {
  return (
    <span className={styles.tile} data-tone={tone} aria-hidden="true">
      <Icon size={18} strokeWidth={2} />
    </span>
  );
}

/** You, in your own row. */
function Face() {
  const profile = useShellProfile(useWorkspaceAccess()?.authenticated === true);
  const email = profile?.email ?? null;
  return (
    <span className={styles.face} aria-hidden="true">
      <AccountAvatarImage key={email ?? ""} photoUrl={profile?.photo_url}>
        {accountInitials(profile?.name?.trim() || null, email) || "You"}
      </AccountAvatarImage>
    </span>
  );
}

/** Your company, by its own logo once it has one. */
function CompanyMark() {
  const access = useWorkspaceAccess();
  const here = access?.workspaces?.find(
    (workspace) => workspace.tenant_id === access.context?.tenantId,
  );
  const icon = (
    <Tile
      icon={settingIcon("organisation")}
      tone={settingTone("organisation")}
    />
  );
  return here?.logo_url ? (
    <span className={styles.logo} aria-hidden="true">
      <OrgLogo src={here.logo_url} fallback={icon} />
    </span>
  ) : (
    icon
  );
}

function Row({
  id,
  value,
  feature,
}: {
  id: SettingsSectionId;
  value?: SettingValue;
  /** Its name in what is counted, where it had one before. */
  feature?: string;
}) {
  return (
    <li>
      <Link
        href={value?.href ?? `/settings/${id}`}
        prefetch={false}
        className={styles.row}
        data-section={id}
        data-sx-feature={id === "lead-rules" ? "settings_hub_split" : feature}
      >
        {id === "profile" ? (
          <Face />
        ) : id === "organisation" ? (
          <CompanyMark />
        ) : (
          <Tile icon={settingIcon(id)} tone={settingTone(id)} />
        )}
        <span className={styles.name}>{sectionById(id).label}</span>
        {value ? (
          <span className={styles.value} data-wants={value.wants || undefined}>
            {value.text}
          </span>
        ) : null}
        <ChevronRight size={16} aria-hidden="true" className={styles.chevron} />
      </Link>
    </li>
  );
}

function LookRow() {
  const theme = useTheme();
  if (!theme) return null;
  return (
    <li className={styles.row}>
      <Tile icon={theme.preference === "dark" ? Moon : Sun} tone="me" />
      <span className={styles.name} id="settings-look">
        Look
      </span>
      <ThemePills labelledBy="settings-look" />
    </li>
  );
}

function SignOut() {
  const { signOut, signingOut, error } = useSalesXraySignOut();
  return (
    <section aria-label="Sign out">
      <ul className={styles.card}>
        <li>
          <button
            data-sx-feature="settings_index_sign_out"
            type="button"
            className={styles.row}
            data-out=""
            onClick={() => void signOut()}
            disabled={signingOut}
          >
            <Tile icon={LogOut} tone="out" />
            <span className={styles.name}>
              {signingOut ? "Signing out…" : "Sign out"}
            </span>
          </button>
        </li>
      </ul>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

const plain = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Every word typed starts a word of the setting's name, line or keywords. */
export function matches(id: SettingsSectionId, typed: string): boolean {
  const section = sectionById(id);
  const words = plain(
    `${section.label} ${section.hint} ${WORDS[id] ?? ""}`,
  ).split(" ");
  return plain(typed)
    .split(" ")
    .every((part) => words.some((word) => word.startsWith(part)));
}

function Shown({
  label,
  name,
  children,
}: {
  label?: string;
  name: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={name}>
      {label ? <h2 className={styles.label}>{label}</h2> : null}
      <ul className={styles.card}>{children}</ul>
    </section>
  );
}

export function SettingsIndex({
  kind,
  desk = false,
}: {
  kind: "owner" | "personal";
  /** A computer: what is left to set up on top, then the cards side by side. */
  desk?: boolean;
}) {
  const canHere = useCanHere();
  const companyApp = useCompanyApp();
  const access = useWorkspaceAccess();
  const canSwitch =
    (companyApp || access?.companiesOnly) &&
    (access?.workspaces?.filter(
      (w) => w.kind === "organisation" && w.sales_xray_enabled,
    ).length ?? 0) > 1;
  const inOrganisation = useInOrganisation();
  const [typed, setTyped] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const columns = useMemo(() => {
    const map = desk
      ? kind === "owner"
        ? MAP_DESK
        : MAP_DESK_PERSONAL
      : [kind === "owner" ? MAP_OWNER : MAP_PERSONAL];
    return map.map((column) =>
      cardsFor(column, (id) => {
        if (companyApp && !companySettingAllowed(id)) return false;
        // The team's day is for who runs the leads, as on Phone & alerts.
        if (isSwitch(id))
          return inOrganisation && canHere("leads.manage") === true;
        const { needs, org } = sectionById(id);
        return (!org || inOrganisation) && (!needs || canHere(needs) === true);
      }),
    );
  }, [companyApp, canHere, desk, inOrganisation, kind]);
  const ids = useMemo(
    () =>
      columns
        .flat()
        .flatMap((card) => card.ids)
        .filter((id): id is SettingsSectionId => !isSwitch(id)),
    [columns],
  );
  const { values, setup, recording } = useSettingValues(kind, ids);
  const asked = plain(typed);
  const found = asked
    ? ids
        .filter((id) => matches(id, asked))
        // The setting called that comes before one that only mentions it.
        .sort((a, b) => Number(named(b, asked)) - Number(named(a, asked)))
    : null;
  // A seller's computer had these names before the two lists were one.
  const feature = (id: SettingsSectionId) =>
    desk && kind === "personal"
      ? id === "profile"
        ? "settings_hub_edit_profile"
        : "settings_hub_settings_open"
      : undefined;
  const drawn = columns.map((cards) =>
    cards.map((card) => (
      <Shown
        key={card.ids[0]}
        label={card.label && cardName(card)}
        name={cardName(card)}
      >
        {card.ids.map((id) =>
          id === "look" ? (
            <Fragment key={id}>
              <LookRow />
              {desk ? <LayoutRow /> : null}
            </Fragment>
          ) : id === "day-summary" ? (
            <DaySummaryRow key={id} />
          ) : (
            <Row key={id} id={id} value={values[id]} feature={feature(id)} />
          ),
        )}
      </Shown>
    )),
  );
  return (
    <div className={styles.index} data-hub={kind} data-settings-index="">
      <h1 className={styles.readerOnly}>Settings</h1>
      {!desk || companyApp ? null : kind === "personal" ? (
        <RecordingHero state={recording} />
      ) : setup?.whole || setupShows(setup) ? (
        <SetupHero setup={setup} />
      ) : (
        <SetupOutline />
      )}
      <div className={styles.search} role="search">
        <Search size={18} aria-hidden="true" />
        <input
          data-sx-feature="settings_index_search"
          data-sx-search=""
          data-sx-results={found?.length}
          ref={field}
          type="text"
          inputMode="search"
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label="Search settings"
          placeholder="Search settings"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
        {typed ? (
          <button
            data-sx-feature="settings_index_search_clear"
            data-sx-clears="settings_index_search"
            type="button"
            aria-label="Clear"
            onClick={() => {
              setTyped("");
              field.current?.focus();
            }}
          >
            <X size={16} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {canSwitch && (!asked || plain("Change company").includes(asked)) && (
        <Shown name="Company">
          <li>
            <button
              type="button"
              data-sx-feature="settings_switch_company"
              className={styles.row}
              onClick={() =>
                window.dispatchEvent(new Event(OPEN_SWITCHER_EVENT))
              }
            >
              <CompanyMark />
              <span className={styles.name}>Change company</span>
              <ChevronRight size={16} className={styles.chevron} aria-hidden />
            </button>
          </li>
        </Shown>
      )}
      {found ? (
        found.length > 0 ? (
          <Shown name="Found">
            {found.map((id) => (
              <Row key={id} id={id} value={values[id]} />
            ))}
          </Shown>
        ) : canSwitch && plain("Change company").includes(asked) ? null : (
          <p className={styles.none} role="status">
            <Search size={22} aria-hidden="true" />
            Nothing for “{typed.trim()}”
          </p>
        )
      ) : desk ? (
        <div className={styles.columns}>
          {drawn.map((column, at) => (
            <div key={at} className={styles.column}>
              {column}
              {at === drawn.length - 1 ? <SignOut /> : null}
            </div>
          ))}
        </div>
      ) : (
        <>
          {drawn}
          <SignOut />
        </>
      )}
    </div>
  );
}

/** A group's own address (an old link, a hint's door) in the same rows. */
export function SettingsGroupIndex({
  groups,
  mine,
}: {
  groups: readonly { name: string; ids: readonly SettingsSectionId[] }[];
  /** Your own group ends with the look and the way out. */
  mine: boolean;
}) {
  const desk = useDesk();
  const ids = useMemo(() => groups.flatMap((group) => group.ids), [groups]);
  const { values } = useSettingValues("owner", ids);
  return (
    <div className={styles.index} data-hub="group">
      {groups
        .filter((group) => group.ids.length > 0)
        .map((group, at) => (
          <Shown
            key={group.name}
            // The first is the screen's own title.
            label={at > 0 ? group.name : undefined}
            name={group.name}
          >
            {group.ids.map((id) => (
              <Row key={id} id={id} value={values[id]} />
            ))}
          </Shown>
        ))}
      {mine ? (
        <>
          <Shown name="Look">
            <LookRow />
            {desk ? <LayoutRow /> : null}
          </Shown>
          <SignOut />
        </>
      ) : null}
    </div>
  );
}

const named = (id: SettingsSectionId, asked: string) =>
  plain(sectionById(id).label).includes(asked);

/** The list before it is known whose it is: the same search field and rows. */
export function SettingsIndexOutline() {
  return (
    <div className={styles.outline} aria-hidden="true">
      <span className={styles.search} />
      {[4, 3, 3].map((rows, card) => (
        <span key={card} className={styles.card}>
          {Array.from({ length: rows }, (_, row) => (
            <span key={row} className={styles.row}>
              <span className={styles.ghostTile} />
              <span
                className={styles.ghost}
                style={{ width: `${34 + ((row * 17 + card * 9) % 26)}%` }}
              />
            </span>
          ))}
        </span>
      ))}
    </div>
  );
}
