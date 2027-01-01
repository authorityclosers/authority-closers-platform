/**
 * Settings (owner, 20 Oct: "revamp the settings with all this"): one place for
 * the account, the organisation, connected apps, developers and devices. Each
 * section is its own address under /settings; older addresses map here. Pure.
 *
 * Owner's round-2 board 7 (option A, 20 Nov 2026): one Settings, grouped the
 * way an owner thinks (Team, Leads, Calls & phones, Connections, Company, Plan
 * & billing), then Just me and This phone; every group says who it affects
 * (Everyone in the organisation, Just me, This phone). The Organisation hub's
 * settings live here again and its old addresses come here (org-hub.tsx).
 */
import {
  Activity,
  BellRing,
  Blocks,
  Bot,
  Building2,
  CircleUserRound,
  ClipboardList,
  Clock,
  Copy,
  Filter,
  FlaskConical,
  Phone,
  Plug,
  RefreshCw,
  CreditCard,
  Code,
  LifeBuoy,
  Link2,
  Music2,
  PhoneCall,
  Route,
  Sparkles,
  ShieldCheck,
  Smartphone,
  SmartphoneNfc,
  Trash2,
  UsersRound,
  type LucideIcon,
} from "lucide-react";

import type { Capability } from "../organisation/roles";
import type { SettingScope } from "./scope-chip";

export type SettingsSectionId =
  | "profile"
  | "selling"
  | "security"
  | "email"
  | "ai-apps"
  | "plan"
  | "analysis-time"
  | "privacy"
  | "sounds"
  | "organisation"
  | "tests"
  | "delete"
  | "team"
  | "lead-rules"
  | "stages"
  | "duplicates"
  | "call-ai"
  | "phones"
  | "team-sounds"
  | "sources"
  | "apps"
  | "ai-replies"
  | "notifications"
  | "developers"
  | "pulse"
  | "devices"
  | "call-uploads"
  | "app-updates"
  | "help";

export type SettingsGroup =
  | "Team"
  | "Leads"
  | "Calls & phones"
  | "Connections"
  | "Company"
  | "Plan & billing"
  | "Just me"
  | "This phone";

export type SettingsSection = {
  id: SettingsSectionId;
  label: string;
  /** One line under the label in the list. */
  hint: string;
  icon: LucideIcon;
  group: SettingsGroup;
  /**
   * Shown only to roles with this capability (roles.ts), the one its API's
   * server guard asks for; the API still decides the rest.
   */
  needs?: Capability;
  /** The organisation's own: listed only inside an organisation (its address still works). */
  org?: true;
  /** Opens inside that section's screen, so it isn't listed on its own (its address still works). */
  within?: SettingsSectionId;
};

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  {
    id: "team",
    label: "Team & roles",
    hint: "Members, invites and who can do what",
    icon: UsersRound,
    group: "Team",
    org: true,
  },
  {
    // Approved map, slice 5 (22 Oct 2026): Leads' own settings live here.
    id: "lead-rules",
    label: "Who gets new leads",
    hint: "The split, limits, giving leads and work hours",
    icon: ClipboardList,
    group: "Leads",
    needs: "leads.manage",
    org: true,
  },
  {
    id: "stages",
    label: "Lead stages",
    hint: "What your sellers see",
    icon: Route,
    group: "Leads",
    needs: "leads.manage",
    org: true,
  },
  {
    // Two leads that may be one person: merged, or said to be two.
    id: "duplicates",
    label: "Duplicates",
    hint: "Leads that may be the same person",
    icon: Copy,
    group: "Leads",
    needs: "leads.manage",
    org: true,
  },
  {
    id: "sources",
    label: "Lead sources",
    hint: "Lead forms, sheets, webhooks and imports",
    icon: Plug,
    group: "Leads",
    needs: "leads.manage",
    org: true,
  },
  {
    // Board 7's phone setup policy: each seller's phone, ready or what's missing.
    id: "phones",
    label: "Sellers' phones",
    hint: "Each seller's phone: ready to record, or what's missing",
    icon: SmartphoneNfc,
    group: "Calls & phones",
    needs: "team.view",
    org: true,
  },
  {
    id: "call-ai",
    label: "AI on calls",
    hint: "How much AI reads each seller's recorded calls",
    icon: Sparkles,
    group: "Calls & phones",
    needs: "leads.manage",
    org: true,
  },
  {
    // Owner's round-2 board 4: the team's sound for each moment.
    id: "team-sounds",
    label: "Sounds for everyone",
    hint: "The team’s sound for each moment",
    icon: Music2,
    group: "Calls & phones",
    needs: "leads.manage",
    org: true,
  },
  {
    id: "email",
    label: "Email",
    hint: "Your mailbox, templates and campaigns",
    icon: Link2,
    group: "Connections",
    needs: "leads.work",
    org: true,
  },

  {
    id: "apps",
    label: "Connected apps",
    hint: "Lead ads, WhatsApp, Messenger and Instagram",
    icon: Blocks,
    group: "Connections",
    needs: "leads.manage",
    org: true,
  },
  {
    id: "ai-replies",
    label: "AI replies",
    hint: "Suggested and automatic replies to leads",
    icon: Bot,
    group: "Connections",
    needs: "leads.manage",
    org: true,
  },
  {
    id: "developers",
    label: "Developers",
    hint: "API keys, AI assistants (MCP), webhooks and the docs",
    icon: Code,
    group: "Connections",
    needs: "org.manage",
    org: true,
  },
  {
    // Owner, 25 Oct 2026: an organisation links its Pulse org.
    id: "pulse",
    label: "Vitals OS",
    hint: "Your team's profiles from Vitals OS, and what you share with it",
    icon: Link2,
    group: "Connections",
    needs: "org.manage",
    org: true,
  },
  {
    id: "organisation",
    label: "Company",
    hint: "Name, logo, details and your email domains",
    icon: Building2,
    group: "Company",
    org: true,
  },
  {
    // Owner, 26 Dec 2026: tests apart from the work, in one place.
    id: "tests",
    label: "Tests",
    hint: "Test companies and test leads",
    icon: FlaskConical,
    group: "Company",
    needs: "leads.manage",
    org: true,
  },
  {
    id: "plan",
    label: "Plan & billing",
    hint: "Your plan, seats and invoices",
    icon: CreditCard,
    group: "Plan & billing",
    // Billing belongs to whoever pays: the person in a personal workspace,
    // in an organisation the roles that see billing (workspace-role.ts).
    needs: "billing.view",
  },
  {
    // Everyone, members too: how much analysis is left and who adds more
    // (orchestrator, 13 Nov 2026). Time only, never a price.
    id: "analysis-time",
    label: "Analysis time",
    hint: "How much call analysis you have left",
    icon: Clock,
    group: "Plan & billing",
  },
  {
    id: "profile",
    label: "Profile",
    hint: "Your name, photo, phone and theme",
    icon: CircleUserRound,
    group: "Just me",
  },
  {
    // Owner, 22 Oct 2026: salespeople need "much more settings".
    id: "selling",
    label: "Selling",
    hint: "Taking new leads, calling from your phone, alerts, AI on your calls",
    icon: PhoneCall,
    group: "Just me",
  },
  {
    // Owner's round-2 board 4 (option B, 20 Nov 2026): a sound for each
    // moment, hear it as you pick; the team's unless you pick your own.
    id: "sounds",
    label: "Sounds & alerts",
    hint: "Pick or hear a sound for each moment",
    icon: Music2,
    group: "Just me",
  },
  {
    id: "security",
    label: "Sign-in & security",
    // Says only what the rows hold: Apple shows only where it is offered.
    hint: "How you sign in, and signing out",
    icon: ShieldCheck,
    group: "Just me",
  },
  {
    // Owner via the orchestrator, 24 Oct 2026: the AI apps a person connected
    // (Pulse, ChatGPT, Claude) had no screen; everyone, members too.
    id: "ai-apps",
    label: "AI apps",
    hint: "ChatGPT, Claude and Vitals OS with your calls and leads",
    icon: Sparkles,
    group: "Just me",
  },
  {
    // Owner, 24 Oct 2026: usage analytics on by default, each person can turn it off.
    id: "privacy",
    label: "Privacy",
    hint: "Usage analytics, for you and your workspace",
    icon: Activity,
    group: "Just me",
    // Owner, 24 Oct 2026: one screen for your own switches.
    within: "notifications",
  },
  {
    id: "help",
    label: "Help & support",
    hint: "First call guide and support",
    icon: LifeBuoy,
    group: "Just me",
  },
  {
    // Owner, 26 Dec 2026: a company and an account end in one place.
    id: "delete",
    label: "Delete",
    hint: "A company or your account",
    icon: Trash2,
    group: "Just me",
  },
  {
    id: "notifications",
    label: "Phone & alerts",
    hint: "Phone setup, alerts, vibration and usage analytics",
    icon: BellRing,
    group: "This phone",
  },
  {
    // SX-AUTOUPLOAD (owner, 25 Nov 2026: "fix that feature"): whether this phone's lead calls upload by
    // themselves, the last one, what waits and what failed (Retry), the folder and mobile data.
    id: "call-uploads",
    label: "Call uploads",
    hint: "Last upload, waiting and failed calls, recordings folder",
    icon: PhoneCall,
    group: "This phone",
  },
  {
    // Owner, 24 Dec 2026: is this the newest version, and what is new in it.
    id: "app-updates",
    label: "App updates",
    hint: "Your version, what’s new and a check for a newer one",
    icon: RefreshCw,
    group: "This phone",
  },
  {
    id: "devices",
    label: "Apps & devices",
    hint: "The phone app and call recording",
    icon: Smartphone,
    group: "This phone",
    within: "notifications",
  },
];

export const SETTINGS_GROUPS: readonly SettingsGroup[] = [
  "Team",
  "Leads",
  "Calls & phones",
  "Connections",
  "Company",
  "Plan & billing",
  "Just me",
  "This phone",
];

/**
 * The Settings hub (sx-redesign board pick C "Summary first", owner 21 Nov
 * 2026): each group is one card that opens its own page (/settings/group/<slug>)
 * listing its sections, or the section itself when it has only one. "Just me"
 * holds "This phone" too, so an owner sees six company cards and one of their own.
 */
export const GROUP_SLUG: Record<SettingsGroup, string> = {
  Team: "team",
  Leads: "leads",
  "Calls & phones": "calls-phones",
  Connections: "connections",
  Company: "company",
  "Plan & billing": "plan-billing",
  "Just me": "just-me",
  "This phone": "this-phone",
};

export const GROUP_ICON: Record<SettingsGroup, LucideIcon> = {
  Team: UsersRound,
  Leads: Filter,
  "Calls & phones": Phone,
  Connections: Plug,
  Company: Building2,
  "Plan & billing": CreditCard,
  "Just me": CircleUserRound,
  "This phone": Smartphone,
};

/** The group a /settings/group/<slug> address names; null for anything else. */
export function groupBySlug(
  slug: string | null | undefined,
): SettingsGroup | null {
  const hit = SETTINGS_GROUPS.find((group) => GROUP_SLUG[group] === slug);
  return hit ?? null;
}

/** The groups a group page lists: "Just me" shows "This phone" under it. */
export function groupPageGroups(group: SettingsGroup): SettingsGroup[] {
  return group === "Just me" ? ["Just me", "This phone"] : [group];
}

/** Who a group's settings affect. */
export function groupScope(
  group: SettingsGroup,
  inOrganisation: boolean,
): SettingScope {
  if (group === "This phone") return "phone";
  if (group === "Just me" || !inOrganisation) return "me";
  return "everyone";
}

/**
 * Where an old Organisation hub address (/organisation?tab=…&part=…) lives in
 * Settings now (an unknown tab: Settings itself); null for Analytics, the
 * hub's own view, which stays there until the owner's Team today (board 6).
 */
export function hubTabSetting(
  tab: string | null,
  part: string | null,
): string | null {
  switch (tab ?? "overview") {
    case "overview":
      return "/settings";
    case "team":
    // Two older names. A server sends them on by itself (next.config.ts); the
    // phone app's own copy of the pages has no server in between.
    case "members":
      return "/settings/team";
    case "integrations":
      return "/settings/developers";
    case "leads":
      return part === "stages"
        ? "/settings/stages"
        : part === "sources"
          ? "/settings/sources"
          : "/settings/lead-rules";
    case "connections":
      return part === "ai-replies" || part === "developers" || part === "pulse"
        ? `/settings/${part}`
        : "/settings/apps";
    case "call-ai":
      return "/settings/call-ai";
    case "company":
      return "/settings/organisation";
    case "plan":
      return "/settings/plan";
    case "analytics":
      return null;
    default:
      return "/settings";
  }
}

/**
 * Where an /organisation address goes in Settings, with its own query kept
 * (a connect flow's ?connected=…) and tab/part dropped; null for Analytics.
 * Pure, so the server can redirect with it (sx-redesign, 21 Nov 2026).
 */
export function hubQueryTarget(search: URLSearchParams): string | null {
  const to = hubTabSetting(search.get("tab"), search.get("part"));
  if (!to) return null;
  const kept = new URLSearchParams();
  search.forEach((value, key) => {
    if (key !== "tab" && key !== "part") kept.append(key, value);
  });
  const rest = kept.toString();
  return rest ? `${to}?${rest}` : to;
}

export const isSettingsSection = (
  value: string | null | undefined,
): value is SettingsSectionId =>
  SETTINGS_SECTIONS.some((section) => section.id === value);

export const sectionById = (id: SettingsSectionId) =>
  SETTINGS_SECTIONS.find((section) => section.id === id) as SettingsSection;

/**
 * What a setting was called before, or what people type for it: the account
 * dialog's old names (#settings/<name>, /account#<name>), saved links and old
 * messages. Each opens the screen that holds it now, never a missing page.
 */
const OLD_NAMES: Record<string, string> = {
  // You
  general: "profile",
  account: "profile",
  me: "profile",
  name: "profile",
  photo: "profile",
  theme: "profile",
  appearance: "profile",
  language: "profile",
  password: "security",
  login: "security",
  "sign-in": "security",
  signin: "security",
  availability: "selling",
  leave: "selling",
  "work-calls": "selling",
  assistants: "ai-apps",
  chatgpt: "ai-apps",
  claude: "ai-apps",
  mcp: "ai-apps",
  // This phone
  phone: "notifications",
  alerts: "notifications",
  reminders: "notifications",
  permissions: "notifications",
  "phone-setup": "notifications",
  "capture-setup": "notifications",
  uploads: "call-uploads",
  "auto-upload": "call-uploads",
  recordings: "call-uploads",
  app: "devices",
  // Calls
  calls: "group/calls-phones",
  recording: "group/calls-phones",
  ai: "call-ai",
  analysis: "call-ai",
  minutes: "analysis-time",
  time: "analysis-time",
  // Leads
  leads: "group/leads",
  duplicate: "duplicates",
  merge: "duplicates",
  merges: "duplicates",
  rules: "lead-rules",
  routing: "lead-rules",
  split: "lead-rules",
  hours: "lead-rules",
  "working-hours": "lead-rules",
  limits: "lead-rules",
  forms: "sources",
  imports: "sources",
  sheets: "sources",
  "lead-sources": "sources",
  pipeline: "stages",
  "lead-stages": "stages",
  // Connected apps
  connections: "apps",
  "connected-apps": "apps",
  whatsapp: "apps/whatsapp",
  facebook: "apps/lead-ads",
  meta: "apps/lead-ads",
  "lead-ads": "apps/lead-ads",
  instagram: "apps/instagram",
  messenger: "apps/messenger",
  "google-ads": "apps/google-ads",
  websites: "apps/websites",
  messages: "ai-replies",
  mailbox: "email",
  integrations: "developers",
  api: "developers",
  webhooks: "developers",
  vitals: "pulse",
  "vitals-os": "pulse",
  // The company
  members: "team",
  people: "team",
  users: "team",
  roles: "team",
  invites: "team",
  company: "organisation",
  organization: "organisation",
  workspace: "organisation",
  usage: "plan",
  billing: "plan",
  invoices: "plan",
  seats: "plan",
  subscription: "plan",
  support: "help",
  test: "tests",
  "test-leads": "tests",
  close: "delete",
  "delete-account": "delete",
  "delete-company": "delete",
  "delete-organisation": "delete",
};

/** The address of a section, from a new or an old name; Settings itself without one. */
export function settingsPath(section?: string | null): string {
  const name = (section ?? "").trim().toLowerCase();
  if (isSettingsSection(name)) return `/settings/${name}`;
  const now = Object.hasOwn(OLD_NAMES, name) ? OLD_NAMES[name] : null;
  return now ? `/settings/${now}` : "/settings";
}

/** Where an old /account address points: its #section or ?section=. */
export function accountRedirect(hash: string, search: string): string {
  const fromHash = hash.replace(/^#/, "").replace(/^settings\/?/, "");
  const fromQuery = new URLSearchParams(search).get("section");
  return settingsPath(fromHash || fromQuery);
}
