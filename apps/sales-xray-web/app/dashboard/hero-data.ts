/**
 * What the pictures on top of Home show, read once for all of them. Every
 * figure is the one a panel of Home already shows, from the same read under
 * the same name (home-load.ts), so the two can never differ and nothing is
 * asked twice: the month from the revenue bar's, the money from the money
 * panel's sum, late follow-ups and new leads from Needs you now's, today's
 * calls from the team's day. Read besides: the first late leads, those nearest
 * to buying and the new ones, on the same terms as their counts, and what the
 * company has at all (hero-now.ts), which says which picture is worth showing.
 */
import { useEffect, useMemo, useState } from "react";

import { displayName } from "../display-name";
import {
  deskRequest,
  type LeadPage,
  type LeadRow,
} from "../leads/leads-client";
import type { Effort } from "../performance/performance-client";
import { useDesktopUi } from "../shell/calm/desktop-ui";
import { readHomeNow } from "./hero-now";
import type { HeroData, HeroLate, HeroMonth } from "./hero-types";
import { indiaClock } from "./hero-order";
import { retryHome, useHomeRead } from "./home-load";
import { teamDay } from "./home-side";
import { readCounts } from "./money-card";
import {
  dealOf,
  moneyIn,
  worthOf,
  type LeadCounts,
  type Money,
} from "./money-math";
import { LATE_LEADS, OVERDUE_HREF } from "./overdue";
import { daysLeft } from "./revenue-bar";
import {
  readRevenue,
  readRevenueTargets,
  REVENUE_CHANGED,
  type Revenue,
  type RevenueTargets,
} from "./revenue-client";
import {
  needs,
  useEffort,
  useSideCounts,
  type Need,
  type StageKeys,
} from "./team-floor";

/** The team's month, the numbers its bar has always shown. */
export function monthOf(
  revenue: Revenue & { won_by_day?: readonly number[] },
  sets: boolean,
  now: number,
): HeroMonth {
  const { day, days } = indiaClock(now);
  // The server sends a whole date or a month.
  const month = revenue.month.slice(0, 7);
  let sum = 0;
  const daily = revenue.won_by_day?.map((won) => (sum += won)) ?? null;
  return {
    month,
    days,
    today: day,
    left: revenue.needs?.working_days_left ?? daysLeft(month, new Date(now)),
    target: revenue.target && revenue.target > 0 ? revenue.target : null,
    sets,
    won: revenue.won,
    sales: revenue.deals,
    // Days that do not add up to what is shown would draw another figure.
    daily: daily?.length && sum === revenue.won ? daily : null,
    unset: revenue.amount_not_set,
    salesToGo: revenue.needs ? revenue.needs.wins : null,
  };
}

/** The late follow-ups, and what the money panel's own estimate makes of
 *  them: what each may bring, times those of 100 that buy. */
export function lateOf(
  page: LeadPage,
  money: Money | null,
  known: boolean,
  effort: Effort | null,
): HeroLate | null {
  if (!page.total) return null;
  const names = new Map<string, string>();
  for (const seller of effort?.sellers ?? [])
    names.set(seller.person_id, displayName(seller.name));
  for (const lead of page.leads)
    if (lead.owner_person_id && lead.owner_name)
      names.set(lead.owner_person_id, displayName(lead.owner_name));
  const sellers = Object.entries(page.owner_counts ?? {})
    .filter(([, count]) => count > 0)
    .map(([id, count]) =>
      id === "none"
        ? { id: null, name: "No owner", count }
        : { id, name: names.get(id) ?? "", count },
    )
    // Someone who left and whose name is not known is not a nameless face.
    .filter(({ name }) => name)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return {
    count: page.total,
    worth:
      money && known
        ? worthOf(page.total, money.slipping.ownLate, money.deal, money.wins)
        : null,
    leads: page.leads,
    sellers,
    href: OVERDUE_HREF,
  };
}

export type HeroRead = {
  data: HeroData;
  /** Every picture's own answer is in, or did not come: the deck can say
   *  which picture is first. */
  settled: boolean;
  /** All of them are this visit's own, none is what the last one kept. */
  answered: boolean;
  jobs: Need[];
  jobsKnown: boolean;
  effort: Effort | null;
  /** For the money panel and "What it takes". */
  revenue: Revenue | null;
  counts: LeadCounts | null;
  targets: RevenueTargets | null;
};

const NONE: readonly LeadRow[] = [];
/** So long Home waits for the company's own numbers when all others are in. */
export const COMPANY_MS = 2_500;
const isIn = ({ value, failed }: { value: unknown; failed: boolean }) =>
  value !== null || failed;

/** Everything Home opens on is there. The company's own numbers only say which
 *  picture is first: slow, they do not hold the page. */
export function useSettled(others: boolean, company: boolean): boolean {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!others) return;
    const timer = window.setTimeout(() => setWaited(true), COMPANY_MS);
    return () => window.clearTimeout(timer);
  }, [others]);
  return others && (company || waited);
}

export function useHeroData(
  stages: StageKeys | undefined,
  /** Home knows that this company is not a new one. */
  ready: boolean,
): HeroRead {
  // The New layout's lists on a computer leave older leads out: so do these.
  const fresh = useDesktopUi();
  const tail = fresh ? "&fresh=1" : "";
  const name = fresh ? ":fresh" : "";
  const revenue = useHomeRead("revenue:team", (signal) =>
    readRevenue("team", signal),
  );
  const targets = useHomeRead("revenue:targets", (signal) =>
    readRevenueTargets(undefined, signal),
  );
  const counts = useHomeRead(`money:all${name}`, (signal) =>
    readCounts("all", fresh, signal),
  );
  const effort = useEffort(null);
  const side = useSideCounts("all", stages, fresh);
  const late = useHomeRead(`late:team${name}`, (signal) =>
    deskRequest<LeadPage>(`/leads?scope=team${LATE_LEADS}${tail}`, { signal }),
  );
  const near = useHomeRead(`late:near${name}`, async (signal) => {
    const read = (stage: string) =>
      deskRequest<LeadPage>(
        // One page of each stage: those talked to last, not those that came last.
        `/leads?scope=team&stage=${stage}&sort=last_contact&test=none${tail}`,
        { signal },
      ).then((page) => page.leads);
    const lists = await Promise.all([read("interested"), read("follow_up")]);
    return lists.flat();
  });
  const waits = useHomeRead(`late:new${name}`, (signal) =>
    deskRequest<LeadPage>(
      `/leads?scope=team&stage=new&sort=created&test=none${tail}`,
      { signal },
    ),
  );
  const company = useHomeRead("panel:home-now", readHomeNow);
  // A target or a sale's worth saved anywhere here: the month is read again.
  useEffect(() => {
    window.addEventListener(REVENUE_CHANGED, retryHome);
    return () => window.removeEventListener(REVENUE_CHANGED, retryHome);
  }, []);
  const data = useMemo<HeroData>(() => {
    // eslint-disable-next-line react-hooks/purity -- the day these answers are of
    const now = Date.now();
    const worth = dealOf(targets.value);
    const known = Boolean(targets.value);
    // Without the answer nobody can say whether an amount is known.
    const money =
      counts.value && (targets.value || targets.failed)
        ? moneyIn(counts.value, worth.deal, targets.value?.wins_in_100)
        : null;
    const day = teamDay(effort.value, "all");
    return {
      now,
      side: "all",
      month: revenue.value
        ? monthOf(revenue.value, targets.value?.can_manage === true, now)
        : null,
      money,
      moneyKnown: known,
      near: waits.value
        ? [...waits.value.leads, ...(near.value ?? NONE)]
        : (near.value ?? NONE),
      waiting: waits.value?.total ?? 0,
      company: company.value,
      late: late.value ? lateOf(late.value, money, known, effort.value) : null,
      calls: day ? { tried: day.attempted, connected: day.connected } : null,
    };
  }, [
    revenue.value,
    targets.value,
    targets.failed,
    counts.value,
    effort.value,
    late.value,
    near.value,
    waits.value,
    company.value,
  ]);
  const figures = [revenue, targets, counts, late, near, waits];
  const settled = useSettled(figures.every(isIn), isIn(company));
  return {
    data,
    settled: ready && settled,
    answered: [...figures, company].every((read) => read.answered),
    jobs: needs("all", side.value, effort.value, stages, null),
    jobsKnown:
      (effort.value !== null || effort.failed) &&
      (side.value !== null || side.failed),
    effort: effort.value,
    revenue: revenue.value,
    counts: counts.value,
    targets: targets.value,
  };
}
