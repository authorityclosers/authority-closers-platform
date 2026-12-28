/**
 * Lists with a purpose: Sales first, and beside it the lists a company keeps
 * for people it does not sell to. What a list is, and its own words. A company
 * with only sales never gets `lists` from the server, so nothing here shows.
 */

import type { WorkView } from "../leads-client";

export type Purpose = "sales" | "partners" | "suppliers" | "experts" | "other";

/** A list a lead stands in, said only when it is not a sales one. */
export type LeadList = {
  key: string;
  name: string;
  purpose: Purpose;
  /** One of its people, in the company's word: "creator", "printer". */
  word: string;
};

/** A list the person may open, with its numbers. Sales has no key. */
export type ListCount = {
  key: string | null;
  name: string;
  purpose: Purpose;
  word: string;
  leads: number;
  /** Answered us, and wait for ours. */
  waiting?: number;
  late?: number;
};

export const PURPOSES: readonly {
  key: Purpose;
  name: string;
  /** The word its people go by until the company writes its own. */
  word: string;
  about: string;
}[] = [
  { key: "sales", name: "Sales", word: "lead", about: "People you sell to" },
  {
    key: "partners",
    name: "Partners",
    word: "creator",
    about: "Creators and people who send you others",
  },
  {
    key: "suppliers",
    name: "Suppliers",
    word: "supplier",
    about: "People you buy from",
  },
  {
    key: "experts",
    name: "Experts",
    word: "expert",
    about: "People you ask for advice",
  },
  { key: "other", name: "Other", word: "contact", about: "Anyone else" },
];

/** The longest word a list may use for one of its people. */
export const WORD_MOST = 20;

/** A purpose this app does not know counts as Sales, as on the server. */
export const purposeOf = (value: string | null | undefined): Purpose =>
  PURPOSES.find((item) => item.key === value)?.key ?? "sales";

export const isSales = (purpose: string | null | undefined): boolean =>
  purposeOf(purpose) === "sales";

const NUMBER = new Intl.NumberFormat("en-IN");
export const says = (count: number) => NUMBER.format(count);

/** "creators", "agencies", "coaches": the word for more than one. */
export function many(word: string): string {
  if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`;
  return /(s|x|z|ch|sh)$/i.test(word) ? `${word}es` : `${word}s`;
}

/** "1 creator", "1,204 creators". */
export const counted = (count: number, word: string) =>
  `${says(count)} ${count === 1 ? word : many(word)}`;

/** The add button: "Add creator"; in Sales "Add lead", as ever. */
export const addWords = (list?: Pick<LeadList, "word"> | null) =>
  `Add ${list?.word || "lead"}`;

/** The lists beside Sales, once there are any. */
export const otherLists = (
  lists: readonly ListCount[] | null | undefined,
): (ListCount & { key: string })[] =>
  (lists ?? []).filter(
    (item): item is ListCount & { key: string } =>
      typeof item?.key === "string" && !isSales(item.purpose),
  );

/** No lists beside Sales: one value, so asking again changes nothing. */
export const NO_LISTS: readonly ListCount[] = [];

/** The work views of a list that does not sell: no Interested, no calls to
 *  make, only people to contact. The server's keys stay as they are. */
export const LIST_VIEWS: readonly { key: WorkView; label: string }[] = [
  { key: "to_call", label: "To contact today" },
  { key: "follow_ups", label: "Follow-ups" },
  { key: "all", label: "All" },
];

/** A view's leads in a sentence: "3 of 39 To contact today", "3 of 39 creators". */
export const listViewName = (view: WorkView, word: string): string =>
  view === "all"
    ? many(word)
    : (LIST_VIEWS.find((item) => item.key === view)?.label ?? many(word));

export const listHeading = (view: WorkView, word: string): string =>
  view === "to_call"
    ? "To contact today"
    : view === "follow_ups"
      ? "Follow-ups"
      : `All ${many(word)}`;

export function emptyListWords(
  view: WorkView,
  word: string,
): { title: string; text: string } {
  if (view === "to_call")
    return {
      title: "Nobody to contact today",
      text: `New ${many(word)}, and those due today, show here.`,
    };
  if (view === "follow_ups")
    return {
      title: "No follow-ups here",
      text: "A follow-up shows here on its day.",
    };
  return {
    title: `No ${many(word)} yet`,
    text: "Add one, or move people here from another list.",
  };
}

/** Where a list's last view is kept: Sales' own place stays as it was. */
export const viewsKept = (person: string, list?: string | null): string =>
  list ? `${person}:${list}` : person;

/** One quiet line for Home: who waits for our reply first, else what is late. */
export function waitingLine(list: ListCount): string | null {
  if (list.waiting) return `${says(list.waiting)} waiting for your reply`;
  return list.late ? `${says(list.late)} late` : null;
}

/** Every list as a sheet names them, from the pipelines; [] with only sales. */
export const listsOf = (
  pipelines: readonly {
    key: string;
    name: string;
    main?: boolean;
    purpose?: string | null;
  }[],
): readonly { key: string | null; name: string }[] =>
  pipelines.some((item) => !isSales(item.purpose))
    ? [...pipelines]
        .sort(
          (a, b) => Number(!isSales(a.purpose)) - Number(!isSales(b.purpose)),
        )
        .map((item) => ({
          key: item.key === "main" ? null : item.key,
          name: item.name,
        }))
    : NO_LISTS;

/** The pipelines that sell: the ones Sales' own filters and pickers offer. */
export function salesOnly<
  T extends { pipelines: readonly { purpose?: string | null }[] },
>(view: T | null): T | null {
  return view && view.pipelines.some((item) => !isSales(item.purpose))
    ? {
        ...view,
        pipelines: view.pipelines.filter((item) => isSales(item.purpose)),
      }
    : view;
}

/** Stages where we did something and the other side has not answered yet. */
const OUR_ACT =
  /\b(sent|send|mailed|emailed|messaged|shared|proposal|quote|quotation|letter)\b/i;

/** The stage says what we sent, not that they are keen: the lead is only
 *  contacted until somebody answers. */
export const noReplyYet = (lead: {
  no_reply?: boolean;
  stage: string;
  stage_label: string;
}): boolean =>
  lead.no_reply === true &&
  lead.stage === "interested" &&
  OUR_ACT.test(lead.stage_label);

export const NO_REPLY = "Contacted, no reply yet";

/** A row's stage: in front of it the list, when that is not the one on screen
 *  (a search over every list). A letter nobody answered is not interest. */
export function stageInRow(
  row: {
    list?: LeadList | null;
    no_reply?: boolean;
    stage: string;
    stage_label: string;
  },
  word: string,
  here: string | null = null,
): string {
  const said = noReplyYet(row) ? `${word} · no reply yet` : word;
  return row.list && row.list.key !== here
    ? `${row.list.name} · ${said}`
    : said;
}

/** The same, where a table has a second line for it: nothing beside the stage. */
export const stageAside = (
  row: Parameters<typeof stageInRow>[0],
  here: string | null = null,
): string | null =>
  [
    row.list && row.list.key !== here ? row.list.name : null,
    noReplyYet(row) ? "No reply yet" : null,
  ]
    .filter(Boolean)
    .join(" · ") || null;

const rupees = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
export const money = (amount: number) => rupees.format(amount);

/** What a change of purpose or a move does to the sales numbers, in lines. */
export function salesNumbersWords({
  leaving = 0,
  joining = 0,
  won = 0,
  amount = 0,
}: {
  leaving?: number;
  joining?: number;
  won?: number;
  amount?: number;
}): string[] {
  const people = (count: number) =>
    `${says(count)} ${count === 1 ? "person" : "people"}`;
  const deals = `${says(won)} won ${won === 1 ? "deal" : "deals"}, ${money(amount)},`;
  return [
    leaving ? `${people(leaving)} will leave your sales numbers.` : null,
    joining ? `${people(joining)} will join your sales numbers.` : null,
    won && leaving ? `${deals} will leave your revenue.` : null,
    won && !leaving && joining ? `${deals} will join your revenue.` : null,
  ].filter((line): line is string => line !== null);
}
