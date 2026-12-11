// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
import {
  Archive,
  AppWindow,
  CalendarClock,
  ChartNoAxesColumn,
  ClipboardList,
  Clock3,
  CodeXml,
  Columns3,
  FileText,
  Headphones,
  Inbox,
  LayoutList,
  PhoneOff,
  Plug,
  Route,
  SlidersHorizontal,
  Target,
  Trash2,
  Volume2,
  Wallet,
  CalendarCheck,
  ChartNoAxesCombined,
  House,
  ListTodo,
  LogIn,
  MessagesSquare,
  Phone,
  Settings,
  Sparkles,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import {
  areaFor,
  calmAreas,
  calmPanel,
  matchScore,
  placeOf,
  type CalmAreaKey,
  type CalmItem,
  type CalmOptions,
  type CalmViewer,
} from "./route-map";
import { can } from "../organisation/roles";

export const GROUP_KEYS: readonly CalmAreaKey[] = [
  "home",
  "tasks",
  "leads",
  "chats",
  "calls",
  "ask",
  "results",
  "signin",
  "manage",
];
export type NavGroupKey = CalmAreaKey;
type ViewerRole = CalmViewer["role"];

type NavDefaults = {
  open: readonly NavGroupKey[];
  pins: readonly string[];
  hide: readonly string[];
};
const EMPTY: NavDefaults = { open: ["home"], pins: [], hide: [] };
export const defaultsFor = (role: ViewerRole | undefined): NavDefaults =>
  role === "member"
    ? { ...EMPTY, open: ["home", "leads"], pins: ["/leads?view=to_call"] }
    : role === "finance"
      ? { ...EMPTY, open: ["home", "manage"] }
      : EMPTY;

const GROUP_ABOUT: Record<
  NavGroupKey,
  { Icon: LucideIcon; blurb: string; words: string[] }
> = {
  home: {
    Icon: House,
    blurb: "Your day and how sales are going",
    words: ["dashboard", "today", "आज"],
  },
  tasks: {
    Icon: ListTodo,
    blurb: "What is due and what is coming up",
    words: ["reminder", "काम", "टास्क", "आठवण", "रिमाइंडर"],
  },
  leads: {
    Icon: UsersRound,
    blurb: "New enquiries and follow-ups",
    words: ["enquiry", "inquiry", "लीड", "लीड्स", "एन्क्वायरी", "चौकशी"],
  },
  chats: {
    Icon: MessagesSquare,
    blurb: "Read and reply to messages",
    words: ["whatsapp", "inbox", "चैट", "व्हाट्सऐप"],
  },
  calls: {
    Icon: Phone,
    blurb: "Phone calls, recordings and reports",
    words: ["call log", "कॉल", "फोन"],
  },
  ask: {
    Icon: Sparkles,
    blurb: "Ask for help with a sales call",
    words: ["mentor", "coach", "सीख", "शिकणे", "दीपक"],
  },
  results: {
    Icon: ChartNoAxesCombined,
    blurb: "Sales numbers and progress",
    words: ["performance", "analytics", "ग्रোथ", "प्रगती"],
  },
  signin: { Icon: LogIn, blurb: "Open your account", words: ["login"] },
  manage: {
    Icon: Settings,
    blurb: "People, leads, calls and company settings",
    words: ["settings", "setup", "सेटिंग्स", "सेटिंग", "व्यवस्था"],
  },
};

const ABOUT: Record<string, { blurb: string; words?: string[] }> = {
  "tasks:overdue": { blurb: "Tasks past their due date" },
  "tasks:upcoming": { blurb: "Tasks due after today" },
  "tasks:work": { blurb: "Your work and reminders" },
  "leads:to-call": { blurb: "Leads waiting to hear from you" },
  "leads:never": { blurb: "Leads you have yet to call" },
  "leads:follow-ups": {
    blurb: "The leads to follow up today",
    words: ["followup", "फॉलो अप", "फॉलोअप", "पाठपुरावा"],
  },
  "leads:all": { blurb: "All open leads" },
  "leads:board": {
    blurb: "See leads by stage",
    words: ["pipeline", "स्टेज", "टप्पा"],
  },
  "leads:found": {
    blurb: "Prospects picked up from calls",
    words: ["prospect", "prospects", "प्रॉस्पेक्ट", "ग्राहक"],
  },
  "leads:notes": { blurb: "Notes across your leads" },
  "leads:test": { blurb: "Leads used to test your setup" },
  "leads:older": { blurb: "Leads you have not spoken to lately" },
  "leads:archived": { blurb: "Leads you have put aside" },
  "leads:bin": { blurb: "Deleted leads you can restore" },
  "calls:review": { blurb: "Calls waiting for review" },
  "calls:ready": {
    blurb: "Calls with completed reports",
    words: ["report", "analysis", "रिपोर्ट", "अहवाल"],
  },
  "calls:mine": { blurb: "Calls made or received on your phone" },
  "calls:older": { blurb: "The simple list of saved calls" },
  "ask:lessons": { blurb: "Learn how to handle sales calls" },
  "ask:missions": { blurb: "Put what you learned into practice" },
  "ask:saved": { blurb: "Lessons and answers you kept" },
  "results:growth": {
    blurb: "See how your selling is improving",
    words: ["ग्रोथ", "प्रगती"],
  },
  "results:coaching": {
    blurb: "Your coaching and next steps",
    words: ["mentor", "सीख", "शिकणे"],
  },
  "results:insights": { blurb: "What your team's calls show" },
  "results:numbers": { blurb: "Lead and activity totals" },
  "results:messages": { blurb: "See which messages went out" },
  "manage:team": {
    blurb: "People, invites and what each role can do",
    words: [
      "team",
      "seller",
      "rep",
      "Salesperson",
      "टीम",
      "कंपनी",
      "विक्रेता",
      "सेल्समन",
    ],
  },
  "manage:facebook": {
    blurb: "Where new leads come from",
    words: ["facebook", "meta", "instagram", "forms", "फॉर्म"],
  },
  "manage:who": {
    blurb: "Pick a form, pick a person",
    words: [
      "assign",
      "lead split",
      "kaun lead lega",
      "लीड किसको",
      "लीड कोणाला",
    ],
  },
  "manage:stages": {
    blurb: "Set the steps your leads go through",
    words: ["pipeline", "journey", "स्टेज", "टप्पा"],
  },
  "manage:keep-fresh": { blurb: "Choose when quiet leads move to Older" },
  "manage:messages": { blurb: "Set how AI replies to messages" },
  "manage:phones": {
    blurb: "Whether salespeople's recordings arrive",
    words: ["रिकॉर्डिंग", "अपलोड"],
  },
  "manage:call-ai": { blurb: "Choose what AI does on calls" },
  "manage:sounds": { blurb: "Set call and lead alerts for the team" },
  "manage:workspace": {
    blurb: "Your company name, logo and details",
    words: ["company", "organisation", "कंपनी"],
  },
  "manage:plan": {
    blurb: "Your plan, minutes and invoices",
    words: ["billing", "recharge", "बिलिंग", "प्लान", "मिनट"],
  },
  "manage:connections": {
    blurb: "Connect WhatsApp and other apps",
    words: ["whatsapp", "व्हाट्सऐप"],
  },
  "manage:developers": { blurb: "API keys, webhooks and tools" },
};

const ROW_ICONS: Readonly<Record<string, LucideIcon>> = {
  "tasks:overdue": Clock3,
  "tasks:upcoming": CalendarClock,
  "tasks:work": ClipboardList,
  "leads:to-call": Phone,
  "leads:never": PhoneOff,
  "leads:follow-ups": CalendarClock,
  "leads:all": LayoutList,
  "leads:board": Columns3,
  "leads:found": Inbox,
  "leads:notes": FileText,
  "leads:test": AppWindow,
  "leads:older": Clock3,
  "leads:archived": Archive,
  "leads:bin": Trash2,
  "calls:review": ClipboardList,
  "calls:ready": FileText,
  "calls:older": Clock3,
  "results:growth": ChartNoAxesColumn,
  "results:coaching": Target,
  "results:messages": MessagesSquare,
  "manage:team": UsersRound,
  "manage:facebook": Plug,
  "manage:who": Route,
  "manage:stages": Columns3,
  "manage:keep-fresh": Clock3,
  "manage:messages": MessagesSquare,
  "manage:phones": Headphones,
  "manage:call-ai": Sparkles,
  "manage:sounds": Volume2,
  "manage:workspace": SlidersHorizontal,
  "manage:plan": Wallet,
  "manage:connections": Plug,
  "manage:developers": CodeXml,
};

export type NavPage = CalmItem & {
  Icon: LucideIcon;
  blurb: string;
  words?: readonly string[];
  cluster?: string;
  subPlaces?: NavPage[];
  group: NavGroupKey;
  parent?: string;
};
export type NavGroup = {
  key: NavGroupKey;
  label: string;
  Icon: LucideIcon;
  main: NavPage;
  items: NavPage[];
};
const SUBS: Readonly<Partial<Record<NavGroupKey, string[]>>> = {
  leads: [
    "to-call",
    "never",
    "follow-ups",
    "all",
    "board",
    "found",
    "notes",
    "test",
    "older",
    "archived",
    "bin",
  ],
  calls: ["review", "ready", "mine", "older"],
  ask: ["lessons", "missions", "saved"],
  tasks: ["overdue", "upcoming", "work"],
};
export function desktopGroups(
  viewer: CalmViewer,
  options: CalmOptions = {},
): NavGroup[] {
  return calmAreas(viewer, options).map((area) => {
    const { key, href, label } = area;
    const about = GROUP_ABOUT[key];
    const rowIcon = key === "tasks" ? CalendarCheck : about.Icon;
    const sections = calmPanel(key, viewer, options);
    const page = (item: CalmItem, cluster?: string): NavPage => ({
      ...item,
      Icon: ROW_ICONS[area.key + ":" + item.key] ?? rowIcon,
      group: key,
      cluster,
      blurb: ABOUT[area.key + ":" + item.key]?.blurb ?? about.blurb,
      words: ABOUT[area.key + ":" + item.key]?.words,
    });
    let main: NavPage = { key, href, label, group: key, ...about };
    const rows = sections.flatMap((section) =>
      section.items.map((item) =>
        page(item, key === "manage" ? section.title : undefined),
      ),
    );
    let items: NavPage[];
    if (key === "manage" || key === "results") {
      items = rows;
      main = items.find((item) => item.href === href) ?? main;
      if (key === "results" && can(viewer.role, "team.view")) {
        const growth = items.find((item) => item.key === "growth");
        if (growth) {
          growth.also = undefined;
          growth.subPlaces = [
            {
              ...growth,
              key: "growth-team",
              label: "Team",
              href: "/performance",
              subPlaces: undefined,
              also: undefined,
              parent: growth.href,
            },
          ];
        }
      }
    } else {
      const subKeys = SUBS[key] ?? [];
      main = {
        ...main,
        subPlaces: rows
          .filter((item) => subKeys.includes(item.key))
          .map((item) => ({
            ...item,
            also: item.also?.filter((address) => address !== main.href),
            parent: main.href,
          })),
      };
      items = [main];
    }
    return { key, label, Icon: about.Icon, main, items };
  });
}

export function pagesIn(group: NavGroup): NavPage[] {
  return group.items.flatMap((page) => [page, ...(page.subPlaces ?? [])]);
}

export function activeNav(
  groups: readonly NavGroup[],
  pathname: string | null,
  search: string,
) {
  const { path, params } = placeOf(pathname, search);
  const key = areaFor(pathname, search);
  const group = groups.find((group) => group.key === key) ?? null;
  if (!group) return { group, page: null, sub: null };
  let page = group.main;
  let sub: NavPage | null = null;
  let best = -1;
  for (const row of pagesIn(group)) {
    for (const href of [row.href, ...(row.also ?? [])]) {
      const score = matchScore(href, path, params);
      if (score < 0 || score <= best) continue;
      best = score;
      page = group.items.find((item) => item.href === row.parent) ?? row;
      sub = row.parent ? row : null;
    }
  }
  return { group, page, sub };
}

/** What a person changed (Edit menu), kept in this browser: pinned and hidden entries, the group order, open groups. */
export type NavPrefs = Readonly<{
  pins?: readonly string[];
  hide?: readonly string[];
  order?: readonly NavGroupKey[];
  open?: Readonly<Record<string, boolean>>;
}>;
export const NAV_PREFS_KEY = "sx.nav.v1";
const strings = (v: unknown, max = 60) =>
  Array.isArray(v)
    ? v
        .filter(
          (x): x is string =>
            typeof x === "string" && x.startsWith("/") && x.length < 200,
        )
        .slice(0, max)
    : undefined;
/** Reads saved preferences leniently: anything malformed is ignored. */
export function prefsFrom(raw: unknown): NavPrefs {
  const d =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const order = Array.isArray(d.order)
    ? d.order.filter((k): k is NavGroupKey =>
        (GROUP_KEYS as readonly unknown[]).includes(k),
      )
    : undefined;
  const open =
    d.open && typeof d.open === "object"
      ? (Object.fromEntries(
          Object.entries(d.open as Record<string, unknown>).filter(
            ([k, v]) =>
              (GROUP_KEYS as readonly string[]).includes(k) &&
              typeof v === "boolean",
          ),
        ) as Record<string, boolean>)
      : undefined;
  return {
    pins: strings(d.pins, 12),
    hide: strings(d.hide),
    order: order?.length ? order : undefined,
    open,
  };
}
/** The group order: the person's own first (every group once), Manage always last. */
export function groupOrder(prefs: NavPrefs): NavGroupKey[] {
  const own: NavGroupKey[] = (prefs.order ?? []).filter(
    (k, i, all) => k !== "manage" && all.indexOf(k) === i,
  );
  return [
    ...own,
    ...GROUP_KEYS.filter((k) => k !== "manage" && !own.includes(k)),
    "manage",
  ];
}
/** Moves a group one place up or down (never past Manage). */
export function moveGroup(
  prefs: NavPrefs,
  key: NavGroupKey,
  by: -1 | 1,
  visible = GROUP_KEYS,
): NavPrefs {
  const order: NavGroupKey[] = groupOrder(prefs).filter((k) => k !== "manage");
  const active = order.filter((item) => visible.includes(item));
  const at = order.indexOf(key);
  const to = order.indexOf(active[active.indexOf(key) + by]);
  if (at < 0 || to < 0 || to >= order.length) return prefs;
  [order[at], order[to]] = [order[to], order[at]];
  return { ...prefs, order };
}
export const pinsOf = (prefs: NavPrefs, role?: ViewerRole) =>
  prefs.pins ?? defaultsFor(role).pins;
export const hiddenOf = (prefs: NavPrefs, role?: ViewerRole) =>
  prefs.hide ?? defaultsFor(role).hide;
/** Open: the person's own choice, else the group of the page they are on; on Home's pages the role's everyday groups
 *  open too (away from Home only the current group opens, so the sidebar stays short). */
export const groupOpen = (
  prefs: NavPrefs,
  role: ViewerRole | undefined,
  key: NavGroupKey,
  active: boolean,
  onHome = true,
) =>
  prefs.open?.[key] ??
  (active || (onHome && defaultsFor(role).open.includes(key)));
const toggle = (list: readonly string[], href: string) =>
  list.includes(href) ? list.filter((h) => h !== href) : [...list, href];
export const togglePin = (
  prefs: NavPrefs,
  role: ViewerRole | undefined,
  href: string,
): NavPrefs => ({
  ...prefs,
  pins: toggle(pinsOf(prefs, role), href).slice(-12),
});
export const toggleHidden = (
  prefs: NavPrefs,
  role: ViewerRole | undefined,
  href: string,
): NavPrefs => ({ ...prefs, hide: toggle(hiddenOf(prefs, role), href) });

/** Plain-text search over the launcher's entries: a name that starts with the words wins, then a name that holds them,
 *  then one of its other words, then its short line and group. Every word typed must match somewhere. */
export type Findable = {
  label: string;
  href: string;
  group: string;
  blurb?: string;
  words?: readonly string[];
  parent?: string;
};
export const normal = (value: string) =>
  value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{M}\p{N}&+]+/gu, " ")
    .trim();
export function findApps<T extends Findable>(
  items: readonly T[],
  query: string,
): T[] {
  const q = normal(query);
  if (!q) return [...items];
  const terms = q.split(" ");
  const scored = items
    .map((item, i) => {
      const label = normal(item.label),
        words = (item.words ?? []).map(normal),
        rest = normal(`${item.blurb ?? ""} ${item.group} ${item.parent ?? ""}`);
      const all = `${label} ${words.join(" ")} ${rest}`;
      if (
        !terms.every(
          (t) => all.split(" ").some((w) => w.startsWith(t)) || all.includes(t),
        )
      )
        return null;
      // A whole name or one of its words said exactly beats a name that only starts with the letters ("pr" → PR Studio,
      // not Processes).
      const score =
        label === q
          ? 100
          : words.some((w) => w === q)
            ? 90
            : label.split(" ").includes(q)
              ? 85
              : label.startsWith(q)
                ? 80
                : label.split(" ").some((w) => w.startsWith(q))
                  ? 60
                  : words.some((w) => w.startsWith(q))
                    ? 50
                    : label.includes(q)
                      ? 40
                      : words.some((w) => w.includes(q))
                        ? 30
                        : 10;
      return { item, score: score - (item.parent ? 5 : 0) - i / 10000 };
    })
    .filter((x): x is { item: T; score: number } => x !== null);
  return scored.sort((a, b) => b.score - a.score).map((x) => x.item);
}
