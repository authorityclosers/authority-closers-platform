/** The words of "What the AI knows": where a line comes from, and what the
 *  closed row says. */
import type { KnownFact, LeadMemory } from "./client";

const CHANNELS = {
  whatsapp: "WhatsApp",
  messenger: "Messenger",
  instagram: "Instagram",
} as const;

const dayOf = (at: Date) =>
  at.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

/** "today", "yesterday", "21 Dec", "21 Dec 2025" for another year. */
export function dayWords(at: string, now = new Date()): string {
  const then = new Date(at);
  if (Number.isNaN(then.getTime())) return "";
  if (dayOf(then) === dayOf(now)) return "today";
  if (dayOf(then) === dayOf(new Date(now.getTime() - 86_400_000)))
    return "yesterday";
  return then.toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    ...(dayOf(then).slice(0, 4) === dayOf(now).slice(0, 4)
      ? {}
      : { year: "numeric" }),
  });
}

/** Where it comes from and when: "WhatsApp, today", "Priya, 21 Dec". */
export const fromWords = (fact: KnownFact, now = new Date()) =>
  [fact.by ?? CHANNELS[fact.channel] ?? "Chat", dayWords(fact.at, now)]
    .filter(Boolean)
    .join(", ");

/** What stood here before and nobody cleared up. */
export const wasWords = (fact: KnownFact) => `Or ${fact.before}?`;

/** The closed row: what needs a look first, else the two facts that say most. */
export function hintOf(memory: LeadMemory): string {
  if (!memory.on) return "Switched off";
  const open = memory.facts.find((fact) => fact.before);
  if (open) return `${open.label}: ${open.before} or ${open.value}?`;
  const said = memory.facts.slice(0, 2).map((fact) => fact.value);
  if (said.length) return said.join(" · ");
  return memory.writes ?? memory.sent.map((thing) => thing.name).join(" · ");
}

/** Nothing known is nothing shown. */
export const isEmpty = (memory: LeadMemory) =>
  !memory.facts.length && !memory.sent.length && !memory.calls.length;

/** "Meera" for "Meera Example"; a number for a name is nobody's first name. */
export function shortName(name: string): string {
  const first = name.trim().split(/\s+/)[0] ?? "";
  return /^\p{L}/u.test(first) ? first : "this lead";
}
