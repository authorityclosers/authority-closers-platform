"use client";

/**
 * Settings on a phone: one list, every setting one tap away, as iPhone
 * Settings is (owner, 18 Dec 2026: "the navigation of Settings is bad";
 * "decide, from a sales point of view, which setting an owner should see
 * first").
 *
 * The order is what loses sales first: who gets a new lead and whether the
 * apps that bring leads are connected; whether calls are recorded; then the
 * people, the company and the plan; then what answers for you. Your own
 * settings and this phone's come after the company's, and what is set once and
 * forgotten is last. A seller gets recording and alerts first. Why, with the
 * old map beside the new one: ~/orch/out/sx-settings/ia.md.
 *
 * A row is an icon, a name and what it is set to now, when that is already
 * known. The icon's colour says what it is about: green brings and answers
 * leads, blue is calls, violet is the company, grey is you and this phone.
 * Amber words are the ones waiting for you.
 */
import Link from "next/link";
import {
  ChevronRight,
  Handshake,
  LogOut,
  Mail,
  Moon,
  Search,
  Sun,
  UserRoundPlus,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useSalesXraySignOut } from "../account-navigation";
import { useTheme } from "../lightbox/theme-provider";
import { roleLabel } from "../organisation/roles";
import { accountInitials } from "../shell/account-initials";
import { useShellProfile } from "../shell/profile-store";
import { AccountAvatarImage } from "../speaker-avatar";
import { useWorkspaceAccess } from "../workspace-access";
import { useCanHere } from "../workspace-role";
import { splitValue, useLeadSplitLine } from "./lead-split-line";
import {
  LayoutRow,
  useAiAppsValue,
  useInOrganisation,
  useRecording,
} from "./settings-hub";
import {
  phoneName,
  sectionById,
  type SettingsSectionId,
} from "./settings-sections";
import {
  HOURS_HREF,
  INVITE_HREF,
  SetupHero,
  SetupOutline,
  useSetup,
  type Setup,
} from "./setup-checklist";
import { ThemePills } from "./theme-pills";
import styles from "./settings-index.module.css";

type Tone = "leads" | "calls" | "company" | "me";
/** What a row is set to; one that waits for you may open right at the fix. */
type Value = { text: string; wants?: boolean; href?: string } | null;
type Card = {
  /** Said only where who it is for changes. */
  label?: string;
  ids: readonly (SettingsSectionId | "look")[];
};

/** Owners, admins and managers. */
const OWNER: readonly Card[] = [
  { ids: ["lead-rules", "apps", "sources", "stages"] },
  { ids: ["phones", "call-ai", "analysis-time"] },
  { ids: ["team", "organisation", "plan"] },
  { ids: ["ai-replies", "email"] },
  {
    label: "Just me",
    ids: ["profile", "selling", "sounds", "security", "ai-apps"],
  },
  {
    label: "This phone",
    ids: ["notifications", "call-uploads", "devices", "look"],
  },
  {
    label: "Set once",
    ids: ["team-sounds", "developers", "pulse", "privacy", "help"],
  },
];

/**
 * The same on a computer, side by side: the company's leads and calls on the
 * left, the company and you on the right, each card named.
 */
const DESK: readonly (readonly Card[])[] = [
  [
    {
      label: "Leads",
      ids: ["lead-rules", "apps", "sources", "stages", "ai-replies", "email"],
    },
    { label: "Calls", ids: ["phones", "call-ai", "analysis-time"] },
    {
      label: "Set once",
      ids: ["team-sounds", "developers", "pulse", "privacy", "help"],
    },
  ],
  [
    { label: "Company", ids: ["team", "organisation", "plan"] },
    {
      label: "Just me",
      ids: ["profile", "selling", "sounds", "security", "ai-apps", "look"],
    },
    {
      label: "Your phone",
      ids: ["notifications", "call-uploads", "devices"],
    },
  ],
];

/** Sellers, and anyone in a personal workspace. */
const PERSONAL: readonly Card[] = [
  { ids: ["notifications", "call-uploads", "selling", "sounds"] },
  { ids: ["profile", "email", "security", "ai-apps"] },
  { label: "This phone", ids: ["devices", "look"] },
  { ids: ["team", "organisation", "plan", "analysis-time"] },
  { ids: ["privacy", "help"] },
];

const TONE: Partial<Record<SettingsSectionId, Tone>> = {
  "lead-rules": "leads",
  apps: "leads",
  sources: "leads",
  stages: "leads",
  "ai-replies": "leads",
  email: "leads",
  selling: "leads",
  phones: "calls",
  "call-ai": "calls",
  "analysis-time": "calls",
  "call-uploads": "calls",
  team: "company",
  organisation: "company",
  plan: "company",
};

/** A sharper picture than the side list's, where that one is taken or vague. */
const ICON: Partial<Record<SettingsSectionId, LucideIcon>> = {
  "lead-rules": UserRoundPlus,
  email: Mail,
  selling: Handshake,
};

/** What people type for it, beyond its name and its line. */
const WORDS: Partial<Record<SettingsSectionId, string>> = {
  "lead-rules":
    "lead rules split percent share assign routing round robin work hours working hours response time untouched limit leave",
  apps: "whatsapp facebook meta instagram messenger google ads connect calls",
  sources: "facebook lead form sheet webhook import website csv",
  stages: "pipeline status won lost",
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
  security: "password login google apple sign out phone",
  "ai-apps": "chatgpt claude mcp",
  notifications: "alerts reminder vibration quiet push",
  "call-uploads": "recordings folder mobile data wifi failed",
  devices: "app download update microphone dark light",
  "team-sounds": "sound everyone",
  developers: "api key webhook mcp docs",
  pulse: "vitals attendance link",
  privacy: "usage analytics tracking",
  help: "support contact guide",
};

const last = new Map<string, unknown>();

/**
 * What a row said a moment ago, until its read answers again: coming back to
 * Settings never blanks the values. Kept for this page load only, per company.
 */
function useLast<T>(name: string, value: T | null): T | null {
  const tenant = useWorkspaceAccess()?.context?.tenantId ?? null;
  const key = tenant ? `${tenant}:${name}` : null;
  useEffect(() => {
    if (key && value !== null) last.set(key, value);
  }, [key, value]);
  return value ?? (key ? ((last.get(key) as T | undefined) ?? null) : null);
}

/** What each row is set to now, from reads Settings already makes. */
function useValues(kind: "owner" | "personal"): {
  values: Partial<Record<SettingsSectionId, Value>>;
  setup: Setup | null;
} {
  const canHere = useCanHere();
  const access = useWorkspaceAccess();
  const signedIn = access?.authenticated === true;
  const here = access?.workspaces?.find(
    (workspace) => workspace.tenant_id === access.context?.tenantId,
  );
  const setup = useSetup();
  // What was known a moment ago stays until each read answers again.
  const facts = {
    ...useLast("facts", setup?.whole ? setup.facts : null),
    ...setup?.facts,
  };
  const split = useLast(
    "split",
    splitValue(
      useLeadSplitLine(kind === "owner" && canHere("leads.manage") === true),
    ),
  );
  const recording = useLast("recording", useRecording(signedIn));
  const ai = useLast("ai", useAiAppsValue());
  const values: Partial<Record<SettingsSectionId, Value>> = {
    "lead-rules": split ? { text: split } : null,
    // The bar above names the company; this says what you are in it.
    profile:
      here?.kind === "organisation" ? { text: roleLabel(here.role) } : null,
    "ai-apps": ai ? { text: ai } : null,
    notifications: recording
      ? recording.kind === "on"
        ? { text: "Ready" }
        : recording.kind === "off"
          ? { text: "Recording off", wants: true }
          : recording.kind === "fix"
            ? { text: "Needs a fix", wants: true }
            : { text: "Set up", wants: true }
      : null,
    devices:
      recording?.kind === "on" && recording.app
        ? { text: recording.app }
        : null,
  };
  if (facts.appsConnected !== undefined)
    values.apps = facts.appsConnected
      ? { text: `${facts.appsConnected} on` }
      : { text: "None yet", wants: true };
  if (facts.phonesTotal !== undefined)
    values.phones = {
      text: facts.phonesTotal
        ? `${facts.phonesReady ?? 0} of ${facts.phonesTotal} ready`
        : "None yet",
      wants: (facts.phonesReady ?? 0) < facts.phonesTotal,
    };
  if (facts.people !== undefined)
    values.team =
      facts.people + (facts.invited ?? 0) > 1
        ? { text: `${facts.people} people` }
        : { text: "Invite", wants: true, href: INVITE_HREF };
  if (facts.companyDone === false)
    values.organisation = { text: "Add logo", wants: true };
  if (facts.hoursSet === false)
    values["lead-rules"] = {
      text: "Set hours",
      wants: true,
      href: HOURS_HREF,
    };
  return { values, setup };
}

function Tile({ icon: Icon, tone }: { icon: LucideIcon; tone: Tone | "out" }) {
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

function Row({ id, value }: { id: SettingsSectionId; value?: Value }) {
  const section = sectionById(id);
  return (
    <li>
      <Link
        href={value?.href ?? `/settings/${id}`}
        prefetch={false}
        className={styles.row}
        data-section={id}
        data-sx-feature={id === "lead-rules" ? "settings_hub_split" : undefined}
      >
        {id === "profile" ? (
          <Face />
        ) : (
          <Tile icon={ICON[id] ?? section.icon} tone={TONE[id] ?? "me"} />
        )}
        <span className={styles.name}>{phoneName(id)}</span>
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
    `${phoneName(id)} ${section.label} ${section.hint} ${WORDS[id] ?? ""}`,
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
  /** A computer: the set-up card on top, then the cards side by side. */
  desk?: boolean;
}) {
  const canHere = useCanHere();
  const inOrganisation = useInOrganisation();
  const { values, setup } = useValues(kind);
  const [typed, setTyped] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const columns = useMemo(
    () =>
      (desk ? DESK : [kind === "owner" ? OWNER : PERSONAL]).map((column) =>
        column
          .map((card) => ({
            ...card,
            ids: card.ids.filter((id) => {
              if (id === "look") return true;
              const { needs, org } = sectionById(id);
              return (
                (!org || inOrganisation) && (!needs || canHere(needs) === true)
              );
            }),
          }))
          .filter((card) => card.ids.length > 0),
      ),
    [canHere, desk, inOrganisation, kind],
  );
  const asked = plain(typed);
  const found = asked
    ? columns
        .flat()
        .flatMap((card) => card.ids)
        .filter((id): id is SettingsSectionId => id !== "look")
        .filter((id) => matches(id, asked))
        // The setting called that comes before one that only mentions it.
        .sort((a, b) => Number(named(b, asked)) - Number(named(a, asked)))
    : null;
  const drawn = columns.map((cards) =>
    cards.map((card) => (
      <Shown
        key={card.ids[0]}
        label={card.label}
        name={card.label ?? groupName(card.ids[0])}
      >
        {card.ids.map((id) =>
          id === "look" ? (
            <Fragment key={id}>
              <LookRow />
              {desk ? <LayoutRow /> : null}
            </Fragment>
          ) : (
            <Row key={id} id={id} value={values[id]} />
          ),
        )}
      </Shown>
    )),
  );
  return (
    <div className={styles.index} data-hub={kind} data-settings-index="">
      <h1 className={styles.readerOnly}>Settings</h1>
      {!desk ? null : setup?.whole ? (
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
      {found ? (
        found.length > 0 ? (
          <Shown name="Found">
            {found.map((id) => (
              <Row key={id} id={id} value={values[id]} />
            ))}
          </Shown>
        ) : (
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
  const { values } = useValues("owner");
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
          </Shown>
          <SignOut />
        </>
      ) : null}
    </div>
  );
}

const named = (id: SettingsSectionId, asked: string) =>
  plain(phoneName(id)).includes(asked);

/** A card without a label is still a named region for readers. */
const groupName = (id: SettingsSectionId | "look") =>
  id === "look" ? "Look" : sectionById(id).group;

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
