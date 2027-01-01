/**
 * The words on these screens that are worked out: days, times, and which of the
 * three answers somebody said aloud. No AI: the phone turns speech into text,
 * and here it is only compared with the words on the cards.
 */
import type { Choice, TestQuestion } from "./client";

const DAY = 86_400_000;
/** A date of the server ("2026-12-28") as a day of the calendar, in any zone. */
const dayOf = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`);
const weekday = (iso: string) =>
  dayOf(iso).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
const IST = 5.5 * 3_600_000;
/** Today in India, as the server counts days. */
export const today = (now = Date.now()) =>
  new Date(now + IST).toISOString().slice(0, 10);

/** "28 Dec". */
export const dateWords = (iso: string) =>
  `${dayOf(iso).getUTCDate()} ${dayOf(iso).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" })}`;

/** "today", "tomorrow", "Mon 28 Dec". */
export function dayWords(iso: string, now = Date.now()): string {
  const away = Math.round(
    (dayOf(iso).getTime() - dayOf(today(now)).getTime()) / DAY,
  );
  if (away === 0) return "today";
  if (away === 1) return "tomorrow";
  if (away === -1) return "yesterday";
  return `${weekday(iso)} ${dateWords(iso)}`;
}

/** A moment of the server's clock as a day in India: "today", "Mon 28 Dec". */
export const dayOfTime = (at: string, now = Date.now()) =>
  dayWords(today(Date.parse(at)), now);

/** The next days a lesson can be given for; nobody learns on a Sunday. */
export function daysToGive(count: number, now = Date.now()): string[] {
  const out: string[] = [];
  for (let away = 1; out.length < count; away += 1) {
    const day = new Date(dayOf(today(now)).getTime() + away * DAY);
    if (day.getUTCDay() !== 0) out.push(day.toISOString().slice(0, 10));
  }
  return out;
}
/** A day to pick; the first one of another month says which month. */
export const dayTile = (iso: string, before?: string) => ({
  name: weekday(iso),
  number:
    before && before.slice(0, 7) !== iso.slice(0, 7)
      ? dateWords(iso)
      : `${dayOf(iso).getUTCDate()}`,
});

/** 221000 → "3:41". */
export function clock(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

export const firstName = (name: string | null) =>
  name?.trim().split(/\s+/)[0] || "Your teammate";

export const times = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

const PLACES: readonly (readonly string[])[] = [
  [
    "1",
    "one",
    "first",
    "a",
    "पहला",
    "पहले",
    "पहली",
    "पहिला",
    "पहिले",
    "एक",
    "pehla",
    "pahila",
  ],
  [
    "2",
    "two",
    "second",
    "b",
    "दूसरा",
    "दूसरे",
    "दूसरी",
    "दुसरा",
    "दुसरे",
    "दो",
    "दोन",
    "dusra",
    "doosra",
  ],
  [
    "3",
    "three",
    "third",
    "c",
    "तीसरा",
    "तीसरे",
    "तीसरी",
    "तिसरा",
    "तिसरे",
    "तीन",
    "teesra",
    "tisra",
  ],
];
const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

/**
 * The card somebody meant: "second", "दूसरा", or enough of its own words. Null
 * when it could be more than one. It is only shown to them; the tap answers.
 */
export function saidAnswer(
  said: string,
  question: Pick<TestQuestion, "answers">,
): Choice | null {
  const words = wordsOf(said);
  if (!words.length) return null;
  if (words.length <= 4) {
    const named = PLACES.map((place) =>
      words.some((word) => place.includes(word)),
    );
    if (named.filter(Boolean).length === 1)
      return question.answers[named.indexOf(true)]?.id ?? null;
  }
  const cards = question.answers.map((answer) => new Set(wordsOf(answer.text)));
  // A word on every card says nothing about which one.
  const telling = [...new Set(words)].filter(
    (word) => word.length > 1 && cards.some((card) => !card.has(word)),
  );
  const hits = cards.map(
    (card) => telling.filter((word) => card.has(word)).length,
  );
  const best = Math.max(...hits);
  const rest = [...hits].sort((one, two) => two - one)[1] ?? 0;
  return best >= 3 && best - rest >= 2
    ? (question.answers[hits.indexOf(best)]?.id ?? null)
    : null;
}
