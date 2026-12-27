/** What Lead sources says about each place, in a few words (lead-places.tsx). */
import { ago, type SourceView } from "../../leads/leads-client";
import type { GoogleAccount, MetaPage } from "../../leads/sources-view";
import type { Website } from "../../leads/websites/websites-client";

export type PlaceId = "facebook" | "google" | "sheet" | "app";
export type Standing = {
  /** It could not be read just now. */
  lost?: boolean;
  /** New leads come in from here now. */
  on: boolean;
  /** Its newest lead, when it says. */
  last?: string;
  said: string;
  tone?: "good" | "action" | "problem";
};

const plural = (count: number, word: string) =>
  `${count.toLocaleString("en-IN")} ${word}${count === 1 ? "" : "s"}`;
const newest = (times: (string | null | undefined)[]) =>
  times
    .filter((time): time is string => !!time)
    .sort()
    .at(-1);
const joined = (parts: (string | null | undefined | false)[]) =>
  parts.filter(Boolean).join(" · ");

const LOST: Standing = {
  on: false,
  lost: true,
  said: "Didn't load",
  tone: "action",
};
const NONE: Standing = { on: false, said: "Not connected" };

/** Pages on; one Meta refused is the first thing said. */
export function facebookStands(
  read: { configured: boolean; pages: MetaPage[] } | null,
  now: Date = new Date(),
): Standing {
  if (!read) return LOST;
  if (!read.configured) return { on: false, said: "Not available here yet" };
  const pages = read.pages.filter((page) => !page.removed);
  const on = pages.filter((page) => page.active);
  const last = newest(on.map((page) => page.lastReceivedAt));
  if (!pages.length) return NONE;
  if (!on.length)
    return { on: false, said: "Connected, no Page is on", tone: "action" };
  const stuck = on.filter((page) => page.problem);
  if (stuck.length)
    return {
      on: stuck.length < on.length,
      last,
      said:
        stuck.length === 1
          ? `${stuck[0].name} has stopped`
          : `${stuck.length} Pages have stopped`,
      tone: "problem",
    };
  return {
    on: true,
    last,
    // One Page is named inside; its row has room for one fact (360 px).
    said:
      on.length === 1
        ? last
          ? `Last lead ${ago(last, now)}`
          : "On, no lead yet"
        : joined([
            `${on.length} Pages`,
            last ? `last lead ${ago(last, now)}` : "no lead yet",
          ]),
    tone: "good",
  };
}

/** By Google's sign-in, or by the two values pasted into a lead form. */
export function googleStands(
  read: { configured: boolean; accounts: GoogleAccount[] } | null,
  byHand: SourceView[],
  now: Date = new Date(),
): Standing {
  const hand = byHand.filter((source) => source.active);
  const on = read?.accounts.filter((account) => account.active) ?? [];
  const last = newest(hand.map((source) => source.last_received_at));
  if (on.length) {
    const leads = on.reduce((sum, account) => sum + account.received, 0);
    return {
      on: true,
      last,
      said: joined([
        on.length === 1 ? on[0].name : `${on.length} accounts`,
        leads ? plural(leads, "lead") : "no lead yet",
      ]),
      tone: "good",
    };
  }
  if (hand.length)
    return {
      on: true,
      last,
      said: last ? `Last lead ${ago(last, now)}` : "Waiting for the first lead",
      tone: last ? "good" : undefined,
    };
  if (!read) return LOST;
  if (read.accounts.length || byHand.length)
    return { on: false, said: "Switched off" };
  return NONE;
}

export function sheetStands(
  read: SourceView[] | null,
  now: Date = new Date(),
): Standing {
  if (!read) return LOST;
  const on = read.filter((source) => source.active);
  if (!on.length)
    return read.length ? { on: false, said: "Switched off" } : NONE;
  const last = newest(on.map((source) => source.last_received_at));
  const stuck = on.filter((source) => source.problem);
  if (stuck.length)
    return {
      on: stuck.length < on.length,
      last,
      said:
        on.length === 1
          ? "This sheet can't be read"
          : `${plural(stuck.length, "sheet")} can't be read`,
      tone: "problem",
    };
  return {
    on: true,
    last,
    said: joined([
      on.length > 1 && `${on.length} sheets`,
      last ? `last lead ${ago(last, now)}` : "no new row yet",
    ]).replace(/^./, (letter) => letter.toUpperCase()),
    tone: "good",
  };
}

export function appStands(
  read: SourceView[] | null,
  now: Date = new Date(),
): Standing {
  if (!read) return LOST;
  const on = read.filter((source) => source.active);
  if (!on.length)
    return read.length ? { on: false, said: "Switched off" } : NONE;
  const last = newest(on.map((source) => source.last_received_at));
  return {
    on: true,
    last,
    said: last ? `Last lead ${ago(last, now)}` : "Waiting for the first lead",
    tone: last ? "good" : undefined,
  };
}

/** The sites seen with our line on them, as one place. */
export function sitesStand(sites: Website[]): Pick<Standing, "on" | "last"> {
  const live = sites.filter(
    (site) => site.status === "active" && site.last_seen_at && !site.test,
  );
  return {
    on: live.length > 0,
    last: newest(live.map((site) => site.last_lead_at)),
  };
}

/** The page in one breath: how many places, and where the last lead came from. */
export function headline(
  places: { name: string; on: boolean; last?: string }[],
  now: Date = new Date(),
): { said: string; sub: string } {
  const on = places.filter((place) => place.on);
  if (!on.length)
    return {
      said: "Where do your leads come from?",
      sub: "Connect one place and its new leads come in by themselves",
    };
  const newestOne = on
    .filter((place) => place.last)
    .sort((a, b) => (a.last! < b.last! ? 1 : -1))[0];
  return {
    said:
      on.length === 1
        ? `Leads come in from ${on[0].name}`
        : `Leads come in from ${on.length} places`,
    sub: newestOne
      ? on.length === 1
        ? `The last one ${ago(newestOne.last!, now)}`
        : `The last one ${ago(newestOne.last!, now)}, from ${newestOne.name}`
      : "Nobody has written in yet",
  };
}
