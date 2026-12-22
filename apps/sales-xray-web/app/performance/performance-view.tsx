"use client";

/**
 * Performance (Leads redesign, section 6; owner and Dipak, 30 Oct 2026): one
 * page from Home's Performance button, on the Performance engine. For each
 * seller: the work done, what was missed and the breaks taken. Inbound and
 * Cold leads are measured apart (Dipak's table): a 1,000-contact upload must
 * not change an Inbound number. A seller's red flags show without opening
 * their card. Owners and admins see the team and every seller; a seller
 * their own.
 */

import { useEffect, useState } from "react";

import { useHomeDay } from "../dashboard/home-day";
import { BreakRow, breakLength } from "../dashboard/home-today";
import { useOnPhone } from "../ui/desk";
import { Segmented, SkeletonRow } from "../ui/kit";
import { SectionBoundary } from "../ui/section-boundary";
import {
  readEffort,
  type Effort,
  type EffortDays,
  type SellerEffort,
  type SideEffort,
} from "./performance-client";
import {
  DayRhythm,
  GROWTH_VIEWS,
  PulseTiles,
  sellerEffort,
  SpeedTile,
} from "./growth-visual";
import { GrowthOutcomes, GrowthReach, GrowthSides } from "./growth-more";
import { GrowthDays } from "./growth-days";
import { GrowthPhone } from "./growth-phone";
import { RevenueSplit } from "./revenue-split";
import { SellerDay } from "./seller-day";
import { SellerTable } from "./seller-table";
import styles from "./performance.module.css";
import { talkOrDash } from "../dashboard/talk-time";

type Period = "1" | "7" | "month";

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

/** "42%", or a dash when there is nothing to divide. */
export const percent = (part: number, whole: number) =>
  whole > 0 ? `${Math.round((part / whole) * 100)}%` : "–";

const talk = (seconds: number) => breakLength(Math.round(seconds / 60));

const CLOCK = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "Asia/Kolkata",
});

/** One row of Dipak's table: what it measures, then Inbound and Cold. */
export type Measure = { label: string; inbound: string; cold: string };

const row = (
  label: string,
  inbound: SideEffort,
  cold: SideEffort,
  pick: (side: SideEffort) => string,
): Measure => ({ label, inbound: pick(inbound), cold: pick(cold) });

/** The work done, Inbound and Cold apart. */
export function measures(inbound: SideEffort, cold: SideEffort): Measure[] {
  return [
    row("Calls attempted", inbound, cold, (side) => String(side.attempted)),
    // Of the calls whose outcome the phone told us (owner and Dipak, 2 Nov 2026).
    row("Connection rate", inbound, cold, (side) =>
      percent(side.connected, side.attempted - (side.unknown ?? 0)),
    ),
    row("Talk time", inbound, cold, (side) =>
      talkOrDash(side.talk_seconds, side.talk_estimated_seconds, talk),
    ),
    row("Leads reached", inbound, cold, (side) => String(side.reached)),
    row("Contact coverage", inbound, cold, (side) =>
      percent(side.leads_attempted, side.eligible),
    ),
    row("To Interested", inbound, cold, (side) => String(side.interested)),
    row("Meetings booked", inbound, cold, (side) => String(side.meetings)),
    row("Won", inbound, cold, (side) => String(side.won)),
    row("Worked → Interested", inbound, cold, (side) =>
      percent(side.worked_interested, side.leads_attempted),
    ),
    {
      label: "First call in",
      inbound:
        inbound.first_call_minutes === null
          ? "–"
          : breakLength(inbound.first_call_minutes),
      cold: "Not measured",
    },
  ];
}

/** A seller's card leads with these; the other work numbers fold under them. */
const HEADLINE = new Set([
  "Calls attempted",
  "Connection rate",
  "Talk time",
  "Meetings booked",
  "Won",
]);

/** What was missed, Inbound and Cold apart. */
export function missed(inbound: SideEffort, cold: SideEffort): Measure[] {
  return [
    {
      label: "Late now (follow-up time passed)",
      inbound: String(inbound.late),
      cold: "–",
    },
    row("Missed calls", inbound, cold, (side) => String(side.missed_calls)),
    row("Not called back", inbound, cold, (side) =>
      String(side.not_called_back),
    ),
    row("Not called yet", inbound, cold, (side) => String(side.backlog)),
  ];
}

function MeasureTable({ rows, label }: { rows: Measure[]; label: string }) {
  return (
    <table className={styles.table} aria-label={label}>
      <thead>
        <tr>
          <th scope="col">
            <span className={styles.hidden}>Measure</span>
          </th>
          <th scope="col" data-side="inbound">
            Inbound
          </th>
          <th scope="col" data-side="cold">
            Cold
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((item) => (
          <tr key={item.label}>
            <th scope="row">{item.label}</th>
            <td>{item.inbound}</td>
            <td>{item.cold}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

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

/** What needs the owner's eye, shown before the card opens: only what isn't 0. */
export function flags(seller: SellerEffort): string[] {
  // Inbound's: a Cold list has no promised time to be late against (QA, 31 Oct).
  const late = seller.inbound.late;
  const back = seller.inbound.not_called_back + seller.cold.not_called_back;
  return [
    late ? count(late, "lead late", "leads late") : "",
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

function SellerCard({
  seller,
  own,
  open = own,
  visual = false,
}: {
  seller: SellerEffort;
  own: boolean;
  open?: boolean;
  /** Growth's look: the seller's tiles, not tables (owner, 10 Nov 2026). */
  visual?: boolean;
}) {
  const red = flags(seller);
  const name = own ? "Your" : `${seller.name}'s`;
  const work = measures(seller.inbound, seller.cold);
  return (
    <details className={styles.seller} open={open}>
      <summary data-sx-feature="performance_seller_card_expand">
        <strong>{own ? "You" : seller.name}</strong>
        <span>{sellerLine(seller)}</span>
        {red.length ? (
          <ul className={styles.flags} aria-label="Needs attention">
            {red.map((flag) => (
              <li key={flag}>{flag}</li>
            ))}
          </ul>
        ) : null}
      </summary>
      {/* The day's headline numbers; the rest one tap away. Overdue tasks and
          calls without a recording are the chips above, said once (simplify
          pass, owner approved 2 Nov 2026). */}
      {visual ? (
        // A seller's day on Growth: their own tiles and what needs attention,
        // no tables (owner, 10 Nov 2026: "In 2026 we don't work with tables").
        <PulseTiles effort={sellerEffort(seller)} title="Work done" />
      ) : null}
      {visual ? null : (
        <section className={styles.part}>
          <h3>Work done</h3>
          <MeasureTable
            rows={work.filter((item) => HEADLINE.has(item.label))}
            label={`${name} work, Inbound and Cold`}
          />
          <details className={styles.more}>
            <summary data-sx-feature="performance_seller_card_more_numbers">
              More numbers
            </summary>
            <MeasureTable
              rows={work.filter((item) => !HEADLINE.has(item.label))}
              label={`${name} other numbers, Inbound and Cold`}
            />
          </details>
        </section>
      )}
      {visual ? null : (
        <section className={styles.part}>
          <h3>Missed</h3>
          <MeasureTable
            rows={missed(seller.inbound, seller.cold)}
            label={`${name} missed work, Inbound and Cold`}
          />
        </section>
      )}
      <section className={styles.part}>
        <h3>Breaks</h3>
        {seller.first_call_at && seller.last_call_at ? (
          <p className={styles.line}>
            {`Today: first call ${CLOCK.format(new Date(seller.first_call_at))}, last call ends ${CLOCK.format(new Date(seller.last_call_at))}`}
          </p>
        ) : null}
        {/* A break is time between calls: none before the first call. */}
        {!(seller.inbound.attempted + seller.cold.attempted) ? (
          <p className={styles.quiet}>No calls yet.</p>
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
      </section>
    </details>
  );
}

type State =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; effort: Effort };

/**
 * The view's shape while its numbers load: a card about a screen tall where
 * the numbers will be (and the period switch's room, before the page has
 * it), so nothing moves when they arrive (robot 2ac64000, 3 Nov 2026).
 */
export function PerformanceLoading({
  withPeriod = false,
  visual = false,
}: {
  withPeriod?: boolean;
  /** Growth, whose phone page has no title row. */
  visual?: boolean;
}) {
  const card = (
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
  );
  return withPeriod ? (
    <div className={styles.page} data-growth-page={visual ? "" : undefined}>
      <div className={styles.periodRoom} aria-hidden="true" />
      {card}
    </div>
  ) : (
    card
  );
}

export function PerformanceView({
  visual = false,
}: {
  /** Growth's look: tiles and the day rhythm in place of the tables (owner's
   *  pick, 10 Nov 2026: "G4 and G1 are better"). Performance keeps its tables. */
  visual?: boolean;
} = {}) {
  const [period, setPeriod] = useState<Period>("1");
  const [state, setState] = useState<State>({ status: "loading" });
  // Try again: the same period read once more.
  const [attempt, setAttempt] = useState(0);
  const [opened, setOpened] = useState<SellerEffort | null>(null);
  const chosen = PERIODS.find((item) => item.key === period) ?? PERIODS[0];
  const phone = useOnPhone() && visual;
  // A phone's Growth can show any one past day (owner, 18 Dec 2026).
  const [pickedDay, pickDay] = useHomeDay();
  const day = phone && period === "1" ? pickedDay : null;
  // The last numbers, kept on screen while another day is read on a phone.
  const [last, setLast] = useState<Effort | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const asked = PERIODS.find((item) => item.key === period) ?? PERIODS[0];
    readEffort(
      asked.days,
      controller.signal,
      asked.month,
      day ?? undefined,
    ).then(
      (effort) => {
        setLast(effort);
        setState({ status: "ready", effort });
      },
      (reason: unknown) => {
        if (reason instanceof DOMException && reason.name === "AbortError")
          return;
        setState({ status: "error" });
      },
    );
    return () => controller.abort();
  }, [period, attempt, day]);

  const effort =
    state.status === "ready"
      ? state.effort
      : phone && state.status === "loading"
        ? last
        : null;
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
    <div className={styles.page} data-growth-page={visual ? "" : undefined}>
      {phone ? (
        <GrowthDays
          period={period}
          day={day}
          team={last?.team ?? null}
          onPeriod={(next) => {
            if (pickedDay) pickDay(null);
            change(next);
          }}
          onDay={(next) => {
            if (next !== day) setState({ status: "loading" });
            if (next !== pickedDay) pickDay(next);
            change("1");
          }}
        />
      ) : (
        <Segmented
          data-sx-feature="performance_main_performance_for"
          telemetryValues={{ "1": "days_1", "7": "days_7", month: "month" }}
          label="Performance for"
          value={period}
          onChange={(key) => change(key as Period)}
          items={PERIODS.map(({ key, label }) => ({ key, label }))}
        />
      )}
      {state.status === "loading" && !effort ? (
        <PerformanceLoading />
      ) : state.status === "error" || !effort ? (
        <p className={styles.quiet} role="alert">
          Performance didn&apos;t load.{" "}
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
        <>
          {/* Growth: tiles and the day rhythm, the team's or a seller's own
              (owner, 10 Nov 2026: "In 2026 we don't work with tables"). */}
          {phone ? (
            <div
              className={styles.phone}
              aria-busy={state.status === "loading" || undefined}
            >
              <GrowthPhone
                effort={effort}
                period={period}
                day={day}
                onOpen={setOpened}
              />
              {/* Sales are kept by period, not by one past day. */}
              {day ? null : <GrowthOutcomes days={chosen.days} waves />}
            </div>
          ) : visual ? (
            <>
              <SpeedTile effort={effort} />
              <GrowthReach effort={effort} label={chosen.label} />
              {GROWTH_VIEWS.map((view) =>
                view === "tiles" ? (
                  <PulseTiles key={view} effort={effort} onOpen={setOpened} />
                ) : (
                  <DayRhythm key={view} effort={effort} period={period} />
                ),
              )}
            </>
          ) : null}
          {visual && !phone ? (
            <>
              <GrowthSides effort={effort} label={chosen.label} />
              <GrowthOutcomes days={chosen.days} />
            </>
          ) : null}
          {effort.team && !visual ? (
            <section className={styles.card} aria-labelledby="team-title">
              <h2 id="team-title">Team</h2>
              <MeasureTable
                rows={measures(effort.inbound, effort.cold)}
                label="The team's work, Inbound and Cold"
              />
              <MeasureTable
                rows={missed(effort.inbound, effort.cold)}
                label="The team's missed work, Inbound and Cold"
              />
              <p
                className={styles.line}
                data-red={effort.missing_recordings ? "" : undefined}
              >
                {`${count(effort.missing_recordings, "call", "calls")} without a recording today`}
              </p>
            </section>
          ) : null}
          {effort.team ? (
            effort.sellers.length ? (
              <>
                {/* One row a seller, for owners and managers (teardown #18). */}
                {visual ? null : (
                  <SellerTable
                    sellers={effort.sellers}
                    file={`performance-${chosen.file}.csv`}
                    onOpen={setOpened}
                  />
                )}
                <SellerDay
                  key={opened?.person_id ?? "none"}
                  seller={opened}
                  onClose={() => setOpened(null)}
                >
                  {opened ? (
                    <SellerCard
                      seller={opened}
                      own={false}
                      open
                      visual={visual}
                    />
                  ) : null}
                </SellerDay>
              </>
            ) : (
              <p className={styles.quiet}>No sellers yet.</p>
            )
          ) : visual ? null : (
            <section className={styles.list} aria-label="Sellers">
              {effort.sellers.map((seller) => (
                <SellerCard key={seller.person_id} seller={seller} own />
              ))}
            </section>
          )}
          {/* Revenue by side and by seller, once a deal is won (7 days). */}
          {period === "7" ? (
            <SectionBoundary name="Revenue" resetKey={period}>
              <RevenueSplit days={7} />
            </SectionBoundary>
          ) : null}
          {approximate ? (
            <p className={styles.quiet}>
              ≈ Next to a call from the app&apos;s Call button: its time is when
              the seller came back to the app.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
