/** The sums and the words of the training: no screen here. */
import type { Count } from "../welcome/company/company-client";
import { boardWords, priceOf } from "../welcome/company/price";
import {
  cardOf,
  FACTS_ASKED,
  FACTS_NEEDED,
  NEEDED,
  type CardId,
  type Fact,
  type Hours,
  type PlaceId,
  type PriceLine,
  type TrainingCard,
  type TrainingView,
} from "./client";

/** The screens of the flow, in their order. */
export type Step = "new" | "trade" | "closest" | "knows" | PlaceId | "ready";

const FOUND_CARDS: readonly CardId[] = ["sells", "hours", "place", "next"];

/** What it found by itself and nobody has said yes to yet: in full words. */
export const foundCards = (view: TrainingView): TrainingCard[] =>
  FOUND_CARDS.flatMap((id) => {
    const card = cardOf(view, id);
    return card?.state === "found" && card.found ? [card] : [];
  });

/** Where the flow begins for this company now. */
export function firstStep(view: TrainingView): Step {
  const found = foundCards(view);
  const nothing = !NEEDED.some((id) => view.places[id]);
  if (nothing && !view.website.host) return "new";
  if (!view.trade) return "trade";
  if (found.length + (view.website.host ? 1 : 0) >= 2 && found.length)
    return "knows";
  return missingAfter(view, null);
}

/** The next question that has no answer yet, after `step`; what was passed
 *  over is not asked twice in one visit. */
export function missingAfter(view: TrainingView, step: PlaceId | null): Step {
  const order: readonly PlaceId[] = [...NEEDED, "things", "trial"];
  const from = step ? order.indexOf(step) + 1 : 0;
  return order.slice(from).find((id) => !view.places[id]) ?? "ready";
}

/** The question that is asked now, of the three that are needed; `passed` were
 *  left out on this visit. */
export function nextFact(
  view: TrainingView,
  passed: readonly string[] = [],
): Fact | null {
  const own = view.facts.slice(0, FACTS_ASKED);
  if (own.filter((fact) => fact.state === "done").length >= FACTS_NEEDED)
    return null;
  return (
    own.find(
      (fact) => fact.state !== "done" && !passed.includes(fact.question),
    ) ?? null
  );
}

/* ---------- Hours ---------- */
export const FIRST_MINUTE = 6 * 60;
export const LAST_MINUTE = 23 * 60;
export const HALF_HOUR = 30;

export const minutesOf = (time: string): number => {
  const [hour, minute] = time.split(":").map(Number);
  return (hour || 0) * 60 + (minute || 0);
};
export const timeOf = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
/** "10:30" and "am". */
export function clockWords(minutes: number): [time: string, half: string] {
  const hour = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [
    `${((hour + 11) % 12) + 1}${rest ? `:${String(rest).padStart(2, "0")}` : ""}`,
    hour < 12 ? "am" : "pm",
  ];
}
const inDay = (minutes: number) =>
  Math.min(LAST_MINUTE, Math.max(FIRST_MINUTE, minutes));
const onHalf = (minutes: number) => Math.round(minutes / HALF_HOUR) * HALF_HOUR;

/** Moves one end; the other gives way, so it closes half an hour after it
 *  opens at the earliest. */
export function moveHours(
  { start, end }: Pick<Hours, "start" | "end">,
  which: "start" | "end",
  to: number,
): { start: string; end: string } {
  let from = minutesOf(start);
  let until = minutesOf(end);
  if (which === "start") {
    from = Math.min(onHalf(inDay(to)), LAST_MINUTE - HALF_HOUR);
    until = Math.max(until, from + HALF_HOUR);
  } else {
    until = Math.max(onHalf(inDay(to)), FIRST_MINUTE + HALF_HOUR);
    from = Math.min(from, until - HALF_HOUR);
  }
  return { start: timeOf(from), end: timeOf(until) };
}

export const DAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

/** "Monday to Saturday", "Monday, Wednesday and Friday". */
export function dayWords(days: readonly number[]): string {
  const all = [...new Set(days)].sort((a, b) => a - b);
  if (all.length === 7) return "Every day";
  const names = all.map((day) => DAYS[day]);
  const run = all.every((day, i) => i === 0 || day === all[i - 1] + 1);
  if (run && all.length > 2) return `${names[0]} to ${names[names.length - 1]}`;
  return names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export const hourWords = (hours: Hours): string =>
  `${dayWords(hours.days)}, ${clockWords(minutesOf(hours.start)).join(" ")} to ${clockWords(minutesOf(hours.end)).join(" ")}`;

/* ---------- Price ---------- */
export const sumWords = (
  low: number,
  high: number | null,
  count: Count = "once",
) => boardWords(priceOf(low, high), count);

export const lineWords = (line: PriceLine): string =>
  sumWords(line.low, line.high, line.count);

/** The lowest price of all lines: what "from" is said with. */
export const lowestLine = (lines: readonly PriceLine[]): PriceLine | null =>
  lines.reduce<PriceLine | null>(
    (least, line) => (!least || line.low < least.low ? line : least),
    null,
  );

/** Everything from the lowest to the highest, when they are counted alike. */
export function spanWords(lines: readonly PriceLine[]): string {
  const least = lowestLine(lines);
  if (!least) return "";
  if (lines.some((line) => line.count !== least.count))
    return lines.map(lineWords).join(", ");
  const most = Math.max(...lines.map((line) => line.high ?? line.low));
  return sumWords(least.low, most > least.low ? most : null, least.count);
}

/* ---------- The trial ---------- */
/** The words that say which answer a question is about. */
const ABOUT: readonly (readonly [PlaceId, RegExp])[] = [
  ["price", /price|cost|rate|fee|charge|how much|kitna|kitne|paisa|₹|rs\b/i],
  ["hours", /open|close|timing|sunday|saturday|holiday|what time|kab tak/i],
  ["place", /where|address|location|office|reach|map|kahan|kaha\b/i],
];

/** The card that holds the answer to what was asked: one of the trade's own
 *  questions, one of the cards, or this question itself. */
export function cardFor(
  asked: string,
  view: TrainingView,
): { place: PlaceId; question?: string } {
  const plain = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N} ]/gu, "")
      .trim();
  const known = view.facts.find(
    (fact) => plain(fact.question) === plain(asked),
  );
  if (known) return { place: "facts", question: known.question };
  const card = ABOUT.find(([, words]) => words.test(asked));
  return card ? { place: card[0] } : { place: "facts", question: asked };
}

/** Why the AI leaves a message to a person. */
export const WHY: Readonly<Record<string, string>> = {
  human: "They want a person",
  complaint: "It sounds like a complaint",
  payment: "It is about a payment",
  price: "A person tells the price",
  discount: "They want a better price",
  unsure: "It does not know this yet",
  blocked_reply: "It does not know this yet",
  off_topic: "It is not about your business",
  time: "They want to fix a time",
  close: "They are ready to buy",
  contract: "It is about an agreement",
  guarantee: "Only you can give a promise",
  opt_out: "They want no more messages",
  may_stop: "They may want no more messages",
  call_only: "They want a call, not messages",
  not_interested: "They said no",
  thanks: "No reply needed",
};
