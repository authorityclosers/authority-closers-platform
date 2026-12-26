/**
 * Which pictures are worth showing on top of the team's Home, and which stands
 * first (owner, 26 Dec 2026: "choose the screens based on the type of company,
 * situation, data"). One rule, in one place, from real numbers only: a picture
 * with nothing to show is not there, and a month is a climb only when there is
 * something to climb. hero-rule.test.ts has the table of situations.
 *
 * The first match stands first:
 *  1. no lead at all: the first steps;
 *  2. leads, and nobody has ever called: the new people;
 *  3. the month's last 7 days, with a real climb: the month;
 *  4. before noon, late follow-ups are many for this team: call these first;
 *  5. never sold here: who is nearest, who is new, or the week. In a quick
 *     trade three new people come before the nearest one;
 *  6. the company's very first sales: the month, a step for each;
 *  7. no sale this month: the nearest; in its first days the week;
 *  8. a trade of few, large sales with one or two this month: the nearest;
 *  9. from noon on, people near to buying: the nearest;
 * 10. the month; else what is left, in LEFT's order.
 */
import type { HeroData, HeroKey } from "./hero-types";

/** What the rule looks at. */
export type Facts = {
  /** Who works leads here. */
  sellers: number;
  leads: number;
  /** Nobody has called them yet. */
  waiting: number;
  called: boolean;
  /** Sales ever, and this month's. */
  sold: number;
  sales: number;
  won: number;
  target: number | null;
  /** Rupees that can still come, in Home's own estimate. */
  coming: number;
  late: number;
  /** Interested or in Follow-up. */
  near: number;
  /** Calls in the last seven days; null: not counted. */
  week: number | null;
  /** Whole days since the company began here; null: not known. */
  age: number | null;
  trade: string | null;
  day: number;
  days: number;
  hour: number;
};

/** Where the company stands. A choice made for one point does not outlive it. */
export type Point =
  | "empty"
  | "uncalled"
  | "unsold"
  | "first-sales"
  | "no-sale"
  | "last-days"
  | "going";

export type Choice = {
  point: Point;
  /** Front first, at most MOST; empty: no picture has anything to say. */
  order: readonly HeroKey[];
};

/** So many at once; more is a pile, not a choice. */
export const MOST = 4;
export const NOON = 12;
export const LAST_DAYS = 7;
const FIRST_DAYS = 5;
/** A company is new here this long, with at most so many people. */
const NEW_DAYS = 45;
const NEW_TEAM = 10;
/** Fewer calls than this are no week. */
export const WEEK_CALLS = 3;

/** Few and large sales: a month with one or two is an ordinary one. */
const SLOW = new Set([
  "property",
  "solar",
  "interiors",
  "vehicles",
  "software",
  "b2b_supply",
  "events",
  "service_contracts",
]);
/** Who is called first often buys first. */
const QUICK = new Set([
  "coaching",
  "clinic",
  "travel",
  "gym",
  "shop",
  "insurance",
  "loans",
]);

/** So many late follow-ups are this team's first job: two for each seller. */
export const manyLate = (sellers: number) =>
  Math.min(100, Math.max(3, 2 * sellers));

/** The rest behind the first one. */
const LEFT: readonly HeroKey[] = [
  "closest",
  "fresh",
  "month",
  "late",
  "week",
  "path",
];

export function worthOf(facts: Facts): ReadonlySet<HeroKey> {
  const { leads, sold, sales, won, target, coming } = facts;
  const worth = new Set<HeroKey>();
  if (facts.waiting > 0) worth.add("fresh");
  if (facts.near > 0) worth.add("closest");
  if (facts.late > 0) worth.add("late");
  if ((facts.week ?? 0) >= WEEK_CALLS) worth.add("week");
  // Something to climb: money that came, or a target and money on its way.
  if ((sales > 0 && won > 0) || (target !== null && coming > 0))
    worth.add("month");
  const isNew =
    facts.age !== null && facts.age <= NEW_DAYS && facts.sellers <= NEW_TEAM;
  // The first steps; and for a company that has gone quiet, the next one.
  if (!leads || (sold === 0 && isNew) || !worth.size) worth.add("path");
  return worth;
}

function first(
  facts: Facts,
  has: (key: HeroKey) => boolean,
): [Point, HeroKey | undefined] {
  const { sales, sold, near, waiting, target, won, hour } = facts;
  const one = (...keys: HeroKey[]) => keys.find(has);
  const morning = hour < NOON;
  const many = facts.late >= manyLate(facts.sellers) && has("late");
  if (!facts.leads) return ["empty", one("path")];
  if (!facts.called && waiting > 0) return ["uncalled", one("fresh")];
  const climbs =
    has("month") &&
    (sales >= 3 || (target !== null && won > 0 && won * 10 >= target));
  if (facts.days - facts.day < LAST_DAYS && climbs)
    return ["last-days", "month"];
  const point: Point = !sold
    ? "unsold"
    : !sales
      ? "no-sale"
      : sales === sold && sales <= 2
        ? "first-sales"
        : "going";
  if (morning && many) return [point, "late"];
  if (point === "unsold")
    return [
      point,
      QUICK.has(facts.trade ?? "") && waiting >= 3
        ? one("fresh", "closest")
        : one("closest", "fresh", "week"),
    ];
  if (point === "first-sales") return [point, one("month")];
  if (point === "no-sale")
    return [
      point,
      facts.day <= FIRST_DAYS ? one("week", "closest") : one("closest", "week"),
    ];
  const few = SLOW.has(facts.trade ?? "") && sales < 3;
  if ((few || !morning) && near > 0) return [point, "closest"];
  return [point, one("month")];
}

/** `can`: the pictures that can be drawn and are not hidden. */
export function choose(facts: Facts, can: readonly HeroKey[] = LEFT): Choice {
  const worth = worthOf(facts);
  const has = (key: HeroKey) => worth.has(key) && can.includes(key);
  const [point, front] = first(facts, has);
  const left = LEFT.filter((key) => key !== front && has(key));
  return {
    point,
    order: (front && has(front) ? [front, ...left] : left).slice(0, MOST),
  };
}

const DAY = 86_400_000;

/** The same numbers the pictures and the panels show. Without the company's
 *  own read (an older server) it is taken for one that has sold before. */
export function factsOf(
  data: HeroData,
  clock: { day: number; days: number; hour: number },
): Facts {
  const { company, month, money, near, late } = data;
  const at = (stage: string) =>
    near.filter((lead) => !lead.test_data && lead.stage === stage).length;
  const sales = month?.sales ?? 0;
  const close = at("interested") + at("follow_up");
  const began = company?.since
    ? Date.parse(`${company.since}T00:00+05:30`)
    : NaN;
  return {
    sellers: company?.sellers ?? 1,
    leads: company?.leads ?? 1,
    waiting: at("new") ? data.waiting : 0,
    called: company?.called ?? true,
    sold: company ? Math.max(company.sold, sales) : Math.max(3, sales),
    sales,
    won: month?.won ?? 0,
    target: month?.target ?? null,
    coming: money?.coming.worth ?? 0,
    late: late?.count ?? 0,
    near: close,
    week: company?.week.length
      ? company.week.reduce((sum, day) => sum + day.calls, 0)
      : null,
    age: Number.isNaN(began)
      ? null
      : Math.max(0, Math.floor((data.now - began) / DAY)),
    trade: company?.trade ?? null,
    ...clock,
  };
}
