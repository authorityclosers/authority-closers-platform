/**
 * "Where your stages go", apart from its screen: how an ad platform stands, in
 * one word, and what went to it last, in one line.
 */
import { GOOGLE_SETUP_HREF } from "../../campaigns/campaigns-href";
import {
  type AdEvent,
  type AdsView,
  type MatchView,
  type ProviderView,
} from "../../leads/journey/journey-client";
import { ago } from "../../leads/leads-client";

export type PlaceState =
  | "connect"
  | "choose"
  | "fault"
  | "off"
  | "check"
  | "on";

export function placeState(provider: ProviderView): PlaceState {
  if (!provider.connected) return "connect";
  if (!provider.destination) return "choose";
  if (provider.waitingOn) return "fault";
  if (!provider.on) return "off";
  return provider.needsCheck ? "check" : "on";
}

/** Stages go there now, or would if nothing were in the way. */
export const isSending = (state: PlaceState) =>
  state === "on" || state === "check" || state === "fault";

/** Something really goes there: it is on, and at least one name is agreed. */
export const isLearning = (provider: ProviderView) =>
  isSending(placeState(provider)) &&
  provider.matches.some((match) => match.state !== "new" && match.saved);

/** The newest stage that went was not taken. */
export const lastRefused = (ads: AdsView, provider: ProviderView) => {
  const last = sentTo(ads, provider.id)[0];
  return !!last && eventTone(last) === "problem";
};

/** A platform whose set-up is asked on another page: its id and the address. Google's
 *  account and the word that people were told are asked together, on Campaigns. */
export const SETUP_ELSEWHERE: Readonly<Record<string, string>> = {
  google_ads: GOOGLE_SETUP_HREF,
};

/** The button that puts a fault right here (the server's words: waiting_words in
 *  journey/http.py): connect it again, set it up again, or none of ours. */
export function repairWords(provider: ProviderView): string | null {
  const words = provider.waitingOn ?? "";
  if (/\b(connect it|continue with \w+) again\b/i.test(words))
    return `Connect ${provider.name} again`;
  return SETUP_ELSEWHERE[provider.id] &&
    /\b(are told|off and on again)\b/.test(words)
    ? `Set up ${provider.name} again`
    : null;
}

export const nameList = (names: string[]) =>
  names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** What went to it, newest first. */
export const sentTo = (ads: AdsView, provider: string): AdEvent[] =>
  ads.recent
    .filter((item) => item.provider === provider)
    .sort((a, b) => b.eventTime.localeCompare(a.eventTime));

export function eventWords(event: AdEvent, name: string): string {
  switch (event.status) {
    case "delivered":
      return `${name} took it`;
    case "rejected":
      return `${name} refused it`;
    case "dead_letter":
      return "It never got through";
    case "dropped":
      return "Not sent";
    default:
      return "On its way";
  }
}

export const eventTone = (event: AdEvent) =>
  event.status === "delivered"
    ? ("good" as const)
    : event.status === "rejected" || event.status === "dead_letter"
      ? ("problem" as const)
      : undefined;

/** How a platform stands, under its name in the list. */
export function placeLine(provider: ProviderView, ads: AdsView): string {
  switch (placeState(provider)) {
    case "connect":
      return "Not connected";
    case "choose":
      return `Pick the ${provider.destinationWords}`;
    case "fault":
      return "Needs you";
    case "off":
      return "Switched off";
    case "check":
      return provider.needsCheck === 1
        ? "1 stage to check"
        : `${provider.needsCheck} stages to check`;
    default: {
      const last = sentTo(ads, provider.id)[0];
      if (last)
        return `${last.stageLabel}, ${ago(last.eventTime)}: ${eventWords(last, provider.name)}`;
      return provider.lastDeliveredAt
        ? `Took the last one ${ago(provider.lastDeliveredAt)}`
        : "On, nothing went yet";
    }
  }
}

/** What a platform hears for a stage, or null. */
export const heard = (match: MatchView): string | null =>
  match.state === "new" ? match.suggested : match.saved;

/** How many went this week, are waiting, and leave in the next minutes. */
export function weekLine(provider: ProviderView, ads: AdsView): string {
  const parts = [`${provider.counts.delivered ?? 0} this week`];
  const waiting = provider.counts.pending ?? 0;
  if (waiting) parts.push(`${waiting} waiting`);
  if (ads.settling) {
    const minutes = ads.sendsAt
      ? Math.ceil((Date.parse(ads.sendsAt) - Date.now()) / 60_000)
      : 0;
    parts.push(
      `${ads.settling} going ${minutes > 1 ? `in about ${minutes} min` : "within a minute"}`,
    );
  }
  return parts.join(", ");
}

/** What leaves Sales XRay for each platform (providers/*.py). */
export const RECEIVES: Readonly<Record<string, string>> = {
  meta: "Meta's own lead id, and the email, phone, country and our lead id, scrambled.",
  google_ads:
    "Google's click id from your form, or the email and phone, scrambled.",
  linkedin: "LinkedIn's click id from your website, or the email, scrambled.",
  tiktok: "TikTok's lead or click id, or the email and phone, scrambled.",
  microsoft_ads:
    "Microsoft's click id from your website, or the email and phone, scrambled.",
};
