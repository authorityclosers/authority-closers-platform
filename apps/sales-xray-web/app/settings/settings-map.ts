/**
 * The one map of Settings: which settings stand together, in which order, with
 * which picture and colour. The list on a phone, the page and the side list on
 * a computer all draw it, so a setting has one name and one place everywhere.
 *
 * The order is what loses sales first: who gets a new lead and whether the
 * apps that bring leads are connected; whether calls are recorded; then the
 * people, the company and the plan. Your own settings and your phone's come
 * after the company's, and what is set once and forgotten is last. A seller
 * gets recording and alerts first. Pure.
 */
import { Handshake, Mail, UserRoundPlus, type LucideIcon } from "lucide-react";

import { sectionById, type SettingsSectionId } from "./settings-sections";

/** The icon's colour says what a setting is about: green brings and answers
 *  leads, blue is calls, violet is the company, grey is you and your phone. */
export type SettingTone = "leads" | "calls" | "company" | "me";

/** A switch the list holds itself, with no page of its own. */
export type MapSwitch = "look" | "day-summary";
/** A row of the map: a setting, or a switch of the list's own. */
export type MapRow = SettingsSectionId | MapSwitch;

export const isSwitch = (id: MapRow): id is MapSwitch =>
  id === "look" || id === "day-summary";

export type MapCard = {
  /** Said only where who it is for changes. */
  label?: string;
  ids: readonly MapRow[];
};

/** A phone: owners, admins and managers. */
export const MAP_OWNER: readonly MapCard[] = [
  { ids: ["lead-rules", "apps", "sources", "stages", "duplicates"] },
  { ids: ["phones", "call-ai", "analysis-time"] },
  { ids: ["team", "day-summary", "organisation", "plan", "tests"] },
  { ids: ["ai-replies", "email"] },
  {
    label: "Just me",
    ids: ["profile", "selling", "sounds", "security", "ai-apps"],
  },
  {
    label: "This phone",
    ids: ["notifications", "call-uploads", "devices", "app-updates", "look"],
  },
  {
    label: "Set once",
    ids: ["team-sounds", "developers", "pulse", "privacy", "help", "delete"],
  },
];

/** A phone: sellers, and anyone in a personal workspace. */
export const MAP_PERSONAL: readonly MapCard[] = [
  { ids: ["notifications", "call-uploads", "selling", "sounds"] },
  { ids: ["profile", "email", "security", "ai-apps"] },
  { label: "This phone", ids: ["devices", "app-updates", "look"] },
  { ids: ["team", "organisation", "plan", "analysis-time"] },
  { ids: ["privacy", "help", "delete"] },
];

const LEADS: MapCard = {
  label: "Leads",
  ids: [
    "lead-rules",
    "apps",
    "sources",
    "stages",
    "duplicates",
    "ai-replies",
    "email",
  ],
};
const CALLS: MapCard = {
  label: "Calls",
  ids: ["phones", "call-ai", "analysis-time"],
};
const COMPANY: MapCard = {
  label: "Company",
  ids: ["team", "organisation", "plan", "tests"],
};
const ME: MapCard = {
  label: "Just me",
  ids: ["profile", "selling", "sounds", "security", "ai-apps", "look"],
};
const PHONE: MapCard = {
  label: "Your phone",
  ids: ["notifications", "call-uploads", "devices", "app-updates"],
};
const ONCE: MapCard = {
  label: "Set once",
  ids: ["team-sounds", "developers", "pulse", "privacy", "help", "delete"],
};

/**
 * The same on a computer, side by side: the company's leads and calls on the
 * left, the company and you on the right, each card named.
 */
export const MAP_DESK: readonly (readonly MapCard[])[] = [
  [LEADS, CALLS, ONCE],
  [
    {
      ...COMPANY,
      ids: ["team", "day-summary", "organisation", "plan", "tests"],
    },
    ME,
    PHONE,
  ],
];

const MY_PHONE: MapCard = { ...PHONE };
const MINE: MapCard = {
  label: "Just me",
  ids: ["profile", "selling", "email", "sounds", "security", "ai-apps", "look"],
};
const OURS: MapCard = {
  label: "Company",
  ids: ["team", "phones", "organisation", "plan", "analysis-time"],
};
const REST: MapCard = { label: "Set once", ids: ["privacy", "help", "delete"] };

/** A seller's computer: your own on the left, your phone and the company right. */
export const MAP_DESK_PERSONAL: readonly (readonly MapCard[])[] = [
  [MINE],
  [MY_PHONE, OURS, REST],
];

/** The side list beside a setting on a computer: the same cards, one column. */
export const MAP_SIDE: readonly MapCard[] = [
  LEADS,
  CALLS,
  COMPANY,
  ME,
  PHONE,
  ONCE,
];
export const MAP_SIDE_PERSONAL: readonly MapCard[] = [
  MINE,
  MY_PHONE,
  OURS,
  REST,
];

const TONE: Partial<Record<SettingsSectionId, SettingTone>> = {
  "lead-rules": "leads",
  apps: "leads",
  sources: "leads",
  stages: "leads",
  duplicates: "leads",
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
  tests: "company",
};

/** A sharper picture than the section's own, where that one is taken or vague. */
const ICON: Partial<Record<SettingsSectionId, LucideIcon>> = {
  "lead-rules": UserRoundPlus,
  email: Mail,
  selling: Handshake,
};

export const settingTone = (id: SettingsSectionId): SettingTone =>
  TONE[id] ?? "me";

export const settingIcon = (id: SettingsSectionId): LucideIcon =>
  ICON[id] ?? sectionById(id).icon;

/** A card's name; the company's few in a personal workspace are only its plan. */
export function cardName(card: MapCard): string {
  const first = card.ids[0];
  if (card.label === "Company" && !card.ids.includes("organisation"))
    return "Plan";
  return card.label ?? (isSwitch(first) ? "Look" : sectionById(first).group);
}

/** The cards with only the settings this person may open. */
export const cardsFor = (
  cards: readonly MapCard[],
  may: (id: MapRow) => boolean,
): MapCard[] =>
  cards
    .map((card) => ({
      ...card,
      ids: card.ids.filter((id) => id === "look" || may(id)),
    }))
    .filter((card) => card.ids.length > 0);
