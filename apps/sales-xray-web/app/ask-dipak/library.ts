/**
 * Ask Dipak's library (Dipak's spec and clickable sample, 13 Nov 2026): a
 * predefined sales-learning library, not a chatbot. Ten categories and 150
 * questions with stable IDs, read from library.json: since 16 Nov 2026 only
 * the small index (categories, titles, labels, search words), which loads with
 * the page. Each lesson is Dipak's own, imported word for word from his ten
 * category docs, and comes from the API when it is opened (lessons.ts), so
 * his edits reach the app as a database update and the report and coaching
 * consistency lock never reaches the browser. A lesson shows his "पहले की
 * गलत सोच / नई सोच" lines above the quick answer. The sample's internal
 * coaching notes stay apart in coach-notes.json. drafts.json is kept for any
 * question his docs stop answering: such a draft is marked draft_for_dipak and
 * shown with a "Draft · Dipak to confirm" tag, so nothing written for him
 * passes as his.
 */

import drafts from "./drafts.json";
import data from "./library.json";

export type Category = Readonly<{
  id: string;
  name: string;
  description: string;
  /** The category's source document in Dipak's folder (spec section 27). */
  doc: string;
  questions: readonly Readonly<{ id: string; title: string }>[];
}>;

export type Question = Readonly<{
  id: string;
  title: string;
  categoryId: string;
  categoryName: string;
  source: string;
}>;

/**
 * One MCQ option: what the seller says, why it works or not, the takeaway and
 * its label in his doc ("Better सोच", RP01's "याद रखने वाली बात").
 */
export type Option =
  | readonly [choice: string, why: string, takeaway: string]
  | readonly [choice: string, why: string, takeaway: string, label: string];

export type Lesson = Readonly<{
  quick: string;
  scenario: string;
  options: readonly Option[];
  deep: readonly string[];
  cue: string;
  mission: string;
  next: readonly string[];
  /** His "पहले की गलत सोच" and "नई सोच" lines, shown above the quick answer. */
  before?: string;
  after?: string;
  /** His heading above them, where he wrote one ("इस answer से कौन-सी सोच बदलनी है:"). */
  shift?: string;
  /** A draft written for Dipak to confirm, never his approved teaching. */
  draft_for_dipak?: true;
}>;

export type Featured = Readonly<{
  id: string;
  name: string;
  sub: string;
  icon: string;
  cats: readonly string[];
}>;

export const CATEGORIES: readonly Category[] = data.categories;
export const FEATURED: readonly Featured[] = data.featured;
/** Drafts for any question his docs don't answer yet, for him to confirm. */
export const DRAFTS = drafts.lessons as unknown as Readonly<
  Record<string, Lesson>
>;
/** The sample's short card line and icon per category ("Price और hesitation"). */
export const CATEGORY_LABELS: Readonly<Record<string, string>> =
  data.categoryLabels;
export const CATEGORY_ICONS: Readonly<Record<string, string>> =
  data.categoryIcons;
/** The homepage's real-situation wording of three questions (PB03, DM02, OB03). */
const LABELS: Readonly<Record<string, string>> = data.labels;
/** Shown while the search field is empty (spec section 11). */
export const SUGGESTIONS: readonly string[] = data.suggestions;
/** Common words that point at one question ("mahanga" → PB03). */
export const ALIASES: Readonly<Record<string, string>> = data.aliases;
/** "Start with a real situation", in the sample's order. */
export const REAL_SITUATIONS = ["PB03", "DM02", "OB03"] as const;

export const QUESTIONS: readonly Question[] = CATEGORIES.flatMap((category) =>
  category.questions.map((question) => ({
    id: question.id,
    title: question.title,
    categoryId: category.id,
    categoryName: category.name,
    source: category.doc,
  })),
);

const BY_ID = new Map(QUESTIONS.map((question) => [question.id, question]));
const BY_CATEGORY = new Map(
  CATEGORIES.map((category) => [category.id, category]),
);

export const questionById = (id: string): Question | null =>
  BY_ID.get(id) ?? null;
export const categoryById = (id: string): Category | null =>
  BY_CATEGORY.get(id) ?? null;
export const featuredById = (id: string): Featured | null =>
  FEATURED.find((topic) => topic.id === id) ?? null;
const own = (record: object, id: string) =>
  Object.prototype.hasOwnProperty.call(record, id);
/** A question's draft for Dipak to confirm, if it has one (his lessons come from the API). */
export const draftFor = (id: string): Lesson | null =>
  own(DRAFTS, id) ? DRAFTS[id] : null;
/** True while the question's lesson is a draft waiting for Dipak. */
export const isDraft = (id: string): boolean => own(DRAFTS, id);

/**
 * The daily challenge's lesson: another one each day ("2026-12-22"). The step
 * is longer than any topic, so the next day is about something else, and it
 * shares no factor with the number of lessons, so all come before one repeats.
 */
export const lessonOfDay = (day: string): string =>
  QUESTIONS[(Math.floor(Date.parse(day) / 86_400_000) * 37) % QUESTIONS.length]
    .id;

/** The words a question is shown with: its real-situation wording, if any. */
export const questionLabel = (question: Question): string =>
  LABELS[question.id] ?? question.title;

/** A lesson's category chip; the price lesson carries its featured topic's name, as in the sample. */
export const lessonChip = (question: Question): string =>
  question.id === "PB03" ? "Price & Objections" : question.categoryName;

/** A featured topic's questions: its categories' own records, never copies. */
export const featuredQuestions = (topic: Featured): Question[] =>
  QUESTIONS.filter((question) => topic.cats.includes(question.categoryId));

export const categoryQuestions = (category: Category): Question[] =>
  QUESTIONS.filter((question) => question.categoryId === category.id);

/**
 * The sample's keyword search: titles, category names, IDs and the shown
 * wording, ignoring case, with its aliases first. No AI, no guessing: an
 * empty field shows the six suggestions, and no match shows none.
 */
export function searchQuestions(query: string): Question[] {
  const needle = query.toLocaleLowerCase().trim();
  if (!needle)
    return SUGGESTIONS.map((id) => BY_ID.get(id)).filter(
      (question): question is Question => Boolean(question),
    );
  const special = Object.entries(ALIASES)
    .filter(([word]) => needle.includes(word))
    .map(([, id]) => BY_ID.get(id))
    .filter((question): question is Question => Boolean(question));
  const match = QUESTIONS.filter((question) =>
    [
      question.title,
      question.categoryName,
      question.id,
      questionLabel(question),
    ].some((text) => text.toLocaleLowerCase().includes(needle)),
  );
  return [
    ...new Map(
      [...special, ...match].map((question) => [question.id, question]),
    ).values(),
  ];
}
