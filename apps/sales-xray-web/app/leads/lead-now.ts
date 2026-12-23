/**
 * What the top of a lead's page says before a call (23 Dec 2026): what they
 * asked for, and how the last call went, each in a few plain words. Only what
 * the lead, its form and its own history say; nothing is guessed.
 */

import type { LeadEvent } from "./leads-client";

type Answer = { label: string; value: string };

/** An answer that says nothing without its question. */
const BARE = /^(yes|no|y|n|ok|na|n\/a|none|haan?|nahi|हो|हाँ|नाही|नहीं)\.?$/i;
/** The longest answer that still reads at a glance. */
const SHORT = 40;

/**
 * What they want, in one line and a quieter second one: the interest on the
 * lead, then the form's answers that stand on their own ("50 to 60 lakh",
 * "This weekend"). A number keeps its question; yes and no stay among the
 * form's answers.
 */
export function wantsOf(
  interest: string | null | undefined,
  answers: readonly Answer[],
): { main: string; more: string | null } | null {
  const said = answers
    .map(({ label, value }) => ({
      label: label.trim().replace(/[:?\s]+$/, ""),
      value: value.replace(/\s+/g, " ").trim(),
    }))
    .filter(
      ({ value }) =>
        value &&
        value.length <= SHORT &&
        !BARE.test(value) &&
        !/:\/\//.test(value),
    )
    .map(({ label, value }) =>
      /\p{L}{2}/u.test(value)
        ? value
        : label.length <= 24
          ? `${label}: ${value}`
          : null,
    )
    .filter((value): value is string => !!value);
  const main = interest?.replace(/\s+/g, " ").trim() || said.shift();
  if (!main) return null;
  return { main, more: said.slice(0, 3).join(" · ") || null };
}

/** Whether the phone, a recording or the seller says they talked. */
const talked = (event: LeadEvent) =>
  event.connected === true ||
  !!event.submission_id ||
  (!!event.via && (event.duration_seconds ?? 0) > 0);

/** The talk's length, only where the phone or the recording measured it. */
function length(event: LeadEvent): string | null {
  const seconds = event.duration_seconds ?? 0;
  const measured = !!(event.seconds_from || event.via || event.submission_id);
  if (!measured || event.estimated || seconds <= 0) return null;
  return seconds < 60 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}

const DAY = 86_400_000;

/**
 * How the last call went: "Talked 4 min", with what the seller wrote of it; "No answer"; "They called, nobody answered". Null while nobody has
 * called, and for a call whose end nobody knows (its day is told beside it).
 */
export function lastCallOf(
  events: readonly LeadEvent[],
): { title: string; said: string | null; reached: boolean } | null {
  const told = events.filter(
    (event) =>
      !event.private &&
      ((event.kind === "call" && !event.mistake) ||
        (event.kind === "result" && !event.answer_undone)),
  );
  const first = told[0];
  if (!first) return null;
  // Newest first: an answer is about the call just before it, that day.
  const answer = first.kind === "result" ? first : null;
  const before = answer ? told[1] : first;
  const call =
    before?.kind === "call" &&
    (!answer || Date.parse(answer.at) - Date.parse(before.at) < DAY)
      ? before
      : null;
  const said =
    (answer?.note ?? call?.note)?.replace(/\s+/g, " ").trim() || null;
  if (!answer && call && ["missed", "rejected"].includes(call.direction ?? ""))
    return { title: "They called, nobody answered", said, reached: false };
  // The seller's own answer goes first; without one, what the phone saw.
  const reached = answer ? answer.connected : call && talked(call);
  if (reached) {
    const long = call ? length(call) : null;
    return { title: long ? `Talked ${long}` : "Talked", said, reached: true };
  }
  if (answer?.connected === false)
    return { title: answer.reason_label ?? "No answer", said, reached: false };
  if (call?.connected === false && call.direction !== "incoming")
    return { title: "No answer", said, reached: false };
  return null;
}
