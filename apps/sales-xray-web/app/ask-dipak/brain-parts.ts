/**
 * What the Founders Brain's screens work out from one read: its seven parts
 * with short names, how far today has come, the lines a founder's own answer
 * is shown back in, and which question a free thought belongs to. Pure words
 * and counts, no reads.
 */
import {
  CalendarClock,
  HeartHandshake,
  IndianRupee,
  Package,
  PhoneCall,
  Sprout,
  Target,
  type LucideIcon,
} from "lucide-react";

import type { Brain, BrainQuestion } from "./founders-brain-client";

export type OpenBrain = Extract<Brain, { enabled: true }>;

/** The guide's seven parts in a word or two, each with its own sign. */
const NAMES: readonly (readonly [string, LucideIcon])[] = [
  ["Story", Sprout],
  ["Customer", HeartHandshake],
  ["Product", Package],
  ["First call", PhoneCall],
  ["Price", IndianRupee],
  ["Follow-up", CalendarClock],
  ["Practice", Target],
];

export type BrainPart = Readonly<{
  day: number;
  /** 0 to 6: its place in the drawing. */
  at: number;
  name: string;
  theme: string;
  Icon: LucideIcon;
  questions: readonly BrainQuestion[];
  answered: number;
}>;

export function partsOf(brain: OpenBrain): BrainPart[] {
  return brain.days.map(({ day, theme }, at) => {
    const questions = brain.questions.filter((item) => item.day === day);
    const [name, Icon] = NAMES[at] ?? [theme, Target];
    return {
      day,
      at,
      name,
      theme,
      Icon,
      questions,
      answered: questions.filter((item) => item.answer).length,
    };
  });
}

/** How full each part of the drawing is, 0 to 1. */
export const litOf = (parts: readonly BrainPart[]) =>
  parts.map(({ answered, questions }) =>
    questions.length ? answered / questions.length : 0,
  );

const sameDay = (one: Date, other: Date) =>
  one.toDateString() === other.toDateString();

/** New answers given today, on any device; a changed one is no new answer. */
export const answeredToday = (brain: OpenBrain, now = new Date()) =>
  brain.questions.filter(
    (item) =>
      item.answer &&
      item.answered_at &&
      !item.edited &&
      sameDay(new Date(item.answered_at), now),
  ).length;

/** The latest answers first, given or changed after `since`. */
export const newAnswers = (brain: OpenBrain, since: number) =>
  brain.questions
    .filter(
      (item) =>
        item.answer && item.answered_at && Date.parse(item.answered_at) > since,
    )
    .sort((a, b) => Date.parse(b.answered_at!) - Date.parse(a.answered_at!));

const MAX_LINES = 4;
const LONG_LINE = 150;

/**
 * A founder's answer shown back in a few lines: his own sentences, cut only
 * where he ended them (. ? ! । or a new line), never reworded. One long run
 * without a stop is shown from its beginning.
 */
export function linesOf(answer: string): string[] {
  const lines = (answer.match(/[^.?!।\n]+(?:[.?!।]+["'”’)]*|(?=\n)|$)/g) ?? [])
    .map((line) => line.trim())
    .filter((line) => /[\p{L}\p{N}]/u.test(line))
    .slice(0, MAX_LINES);
  return lines.map((line) => {
    if (line.length <= LONG_LINE) return line;
    const cut = line.slice(0, LONG_LINE);
    return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : LONG_LINE)} …`;
  });
}

/** Words that say nothing about the subject (the chat's lookup drops them too). */
const PLAIN = new Set(
  "a an and are as at be but by can do does for from has have how i if in is it its me my no not of on or our so than that the their them then there they this to too us was we what when where which who why will with would you your yours ki ka ke ko hai he hain kya se main mai aur ya bhi nahi na ho kar karu kaise kyu kyun ye yeh wo woh tell should make give".split(
    " ",
  ),
);

/** The same thing said in Hindi, Marathi or the shop floor's English. */
const SAME: readonly (readonly [RegExp, string])[] = [
  [
    /^(rate|cost|daam|kimat|keemat|दाम|कीमत|किंमत|प्राइस|रेट|भाव|expensive|mehnga|महंगा|महाग)/u,
    "price",
  ],
  [/^(chhoot|chhut|छूट|सवलत|डिस्काउंट|offer|ऑफर)/u, "discount"],
  [
    /^(grahak|ग्राहक|कस्टमर|customers|client|क्लाइंट|buyer|parties|party)/u,
    "customer",
  ],
  [/^(फॉलोअप|फॉलो|followup|follow)/u, "follow"],
  [/^(पेमेंट|पैसे|पैसा|paisa|paise|payments|advance|एडवांस)/u, "payment"],
  [/^(डिलीवरी|डिलिव्हरी|deliver|dispatch)/u, "delivery"],
  [/^(रिफंड|refunds|return|वापसी)/u, "refund"],
  [/^(कंपनी|कंपनीची|कम्पनी|business|बिजनेस|धंधा|व्यवसाय)/u, "company"],
  [/^(शुरू|सुरू|started|starting|began|begin|shuru)/u, "start"],
  [/^(कॉल|फोन|calls|calling|phone)/u, "call"],
  [/^(प्रोडक्ट|products|उत्पाद|उत्पादन|माल|sell|bech|बेच)/u, "product"],
  [/^(गारंटी|वारंटी|warranty|guarantees)/u, "guarantee"],
  [
    /^(competitors|competition|compete|कॉम्पिटिटर|प्रतिस्पर्धी|दूसरी)/u,
    "competitor",
  ],
];

function wordsOf(text: string): Set<string> {
  const words = new Set<string>();
  for (const word of text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
    if (word.length < 3 || PLAIN.has(word)) continue;
    // "chairs" and "chair" are one word.
    const one = /^[a-z]{4,}s$/.test(word) ? word.slice(0, -1) : word;
    words.add(SAME.find(([like]) => like.test(word))?.[1] ?? one);
  }
  return words;
}

/**
 * The questions a free thought fits, best first. A word counts the more, the
 * fewer questions use it ("discount" says where it belongs, "customer" hardly),
 * and twice in the question itself against once in its subject; an open
 * question wins a draw. Empty when it shares nothing: then the founder picks.
 */
export function questionsFor(
  thought: string,
  brain: OpenBrain,
  most = 3,
): BrainQuestion[] {
  const said = wordsOf(thought);
  if (!said.size) return [];
  const all = brain.questions.map((question) => ({
    question,
    asked: wordsOf(question.text),
    about: wordsOf(`${question.topic} ${question.part}`),
  }));
  const used = (word: string) =>
    all.filter(({ asked, about }) => asked.has(word) || about.has(word)).length;
  const weight = new Map(
    [...said].map((word) => [
      word,
      Math.log(1 + all.length / Math.max(1, used(word))),
    ]),
  );
  return all
    .map(({ question, asked, about }) => {
      let score = 0;
      for (const [word, counts] of weight)
        score += counts * (asked.has(word) ? 2 : about.has(word) ? 1 : 0);
      return { question, score };
    })
    .filter(({ score }) => score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(Boolean(a.question.answer)) -
          Number(Boolean(b.question.answer)) ||
        a.question.number - b.question.number,
    )
    .slice(0, most)
    .map(({ question }) => question);
}
