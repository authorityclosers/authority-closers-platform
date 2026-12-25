/** Every Team screen has an address, so Back, a refresh and a sent link open
 *  the same one. Old addresses (/settings/team, /organisation/people/…) stay. */
export const TEAM_PATH = "/organisation/team";

export const TABS = ["today", "people", "month"] as const;
export type Tab = (typeof TABS)[number];

export const SCREENS = [
  "person",
  "may",
  "leads",
  "target",
  "away",
  "handover",
  "leave",
  "left",
  "gone",
  "owners",
  "owner-who",
  "owner",
  "owner-done",
  "down",
  "new",
  "invited",
  "company",
  "details",
  "hours",
  "holidays",
  "share",
] as const;
export type ScreenName = (typeof SCREENS)[number];

export const teamHref = (tab: Tab = "today") =>
  tab === "today" ? TEAM_PATH : `${TEAM_PATH}?tab=${tab}`;

export const screenHref = (name: ScreenName, who?: string | null) =>
  `${TEAM_PATH}?do=${name}${who ? `&who=${encodeURIComponent(who)}` : ""}`;

export type Place = { tab: Tab; screen: ScreenName | null; who: string | null };

export function placeOf(query: URLSearchParams | null): Place {
  const tab = query?.get("tab");
  const name = query?.get("do");
  return {
    tab: TABS.find((item) => item === tab) ?? "today",
    screen: SCREENS.find((item) => item === name) ?? null,
    who: query?.get("who") ?? null,
  };
}

/** One step up, for a screen opened from outside. */
export function upOf({ screen, who }: Place): string {
  switch (screen) {
    case null:
      return "/dashboard";
    case "may":
    case "leads":
    case "away":
    case "handover":
    case "leave":
      return who ? screenHref("person", who) : teamHref("people");
    case "target":
      return who ? screenHref("person", who) : teamHref("month");
    case "gone":
    case "left":
    case "invited":
    case "person":
      return teamHref("people");
    case "owner":
      return screenHref("owner-who");
    case "owner-who":
    case "down":
    case "owner-done":
      return screenHref("owners");
    case "details":
    case "hours":
    case "holidays":
    case "share":
      return screenHref("company");
    default:
      return teamHref();
  }
}
