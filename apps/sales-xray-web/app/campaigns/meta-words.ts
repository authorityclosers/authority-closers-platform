/** What became of an event sent to Meta, in words a shopkeeper knows. */

import type { AdEvent, MatchView } from "../leads/journey/journey-client";

/** What Meta hears for a stage; null: nothing. */
export const heard = (item: MatchView): string | null =>
  item.state === "new" ? item.suggested : item.saved;

export type Fate = {
  tone: "good" | "wait" | "bad";
  title: string;
  why?: string;
};

/** Meta's and the line's own codes (connectors/meta_capi.py). */
function why(error: string | null): string {
  if (!error) return "Meta didn’t say why.";
  if (
    ["not_connected", "not_configured", "meta_190", "meta_102"].includes(error)
  )
    return "Meta is signed out. Continue with Meta again.";
  if (/^meta_(3|10|2\d\d)$/.test(error))
    return "Meta doesn’t let us send to this Pixel. Continue with Meta and allow it.";
  if (["timeout", "connect_error"].includes(error) || /^http_5/.test(error))
    return "Meta didn’t answer.";
  if (["meta_4", "meta_17", "meta_80004", "http_429"].includes(error))
    return "Meta was busy.";
  if (error === "moved") return "The lead had moved on by then.";
  if (error === "lead_gone") return "The lead is no longer here.";
  if (error === "not_received") return "Meta answered, but didn’t count it.";
  return "Meta couldn’t use what was sent.";
}

export function fateOf(event: AdEvent): Fate {
  switch (event.status) {
    case "delivered":
      return { tone: "good", title: "Meta got it" };
    case "pending":
      return event.error
        ? { tone: "wait", title: "Trying again", why: why(event.error) }
        : { tone: "wait", title: "On its way" };
    case "dropped":
      return { tone: "wait", title: "Not sent", why: why(event.error) };
    default:
      return { tone: "bad", title: "Didn’t arrive", why: why(event.error) };
  }
}

/** Sent again by hand only when it is over and it was no choice of ours. */
export const canRetry = (event: AdEvent) =>
  event.status === "rejected" || event.status === "dead_letter";

/** A name Meta takes: letters, digits, spaces, dots and dashes. */
export function eventName(typed: string): string | null {
  const name = typed.replace(/\s+/g, " ").trim();
  return /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,49}$/.test(name) ? name : null;
}
