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

import type {
  Brain,
  BrainHit,
  BrainQuestion,
  OwnAnswer,
} from "./founders-brain-client";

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
  /** The company's own questions of this part. */
  own: readonly OwnAnswer[];
  /** The guide's questions that have an answer. */
  answered: number;
}>;

const plain = (text: string) => text.trim().toLowerCase();

/** Topics in free words, looked up once for each read of the brain. */
const placed = new WeakMap<readonly BrainQuestion[], Map<string, number>>();

/** The part a topic belongs to: its short name, the guide's own name for it,
 *  the subject of one of its questions, or the question it shares most words
 *  with; the last part for anything else. */
export function placeOfTopic(topic: string, brain: OpenBrain): number {
  const known = placed.get(brain.questions) ?? new Map<string, number>();
  placed.set(brain.questions, known);
  const words = plain(topic);
  const at = known.get(words) ?? findPlace(words, brain);
  known.set(words, at);
  return at;
}

function findPlace(words: string, brain: OpenBrain): number {
  const named = NAMES.findIndex(([name]) => plain(name) === words);
  if (named >= 0) return named;
  const day =
    brain.days.find(({ theme }) => plain(theme) === words)?.day ??
    brain.questions.find(
      (item) => plain(item.part) === words || plain(item.topic) === words,
    )?.day ??
    questionsFor(words, brain, 1)[0]?.day;
  const at = brain.days.findIndex((item) => item.day === day);
  return at >= 0 ? at : Math.max(0, brain.days.length - 1);
}

export function partsOf(brain: OpenBrain): BrainPart[] {
  const own = (brain.own ?? []).map((item) => ({
    item,
    at: placeOfTopic(item.topic, brain),
  }));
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
      own: own.filter((one) => one.at === at).map(({ item }) => item),
      answered: questions.filter((item) => item.answer).length,
    };
  });
}

/** How full each part of the drawing is, 0 to 1: the same count as its line in
 *  the list ("0 of 3"). What the company added itself lets it glow, no more:
 *  the questions still wait. */
export const litOf = (parts: readonly BrainPart[]) =>
  parts.map(({ answered, own, questions }) =>
    questions.length
      ? Math.max(answered / questions.length, own.length ? 0.01 : 0)
      : own.length
        ? 1
        : 0,
  );

/** Every answer it holds: the guide's and the company's own. */
export const knownOf = (brain: OpenBrain) =>
  brain.answered + (brain.own?.length ?? 0);

/** The server keeps private answers and the company's own questions. */
export const keepsOwn = (brain: OpenBrain) => Array.isArray(brain.owner_only);

export const isPrivate = (brain: OpenBrain, id: string) =>
  brain.owner_only?.includes(id) ?? false;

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
    /^(rate|cost|pric|daam|kimat|keemat|दाम|कीमत|किंमत|प्राइस|रेट|भाव|expensive|mehnga|महंगा|महाग)/u,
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

/** Every word that was looked for, whole or begun, in any of the scripts. */
const lettersOf = (text: string) =>
  text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/**
 * What this screen finds by itself while the server looks (and all there is
 * with an older server): answers that share the words, the question's own
 * words first. Meaning is the server's work.
 */
export function findHere(
  words: string,
  brain: OpenBrain,
  most = 8,
): BrainHit[] {
  const said = [
    ...new Set([
      ...wordsOf(words),
      ...lettersOf(words).filter((word) => word.length > 2 && !PLAIN.has(word)),
    ]),
  ];
  if (!said.length) return [];
  const asked: BrainHit[] = brain.questions.flatMap((item) =>
    item.answer
      ? [
          {
            id: item.id,
            kind: "asked" as const,
            topic: item.part,
            question: item.text,
            answer: item.answer,
            owner_only: isPrivate(brain, item.id),
          },
        ]
      : [],
  );
  const own: BrainHit[] = (brain.own ?? []).map((item) => ({
    id: item.id,
    kind: "own" as const,
    topic: item.topic,
    question: item.question,
    answer: item.answer,
    owner_only: item.owner_only,
  }));
  const scored = [...own, ...asked].map((hit) => {
    const question = [...wordsOf(hit.question), ...lettersOf(hit.question)];
    const rest = [
      ...wordsOf(`${hit.answer} ${hit.topic}`),
      ...lettersOf(`${hit.answer} ${hit.topic}`),
    ];
    let score = 0;
    for (const word of said) {
      const starts = (other: string) => other.startsWith(word);
      if (question.some(starts)) score += 3;
      else if (rest.some(starts)) score += 1;
    }
    return { hit, score };
  });
  return scored
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, most)
    .map(({ hit }) => hit);
}
