/**
 * Manage's side panel (BUILD-PLAN S1a; IA.md §1.5; A "Final round 3"): the
 * workspace's settings in the groups and the order of Settings' own map
 * (settings/settings-map.ts), Leads · Calls · Company · Set once, names only,
 * one level. Built from the same sections Settings lists today
 * (settings/settings-sections.ts) and the organisation hub's tabs
 * (organisation/hub-tabs.ts): every row opens an address that works now.
 * Sections without a page of their own stay hidden (later) so no row is a dead
 * click (owner, 11 Dec): Targets & nudges and Notification defaults live in
 * Home › Team controls, Tags in Leads › Manage tags, Duplicates later. The
 * three rows that all opened Lead sources are one row, Lead sources.
 *
 * Who sees what (IA §1.5, last paragraph): owners and admins every group;
 * managers all but Plan & billing and Developers; viewers Company › Team &
 * roles and Company, read only; finance Plan & billing first, plus
 * Workspace and Team & roles, read only; sellers no Manage at all.
 */
import { can, type Capability } from "../../organisation/roles";
import { SETTINGS_SECTIONS } from "../../settings/settings-sections";
import type { CalmItem, CalmViewer } from "./calm-areas";

export type ManageGroupKey = "leads" | "calls" | "company" | "once";

export type ManageGroup = {
  key: ManageGroupKey;
  label: "Leads" | "Calls" | "Company" | "Set once";
  items: CalmItem[];
};

type Section = Omit<CalmItem, "readOnly"> & {
  group: ManageGroupKey;
  /** May change it. */
  edit: Capability[];
  /** May open it to read (shown with a Read only chip). */
  read?: Capability[];
  /** Not shown yet (its page comes with S7b). */
  later?: true;
};

const GROUPS: { key: ManageGroupKey; label: ManageGroup["label"] }[] = [
  { key: "leads", label: "Leads" },
  { key: "calls", label: "Calls" },
  { key: "company", label: "Company" },
  { key: "once", label: "Set once" },
];

/** Home's Team controls holds targets, nudges and team alerts until S7b. */
const TEAM_CONTROLS = "/dashboard";

export const MANAGE_SECTIONS: readonly Section[] = [
  {
    group: "leads",
    key: "who",
    label: "Who gets which leads",
    href: "/settings/lead-rules",
    also: ["/leads?tab=team"],
    edit: ["leads.manage"],
  },
  {
    group: "leads",
    key: "connections",
    label: "Connections",
    href: "/settings/apps",
    also: ["/settings/pulse", "/settings/apps/*"],
    edit: ["leads.manage"],
  },
  {
    group: "leads",
    key: "facebook",
    label: "Lead sources",
    href: "/settings/sources",
    also: ["/settings/forms", "/leads?tab=sources"],
    edit: ["leads.manage"],
  },
  {
    group: "leads",
    key: "forms",
    label: "Choose forms",
    href: "/settings/sources",
    edit: ["leads.manage"],
    later: true,
  },
  {
    group: "leads",
    key: "stages",
    label: "Lead stages",
    href: "/settings/stages",
    also: ["/organisation/stages", "/leads?tab=stages"],
    edit: ["leads.manage"],
  },
  {
    group: "leads",
    key: "keep-fresh",
    label: "Keep lists fresh",
    href: "/settings/keep-lists-fresh",
    edit: ["org.manage"],
    read: ["leads.manage"],
  },
  {
    group: "leads",
    key: "sources",
    label: "Other lead sources",
    href: "/settings/sources",
    edit: ["leads.manage"],
    later: true,
  },
  {
    group: "leads",
    key: "messages",
    label: "Messages & AI replies",
    href: "/settings/ai-replies",
    also: ["/settings/messages"],
    edit: ["leads.manage"],
  },
  {
    group: "leads",
    key: "tags",
    label: "Tags",
    // Leads › Manage tags until S7b gives Tags its page.
    href: "/leads",
    also: ["/settings/tags"],
    edit: ["leads.manage"],
    later: true,
  },
  {
    group: "leads",
    key: "duplicates",
    label: "Duplicates",
    href: "/settings/duplicates",
    edit: ["leads.manage"],
    later: true,
  },
  {
    group: "calls",
    key: "phones",
    label: "Recordings & phones",
    href: "/settings/phones",
    edit: ["leads.manage"],
  },
  {
    group: "calls",
    key: "call-ai",
    label: "AI on calls",
    href: "/settings/call-ai",
    edit: ["leads.manage"],
  },
  {
    group: "company",
    key: "team",
    label: "Team & roles",
    href: "/settings/team",
    also: ["/organisation?tab=members", "/organisation/people/*"],
    edit: ["members.manage", "leads.manage"],
    read: ["team.view", "billing.view"],
  },
  {
    group: "company",
    key: "targets",
    label: "Targets & nudges",
    href: TEAM_CONTROLS,
    also: ["/settings/targets"],
    edit: ["leads.manage"],
    later: true,
  },
  {
    group: "company",
    key: "workspace",
    label: "Workspace",
    href: "/settings/organisation",
    edit: ["org.manage"],
    read: ["leads.manage", "team.view", "billing.view"],
  },
  {
    group: "company",
    key: "plan",
    label: "Plan & billing",
    href: "/settings/plan",
    also: [
      "/plans",
      "/billing",
      "/account/billing/*",
      "/account/billing",
      "/settings/analysis-time",
    ],
    edit: ["billing.view"],
  },
  {
    group: "company",
    key: "alerts",
    label: "Notification defaults",
    href: TEAM_CONTROLS,
    also: ["/settings/team-alerts"],
    edit: ["leads.manage"],
    later: true,
  },
  {
    group: "once",
    key: "sounds",
    label: "Alert sounds",
    href: "/settings/team-sounds",
    edit: ["leads.manage"],
  },
  {
    group: "once",
    key: "developers",
    label: "Developers",
    href: "/settings/developers",
    also: ["/organisation?tab=integrations"],
    edit: ["org.manage"],
  },
];

/** A setting has one name everywhere: the one its own page and Settings say
 *  (22 Dec 2026). Rows with no section of that address keep the name here. */
function nameOf(href: string, own: string): string {
  const id = href.match(/^\/settings\/([^/?]+)$/)?.[1];
  return SETTINGS_SECTIONS.find((item) => item.id === id)?.label ?? own;
}

/** Manage's groups for this viewer: only an organisation's, only what the
 *  role may open, empty groups left out. */
export function manageNav(viewer: CalmViewer): ManageGroup[] {
  if (viewer.kind !== "organisation") return [];
  const has = (caps: readonly Capability[] = []) =>
    caps.some((cap) => can(viewer.role, cap));
  return GROUPS.map(({ key, label }) => ({
    key,
    label,
    items: MANAGE_SECTIONS.filter(
      (section) =>
        section.group === key &&
        !section.later &&
        (has(section.edit) || has(section.read)),
    ).map(({ key: id, label: name, href, also, edit }) => ({
      key: id,
      label: nameOf(href, name),
      href,
      ...(also ? { also } : {}),
      ...(has(edit) ? {} : { readOnly: true }),
    })),
  })).filter((group) => group.items.length > 0);
}

/** Where the rail's Manage opens: Plan & billing for finance (IA §1.2),
 *  Team & roles for whoever sees the team, else the first section. */
export function manageHref(viewer: CalmViewer): string {
  if (
    can(viewer.role, "billing.view") &&
    !can(viewer.role, "leads.manage") &&
    !can(viewer.role, "team.view")
  )
    return "/settings/plan";
  const items = manageNav(viewer).flatMap((group) => group.items);
  return (
    (items.find((item) => item.key === "team") ?? items[0])?.href ?? "/settings"
  );
}
