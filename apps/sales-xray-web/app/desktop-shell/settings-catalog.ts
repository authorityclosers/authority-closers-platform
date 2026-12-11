// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
import { BarChart3, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { manageNav } from "./manage-nav";
import type { CalmViewer } from "./route-map";
import { can } from "../organisation/roles";
import {
  groupBySlug,
  hubTabSetting,
  GROUP_LINE,
  SETTINGS_SECTIONS,
  type SettingsGroup,
  type SettingsSection,
} from "../settings/settings-sections";

export type SettingsSpace = "personal" | "company";
export type SettingsTone = "blue" | "teal" | "violet" | "amber";
export type DesktopSetting = {
  href: string;
  label: string;
  lede: string;
  Icon: LucideIcon;
  aliases?: string;
};
export type DesktopSettingsArea = {
  label: string;
  tone: SettingsTone;
  rows: DesktopSetting[];
};

const PERSONAL = new Set([
  "profile",
  "selling",
  "email",
  "notifications",
  "sounds",
  "security",
  "ai-apps",
  "privacy",
  "help",
  "call-uploads",
  "devices",
  "analysis-time",
]);

const COMPANY_GROUP = {
  Team: "People",
  Leads: "Leads",
  "Calls & phones": "Calls",
  Connections: "Company",
  Company: "Company",
  "Plan & billing": "Company",
} as const satisfies Partial<Record<SettingsGroup, string>>;

const COMPANY_TONES = {
  people: "violet",
  leads: "teal",
  calls: "blue",
  company: "amber",
} as const;

const WORDS: Record<string, string> = {
  "lead-rules":
    "assignment routing round robin split kaun lead lega लीड किसको लीड कोणाला",
  phones: "recordings capture auto upload phone कॉल रेकॉर्डिंग",
  "call-ai": "automation analysis dipak",
  sources: "facebook meta ads instagram forms webhooks sheets",
  profile: "name photo appearance theme dark light account",
  notifications: "phone alerts quiet hours push notification",
  security: "password sign in login apple google",
  organisation: "organisation company logo workspace domain",
  team: "people members add people roles salespeople invites",
  plan: "billing minutes seats invoices subscription",
};

const LEDES: Record<string, string> = {
  "lead-rules":
    "Choose who gets leads from each form and how to share the rest.",
  phones:
    "See which salespeople's phones are set up and whether their recordings arrive.",
  "call-ai": "Choose how much AI reads your team's recorded calls.",
  team: "See your team, their invitations and what their roles allow.",
};

function setting(section: SettingsSection): DesktopSetting {
  return {
    href: `/settings/${section.id}`,
    label: section.label,
    lede: LEDES[section.id] ?? section.hint,
    aliases: WORDS[section.id],
    Icon: section.icon,
  };
}

const sections = SETTINGS_SECTIONS.map(setting);
const byHref = new Map(sections.map((item) => [item.href, item]));
const analytics: DesktopSetting = {
  href: "/organisation?tab=analytics",
  label: "Team analytics",
  lede: "See calls and activity over the last 30 days, person by person.",
  Icon: BarChart3,
};
const keepFresh: DesktopSetting = {
  href: "/settings/keep-lists-fresh",
  label: "Keep lists fresh",
  lede: "Choose when older leads move out of your active lists.",
  Icon: SlidersHorizontal,
};
byHref.set(analytics.href, analytics);
byHref.set(keepFresh.href, keepFresh);

export const settingsHome = (space: SettingsSpace) =>
  space === "company" ? "/manage" : "/settings";

export function settingsAreas(
  space: SettingsSpace,
  viewer: CalmViewer,
  allows: (capability: NonNullable<SettingsSection["needs"]>) => boolean | null,
): DesktopSettingsArea[] {
  const organisation = viewer.kind === "organisation";
  const visible = SETTINGS_SECTIONS.filter(
    ({ org, needs }) =>
      (!org || organisation) && (!needs || allows(needs) === true),
  );
  if (space === "personal") {
    const rows = (ids: readonly string[]) =>
      visible.filter(({ id }) => ids.includes(id)).map(setting);
    const company =
      organisation && !manageNav(viewer).length
        ? rows(["team", "organisation"])
        : [];
    const result: DesktopSettingsArea[] = [
      {
        label: "You",
        tone: "blue",
        rows: rows([
          "profile",
          "selling",
          "email",
          "notifications",
          "sounds",
          "security",
          "ai-apps",
          "privacy",
          "help",
        ]),
      },
      {
        label: "This device",
        tone: "teal",
        rows: rows(["call-uploads", "devices", "analysis-time"]),
      },
      {
        label: organisation ? "Your company" : "Plan & billing",
        tone: "violet",
        rows: organisation ? company : rows(["plan"]),
      },
    ];
    return result.filter((area) => area.rows.length);
  }
  return manageNav(viewer)
    .map((group) => {
      const rows: DesktopSetting[] = [];
      for (const item of group.items) {
        const section = byHref.get(item.href);
        if (section) rows.push({ ...section, label: item.label });
      }
      if (group.key === "people" && can(viewer.role, "team.view"))
        rows.push(analytics);
      if (
        group.key === "calls" &&
        can(viewer.role, "team.view") &&
        !rows.some((item) => item.href === "/settings/phones")
      ) {
        rows.unshift(byHref.get("/settings/phones")!);
      }
      if (group.key === "company" && allows("org.manage") === true)
        rows.push(byHref.get("/settings/pulse")!);
      return { label: group.label, tone: COMPANY_TONES[group.key], rows };
    })
    .filter((area) => area.rows.length);
}

export function settingsLocation(path: string, companyAvailable: boolean) {
  const [, root, section, slug] = path.split("/");
  if (root === "manage") return { space: "company" as const };
  if (section === "group") {
    const group = groupBySlug(slug);
    return {
      space:
        companyAvailable && group && group in COMPANY_GROUP
          ? ("company" as const)
          : ("personal" as const),
      area: group
        ? group in COMPANY_GROUP
          ? COMPANY_GROUP[group as keyof typeof COMPANY_GROUP]
          : "You"
        : undefined,
      title: group ?? undefined,
      lede: group ? GROUP_LINE[group] : undefined,
    };
  }
  const current = byHref.get(path);
  if (path === analytics.href)
    return {
      space: companyAvailable ? ("company" as const) : ("personal" as const),
      current,
      area: "People",
    };
  const entry = SETTINGS_SECTIONS.find(({ id }) => id === section);
  const company = companyAvailable && !!current && !PERSONAL.has(section);
  const area =
    entry && entry.group in COMPANY_GROUP && company
      ? COMPANY_GROUP[entry.group as keyof typeof COMPANY_GROUP]
      : current && company
        ? "Leads"
        : undefined;
  return {
    space: company ? ("company" as const) : ("personal" as const),
    current,
    area,
  };
}

export function desktopOrganisationSetting(
  tab: string | null,
  part: string | null,
  viewer: CalmViewer | undefined,
) {
  if (tab === "members") return "/settings/team";
  if (tab === "integrations") return "/settings/developers";
  const classic = hubTabSetting(tab, part);
  return classic === "/settings" && viewer && manageNav(viewer).length
    ? "/manage"
    : classic;
}

export function findSettings(rows: DesktopSettingsArea[], query: string) {
  const words = query.toLocaleLowerCase().trim().split(/\s+/u).filter(Boolean);
  if (!words.length) return [];
  return rows
    .flatMap((area) => area.rows.map((row) => ({ row, area: area.label })))
    .filter(({ row, area }) =>
      words.every((word) =>
        `${row.label} ${row.lede} ${area} ${row.aliases ?? ""}`
          .toLocaleLowerCase()
          .includes(word),
      ),
    )
    .sort(
      (a, b) =>
        Number(
          words.every((word) => b.row.label.toLocaleLowerCase().includes(word)),
        ) -
        Number(
          words.every((word) => a.row.label.toLocaleLowerCase().includes(word)),
        ),
    )
    .slice(0, 6);
}
