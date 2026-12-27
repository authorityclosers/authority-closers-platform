"use client";

/**
 * Growth and Performance, one page on the Performance engine (Leads redesign,
 * section 6; owner and Dipak, 30 Oct 2026): pictures first, any day on a
 * phone. Performance is the same page with every number open, the sellers'
 * export and, on a computer, the sellers side by side. Inbound and Cold leads
 * are measured apart: a 1,000-contact upload must not change an Inbound
 * number. Owners and admins see the team and, in a sheet, every seller with
 * what needs an eye first; a seller sees their own.
 */

import {
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { dayName, indiaToday, useHomeDay } from "../dashboard/home-day";
import { useHomeKeptSince } from "../dashboard/home-load";
import { BreakRow, breakLength } from "../dashboard/home-today";
import { inr } from "../dashboard/revenue-client";
import { noLongerTheirs } from "../shell/kept-safe";
import { drawable, useLastAnswer } from "../shell/last-answer";
import { useOnPhone } from "../ui/desk";
import { DidntLoad } from "../ui/didnt-load";
import { beforeNote } from "../ui/from-before";
import { one } from "../ui/one/one";
import { Segmented, SkeletonRow } from "../ui/kit";
import { SectionBoundary } from "../ui/section-boundary";
import {
  readEffort,
  type Effort,
  type EffortDays,
  type SellerEffort,
} from "./performance-client";
import {
  both,
  DayRhythm,
  GROWTH_VIEWS,
  PulseTiles,
  sellerEffort,
  SpeedTile,
  useLate,
  type GrowthPeriod,
  type Overdue,
} from "./growth-visual";
import { GrowthOutcomes, GrowthReach } from "./growth-more";
import { GrowthDays } from "./growth-days";
import { MonthLeads } from "./growth-month-leads";
import { MonthRail } from "./growth-month-rail";
import {
  isOver,
  isPastMonth,
  monthName,
  thisMonth,
  useMonths,
} from "./growth-months";
import {
  GrowthDesk,
  GrowthDeskWait,
  GrowthPhone,
  GrowthPhoneWait,
  SideGlass,
} from "./growth-phone";
import { GrowthReads } from "./kept-read";
import { RevenueSplit } from "./revenue-split";
import { SellerDay } from "./seller-day";
import { ExportSellers, SellerTable } from "./seller-table";
import styles from "./performance.module.css";
import { talkOrDash } from "../dashboard/talk-time";

type Period = GrowthPeriod;

/** Today, 7 days, or this month so far (competitor teardown #18). */
const PERIODS: {
  key: Period;
  label: string;
  days: EffortDays;
  month?: boolean;
  file: string;
}[] = [
  { key: "1", label: "Today", days: 1, file: "today" },
  { key: "7", label: "7 days", days: 7, file: "7-days" },
  { key: "month", label: "Month", days: 30, month: true, file: "month" },
];

/** A period as the page reads it; a past month by its own name. */
const periodOf = (
  period: Period,
): (typeof PERIODS)[number] & { of?: string } =>
  isPastMonth(period)
    ? {
        key: period,
        label: monthName(period),
        days: 30,
        of: period,
        file: period,
      }
    : (PERIODS.find((item) => item.key === period) ?? PERIODS[0]!);

const PERIOD_EVENT = "sx:growth-period";

const readPeriod = (): Period => {
  const asked = new URLSearchParams(window.location.search).get("period");
  if (isPastMonth(asked)) return asked;
  return PERIODS.find((item) => item.key === asked)?.key ?? "1";
};

const onPeriod = (change: () => void) => {
  window.addEventListener("popstate", change);
  window.addEventListener(PERIOD_EVENT, change);
  return () => {
    window.removeEventListener("popstate", change);
    window.removeEventListener(PERIOD_EVENT, change);
  };
};

/** The period, kept in the address without a step of its own (?period=7; Today
 *  is the plain address): a link can open it, and Back from a list it led to
 *  comes back to it. */
function usePeriod(): [Period, (next: Period) => void] {
  const period = useSyncExternalStore(onPeriod, readPeriod, () => "1" as const);
  return [
    period,
    (next) => {
      const params = new URLSearchParams(window.location.search);
      if (next === "1") params.delete("period");
      else params.set("period", next);
      const query = params.toString();
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${query ? `?${query}` : ""}`,
      );
      window.dispatchEvent(new Event(PERIOD_EVENT));
    },
  ];
}

/** "42%", or a dash when there is nothing to divide. */
export const percent = (part: number, whole: number) =>
  whole > 0 ? `${Math.round((part / whole) * 100)}%` : "–";

const talk = (seconds: number) => breakLength(Math.round(seconds / 60));

const CLOCK = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "Asia/Kolkata",
});

/** A phone writes "1:28 am", as its other pages do. */
const PHONE_CLOCK = new Intl.DateTimeFormat("en-IN", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "Asia/Kolkata",
});

/** "45 calls · 42% connected · 1 h 20 min talk". */
export function sellerLine(seller: SellerEffort): string {
  const attempted = seller.inbound.attempted + seller.cold.attempted;
  const connected = seller.inbound.connected + seller.cold.connected;
  const unknown = (seller.inbound.unknown ?? 0) + (seller.cold.unknown ?? 0);
  const seconds = seller.inbound.talk_seconds + seller.cold.talk_seconds;
  const estimated =
    (seller.inbound.talk_estimated_seconds ?? 0) +
    (seller.cold.talk_estimated_seconds ?? 0);
  return [
    `${attempted} ${attempted === 1 ? "call" : "calls"}`,
    ...(unknown ? [`outcome known for ${attempted - unknown}`] : []),
    `${percent(connected, attempted - unknown)} connected`,
    `${talkOrDash(seconds, estimated, talk)} talk`,
  ].join(" · ");
}

const count = (value: number, one: string, many: string) =>
  `${value} ${value === 1 ? one : many}`;

/** What needs the owner's eye, shown before the card opens: only what isn't 0.
 *  `overdue`: their late leads as the list counts them, where that is asked. */
export function flags(seller: SellerEffort, overdue: Overdue = null): string[] {
  // Inbound's: a Cold list has no promised time to be late against (QA, 31 Oct).
  const late = overdue ?? seller.inbound.late;
  const back = seller.inbound.not_called_back + seller.cold.not_called_back;
  return [
    late === "wait"
      ? "– leads late"
      : late
        ? count(late, "lead late", "leads late")
        : "",
    back ? `${back} not called back` : "",
    seller.tasks_late
      ? count(seller.tasks_late, "task overdue", "tasks overdue")
      : "",
    seller.missing_recordings
      ? count(
          seller.missing_recordings,
          "call without a recording",
          "calls without a recording",
        )
      : "",
  ].filter(Boolean);
}

/** A seller's day between calls: first and last call, and the longest gaps. */
function Breaks({
  seller,
  day,
}: {
  seller: SellerEffort;
  /** A chosen past day, or null for today. */
  day: string | null;
}) {
  const clock = useOnPhone() ? PHONE_CLOCK : CLOCK;
  return (
    <>
      {seller.first_call_at && seller.last_call_at ? (
        <p className={styles.line}>
          {`${day ? dayName(day) : "Today"}: first call ${clock.format(new Date(seller.first_call_at))}, last call ends ${clock.format(new Date(seller.last_call_at))}`}
        </p>
      ) : null}
      {/* A break is time between calls: none before the first call. */}
      {!(seller.inbound.attempted + seller.cold.attempted) ? (
        <p className={styles.quiet}>{day ? "No calls." : "No calls yet."}</p>
      ) : seller.breaks.length ? (
        <ol className={styles.breaks} aria-label="3 longest breaks">
          {seller.breaks.map((gap) => (
            <BreakRow key={gap.start} gap={gap} />
          ))}
        </ol>
      ) : (
        <p className={styles.quiet}>No breaks between calls.</p>
      )}
      <p className={styles.line}>
        {`Between calls, outside set breaks: ${breakLength(seller.unplanned_break_minutes)}`}
      </p>
    </>
  );
}

/** One seller: what needs an eye first, their work as tiles, follow-ups and
 *  wins, every number Inbound against Cold, and the breaks between calls. */
function SellerCard({
  seller,
  days,
  day,
  of,
  every,
}: {
  seller: SellerEffort;
  /** The page's answer. */
  of: Effort;
  /** The period on screen, so a tile opens the calls it counts. */
  days: number;
  /** A chosen past day. */
  day: string | null;
  /** Every number, Inbound against Cold (Performance). */
  every: boolean;
}) {
  const effort = sellerEffort(seller, days, of);
  // The same number as Overdue below it.
  const late = useLate(effort, seller.person_id, day);
  const over = isOver(of);
  const red = over ? [] : flags(seller, late);
  return (
    <details className={styles.seller} open>
      <summary data-sx-feature="performance_seller_card_expand">
        <strong>{seller.name}</strong>
        <span>{sellerLine(seller)}</span>
        {red.length ? (
          <ul className={styles.flags} aria-label="Needs attention">
            {red.map((flag) => (
              <li key={flag}>{flag}</li>
            ))}
          </ul>
        ) : null}
      </summary>
      <PulseTiles effort={effort} title="Work done" day={day} />
      <dl className={styles.pairs}>
        <div>
          <dt>Follow-ups done</dt>
          <dd>{seller.follow_ups_done ?? 0}</dd>
        </div>
        <div>
          <dt>Won</dt>
          <dd>{inr(seller.won_amount ?? 0)}</dd>
        </div>
      </dl>
      {every ? (
        <SideGlass effort={effort} open past={day !== null || over} />
      ) : null}
      <section className={styles.part}>
        <h3>Breaks</h3>
        <Breaks seller={seller} day={day} />
      </section>
    </details>
  );
}

/** `of` names the period and day an answer is for: another one's numbers never
 *  stand under this one's name. */
type State =
  | { status: "loading" }
  | {
      status: "error";
      of: string;
      /** The try that failed. */
      attempt: number;
      /** The server says they are not theirs to see, or gone. */
      gone: boolean;
    }
  | {
      status: "ready";
      of: string;
      effort: Effort;
      /** When these numbers were read. */
      at: number;
      /** The try that failed to read them again: they are from before. */
      failed?: number;
    };

/** What the numbers of a period are kept under: a day's belong to that India
 *  day, a month's to that month. */
export const keptGrowth = (period: Period, day: string | null) =>
  `growth:${period}${
    period === "1"
      ? `:${day ?? indiaToday()}`
      : period === "month"
        ? `:${thisMonth()}`
        : ""
  }`;
const isEffort = (value: unknown) => {
  const effort = value as Effort;
  return (
    Array.isArray(effort.sellers) &&
    typeof effort.start === "string" &&
    typeof effort.inbound.attempted === "number" &&
    typeof effort.cold.attempted === "number"
  );
};

/**
 * The view's shape while its numbers load: about a screen tall where the
 * numbers will be (and the period switch's room, before the page has it), so
 * nothing moves when they arrive (robot 2ac64000, 3 Nov 2026). On a phone: the
 * seven days, the dial, then the counts. Growth on a computer: its own cards.
 */
export function PerformanceLoading({
  withPeriod = false,
  visual = false,
}: {
  withPeriod?: boolean;
  /** Growth. */
  visual?: boolean;
}) {
  const card = (
    <>
      <div
        className={styles.phoneWait}
        data-loading=""
        role="status"
        aria-label="Counting the calls…"
      >
        <GrowthPhoneWait />
      </div>
      {visual ? (
        <div
          className={styles.deskWait}
          data-loading=""
          role="status"
          aria-label="Counting the calls…"
        >
          <GrowthDeskWait />
        </div>
      ) : (
        <section
          className={styles.card}
          data-loading=""
          role="status"
          aria-label="Counting the calls…"
        >
          {Array.from({ length: 6 }, (_, index) => (
            <SkeletonRow key={index} />
          ))}
        </section>
      )}
    </>
  );
  return withPeriod ? (
    <div {...one(styles.page)} data-growth-page="">
      <div className={styles.periodRoom} aria-hidden="true">
        {Array.from({ length: 7 }, (_, index) => (
          <i key={index} />
        ))}
      </div>
      {card}
    </div>
  ) : (
    card
  );
}

export function PerformanceView({
  visual = false,
  foot = null,
}: {
  /** Growth. Performance is the same page with every number open, the sellers
   *  side by side and their export (owner, 10 Nov 2026: "In 2026 we don't work
   *  with tables"). */
  visual?: boolean;
  /** What closes the page. It reads at once and shows with the numbers: under
   *  their outline it would stand somewhere else a moment later. */
  foot?: ReactNode;
} = {}) {
  const [period, setPeriod] = usePeriod();
  const [answer, setState] = useState<State>({ status: "loading" });
  // Try again: the same period read once more.
  const [attempt, setAttempt] = useState(0);
  // The seller whose day is open; their numbers are always the page's own.
  const [openedId, setOpenedId] = useState<string | null>(null);
  const setOpened = (seller: SellerEffort | null) =>
    setOpenedId(seller?.person_id ?? null);
  const chosen = periodOf(period);
  const months = useMonths();
  const phone = useOnPhone();
  // A phone can show any one past day (owner, 18 Dec 2026).
  const [pickedDay, pickDay] = useHomeDay();
  const day = phone && period === "1" ? pickedDay : null;
  const of = `${period} ${day ?? ""}`;
  // What this period showed last stands until its own read lands.
  const kept = useLastAnswer<Effort>(keptGrowth(period, day), isEffort);
  // Today's are Home's own read too, which every start makes: the newer of the
  // two stands, so Growth never says less than Home does.
  const home = useHomeKeptSince<Effort>("effort:1");
  const { keep, refused } = kept;
  const own =
    kept.last && kept.at !== null ? { value: kept.last, at: kept.at } : null;
  const homes =
    period === "1" && !day && home && drawable(isEffort, home.value)
      ? home
      : null;
  const before = own && homes && homes.at > own.at ? homes : (own ?? homes);
  const failed = answer.status === "error" && answer.of === of ? answer : null;
  // The day can change without a tap here: Back, or coming back to this tab.
  const state: State =
    answer.status === "ready" && answer.of === of
      ? answer
      : before && !failed?.gone
        ? {
            status: "ready",
            of,
            effort: before.value,
            at: before.at,
            failed: failed?.attempt,
          }
        : answer.status !== "loading" && answer.of !== of
          ? { status: "loading" }
          : answer;
  // The last numbers and what they count: on screen, stepped back and under
  // their own words, while another day or period is read.
  const [last, setLast] = useState<{
    effort: Effort;
    period: Period;
    day: string | null;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const asked = periodOf(period);
    readEffort(
      asked.days,
      controller.signal,
      asked.month,
      day ?? undefined,
      asked.of,
    ).then(
      (effort) => {
        keep(effort);
        setLast({ effort, period, day });
        setState({ status: "ready", of, effort, at: Date.now() });
      },
      (reason: unknown) => {
        if (reason instanceof DOMException && reason.name === "AbortError")
          return;
        refused(reason);
        const gone = noLongerTheirs(reason);
        // Numbers already on screen stay when reading them again fails.
        setState((now) =>
          now.status === "ready" && now.of === of && !gone
            ? { ...now, failed: attempt }
            : { status: "error", of, attempt, gone },
        );
      },
    );
    return () => controller.abort();
  }, [period, attempt, day, of, keep, refused]);

  /** From when the numbers on screen are, once their new read failed. */
  const from =
    state.status === "ready" && state.failed !== undefined ? state.at : null;
  const reads = useMemo(() => ({ round: attempt, from }), [attempt, from]);
  const effort =
    state.status === "ready"
      ? state.effort
      : state.status === "loading"
        ? (last?.effort ?? null)
        : null;
  const opened =
    effort?.sellers.find((seller) => seller.person_id === openedId) ?? null;
  // Gone with a read that failed, or that has nothing of theirs: it opens on a
  // tap, never again by itself.
  if (openedId && !opened) setOpenedId(null);
  const shown = state.status === "loading" && last ? last : { period, day };
  const counted = periodOf(shown.period);
  const over = isPastMonth(shown.period);
  // The month on screen, this one or one that is over.
  const month = over
    ? shown.period
    : shown.period === "month"
      ? thisMonth()
      : null;
  const outcomesOf =
    period === "month" ? thisMonth() : isPastMonth(period) ? period : null;
  const came =
    month && effort ? <MonthLeads month={month} team={effort.team} /> : null;
  const change = (next: Period) => {
    // The period already shown stays: no read follows a tap on it, so loading
    // would never end (Redmi QA on the owner's production build, 13 Nov 2026:
    // Growth > Today sat on its skeleton).
    if (next === period) return;
    // Loading until the new period's read lands.
    setState({ status: "loading" });
    setOpened(null);
    setPeriod(next);
  };
  const approximate = effort?.sellers.some((seller) =>
    seller.breaks.some((gap) => gap.approximate),
  );
  return (
    <GrowthReads.Provider value={reads}>
      <div {...one(styles.page)} data-growth-page="">
        {phone ? (
          <GrowthDays
            period={period}
            day={day}
            team={(last?.effort ?? before?.value)?.team ?? null}
            months={months}
            // A chosen day stays in the address under 7 days or the month: a
            // second tap on those goes back to it.
            onPeriod={change}
            onDay={(next) => {
              if (next !== day) setState({ status: "loading" });
              // The period first: the day's own step starts from Today.
              change("1");
              if (next !== pickedDay) pickDay(next);
            }}
          />
        ) : (
          <>
            <Segmented
              data-sx-feature="performance_main_performance_for"
              telemetryValues={{ "1": "days_1", "7": "days_7", month: "month" }}
              label="Growth for"
              value={isPastMonth(period) ? "month" : period}
              onChange={(key) => change(key as Period)}
              items={PERIODS.map(({ key, label }) => ({ key, label }))}
            />
            {isPastMonth(period) ||
            (period === "month" && months.length > 1) ? (
              <MonthRail months={months} period={period} onPeriod={change} />
            ) : null}
          </>
        )}
        {from !== null ? (
          <DidntLoad
            what="The new numbers"
            note={beforeNote(from)}
            busy={state.status === "ready" && state.failed !== attempt}
            onRetry={() => setAttempt((value) => value + 1)}
          />
        ) : null}
        {state.status === "loading" && !effort ? (
          <PerformanceLoading visual={visual} />
        ) : state.status === "error" || !effort ? (
          <p className={styles.quiet} role="alert">
            Growth didn&apos;t load.{" "}
            <button
              data-sx-feature="performance_main_try_again"
              type="button"
              className={styles.retry}
              onClick={() => {
                setState({ status: "loading" });
                setAttempt((value) => value + 1);
              }}
            >
              Try again
            </button>
          </p>
        ) : (
          <div
            className={styles.kept}
            aria-busy={state.status === "loading" || undefined}
          >
            {phone ? (
              <div className={styles.phone}>
                <GrowthPhone
                  effort={effort}
                  period={period}
                  day={day}
                  of={shown}
                  came={came}
                  every={!visual}
                  sellersAction={
                    visual ? null : (
                      <ExportSellers
                        sellers={effort.sellers}
                        file={`performance-${shown.day ?? counted.file}.csv`}
                      />
                    )
                  }
                  onOpen={setOpened}
                />
                {/* Sales are kept by period, not by one past day, and for the
                  team: one seller's own are in the funnel above. Before the
                  first call, today against all of yesterday reads as a loss. */}
                {day ||
                !effort.team ||
                (period === "1" && !both(effort, "attempted")) ? null : (
                  <GrowthOutcomes days={chosen.days} of={outcomesOf} waves />
                )}
              </div>
            ) : visual ? (
              <GrowthDesk
                effort={effort}
                period={period}
                of={shown.period}
                came={came}
                // Before the first call, today against all of yesterday reads as
                // a loss.
                outcomes={
                  effort.team &&
                  !(period === "1" && !both(effort, "attempted")) ? (
                    <GrowthOutcomes days={chosen.days} of={outcomesOf} waves />
                  ) : null
                }
                onOpen={setOpened}
              />
            ) : (
              <>
                <SpeedTile effort={effort} />
                <GrowthReach effort={effort} label={counted.label} />
                {GROWTH_VIEWS.map((view) =>
                  view === "tiles" ? (
                    <PulseTiles key={view} effort={effort} onOpen={setOpened} />
                  ) : (
                    <DayRhythm key={view} effort={effort} period={period} />
                  ),
                )}
                <section className={styles.card}>
                  <SideGlass effort={effort} open past={over} />
                </section>
                {came ? (
                  <section className={styles.card}>{came}</section>
                ) : null}
                {effort.team ? (
                  <GrowthOutcomes days={chosen.days} of={outcomesOf} />
                ) : null}
              </>
            )}
            {!visual && effort.team && effort.sellers.length && !phone ? (
              // One row a seller, for owners and managers (teardown #18).
              <SellerTable
                sellers={effort.sellers}
                file={`performance-${counted.file}.csv`}
                onOpen={setOpened}
              />
            ) : null}
            {/* A seller's own: the flags, follow-ups and breaks an owner finds in
              their sheet. */}
            {!visual && !effort.team
              ? effort.sellers.map((seller) => (
                  <section
                    key={seller.person_id}
                    className={styles.card}
                    aria-label="Your breaks"
                  >
                    <h2>Breaks</h2>
                    <Breaks seller={seller} day={shown.day} />
                    <dl className={styles.pairs}>
                      <div>
                        <dt>Follow-ups done</dt>
                        <dd>{seller.follow_ups_done ?? 0}</dd>
                      </div>
                      <div>
                        <dt>Overdue tasks</dt>
                        <dd data-red={seller.tasks_late > 0 || undefined}>
                          {seller.tasks_late}
                        </dd>
                      </div>
                    </dl>
                  </section>
                ))
              : null}
            {effort.team ? (
              effort.sellers.length ? (
                <SellerDay
                  key={opened?.person_id ?? "none"}
                  seller={opened}
                  day={shown.day}
                  when={
                    shown.period === "7"
                      ? "Last 7 days"
                      : over
                        ? counted.label
                        : shown.period === "month"
                          ? "This month"
                          : shown.day
                            ? dayName(shown.day)
                            : null
                  }
                  onClose={() => setOpened(null)}
                >
                  {opened ? (
                    <SellerCard
                      seller={opened}
                      days={effort.days}
                      day={shown.day}
                      of={effort}
                      every={!visual}
                    />
                  ) : null}
                </SellerDay>
              ) : (
                <p className={styles.quiet}>No sellers yet.</p>
              )
            ) : null}
            {/* Revenue by side and by seller, once a deal is won (7 days). */}
            {period === "7" ? (
              <SectionBoundary name="Revenue" resetKey={period}>
                <RevenueSplit days={7} sellers={effort.sellers} />
              </SectionBoundary>
            ) : null}
            {approximate ? (
              <p className={styles.quiet}>
                ≈ Next to a call from the app&apos;s Call button: its time is
                when the seller came back to the app.
              </p>
            ) : null}
          </div>
        )}
      </div>
      <div
        {...one(styles.foot)}
        data-growth-foot={state.status === "loading" && !last ? "waits" : ""}
      >
        {/* The reader's own recordings. On a computer's Growth a team's stand
            beside each name above instead. */}
        {effort?.team && visual && !phone ? null : foot}
      </div>
    </GrowthReads.Provider>
  );
}
