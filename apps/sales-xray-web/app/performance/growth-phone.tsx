"use client";

/**
 * Growth on a phone (owner, 18 Dec 2026, on the old one: "no design at all").
 * Each number once, each with a picture of what it means:
 * - SpeedDial: how soon a new lead gets its first call, fast to slow.
 * - Needs: what is slipping, an icon each.
 * - Funnel: calls flowing down to meetings, one stream of water.
 * - Home's own seller cards, then talk time as faces in bubbles sized by share.
 * - HourWave: when the calls happen.
 * - SideGlass: Inbound and Cold, one glass parted where their calls part.
 * Only real numbers; the computer keeps growth-visual.tsx.
 */
import {
  AudioLines,
  CalendarCheck,
  CalendarPlus,
  ChevronDown,
  Clock,
  Crosshair,
  Inbox,
  Phone,
  PhoneCall,
  Snowflake,
  ThumbsUp,
  Timer,
  UserRoundCheck,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { breakLength } from "../dashboard/home-today";
import { useOverdue } from "../dashboard/overdue";
import { leadsHref } from "../dashboard/seller-home";
import { indiaToday, shiftDay } from "../dashboard/home-day";
import { talkOrDash } from "../dashboard/talk-time";
import { displayName } from "../display-name";
import { SlideText } from "../report-library/call-parts";
import { useDesktopUi } from "../shell/calm/desktop-ui";
import { keepRoom } from "../shell/kept-rooms";
import { tick } from "../ui/haptics";
import { late } from "../ui/late";
import { look } from "../ui/one/one";
import desk from "./growth-desk.module.css";
import styles from "./growth-phone.module.css";
import { GrowthQuiet } from "./growth-quiet";
import { PartBefore } from "./kept-read";
import {
  attention,
  both,
  busiest,
  needHref,
  NEEDS,
  sellerCalls,
  SellerRows,
  talkTime,
  tileLinks,
  useLate,
  useRhythm,
  type EffortOf,
  type GrowthPeriod,
  type Overdue,
  type Rhythm,
} from "./growth-visual";
import type { Effort, SellerEffort, SideEffort } from "./performance-client";
import type { ListMoved } from "../leads/leads-client";
import { daysOf, isPastMonth, movedHref } from "./growth-months";
import { shortCount } from "./short-count";

const n = shortCount;
const share = (part: number, whole: number) =>
  whole > 0 ? `${Math.round((part / whole) * 100)}%` : null;
const turn = (index: number) =>
  ({ "--in": `${index * 55}ms` }) as CSSProperties;

// The floor's cards and faces come from Home, loaded when Growth shows them.
const SellerCards = late(
  () => import("../dashboard/team-floor").then((module) => module.SellerCards),
  () => <div className={styles.cardsRoom} aria-hidden="true" />,
);
const Face = late(() =>
  import("../dashboard/team-floor").then((module) => module.Face),
);

/* ---------- Speed ---------- */

/** How far round the dial: 0 at once, 1 at two hours or more; the first
 *  minutes matter most, so they take most of it. */
export const speedTurn = (minutes: number) =>
  Math.min(1, Math.log1p(Math.max(0, minutes)) / Math.log1p(120));

const speedTone = (minutes: number) =>
  minutes <= 15 ? "emerald" : minutes <= 60 ? "orange" : "rose";

const ARC = "M14 96A86 86 0 0 1 186 96";

function SpeedDial({
  minutes,
  past,
}: {
  minutes: number | null;
  /** A chosen past day: its first call will not come any more. */
  past: boolean;
}) {
  const turned = minutes === null ? 0 : speedTurn(minutes);
  const words = minutes === null ? "" : breakLength(Math.round(minutes));
  return (
    <section
      className={styles.speed}
      aria-label="Speed to new lead"
      data-tone={minutes === null ? undefined : speedTone(minutes)}
      style={{ "--turned": turned } as CSSProperties}
    >
      <svg viewBox="0 0 200 106" className={styles.dial} aria-hidden="true">
        <path className={styles.dialTrack} d={ARC} />
        {minutes === null ? null : (
          <>
            <path className={styles.dialDone} d={ARC} pathLength="1" />
            <circle className={styles.bead} cx="14" cy="96" r="9" />
          </>
        )}
      </svg>
      {minutes === null ? (
        <strong data-quiet="">
          {past ? "No first call" : "No first call yet"}
        </strong>
      ) : (
        // "1 h 20 min" keeps inside the arc.
        <strong data-long={words.length > 7 ? "" : undefined}>{words}</strong>
      )}
      <span className={styles.dialFoot}>
        <small>At once</small>
        <span>New lead to first call</span>
        <small>2 h+</small>
      </span>
    </section>
  );
}

/* ---------- Funnel ---------- */

type Step = {
  key: string;
  value: number;
  words: string;
  rate: string | null;
  /** What the share is of, in the phone's words: "calls". */
  base?: string;
  /** Null where there is no list of just these. */
  href: string | null;
  Icon: LucideIcon;
};

const [ROW, MIDDLE] = [44, 56];

/** Half the stream's width at a step: its area, not its width, follows the
 *  count, so a small number still shows. */
const half = (value: number, most: number) =>
  3 + 51 * Math.sqrt(value / Math.max(1, most));

/** One side of the stream, top to bottom, smooth through every step. */
function bank(halves: readonly number[], side: 1 | -1): string {
  const x = (index: number) => MIDDLE + side * halves[index]!;
  const y = (index: number) => ROW * index + ROW / 2;
  const turns = halves.slice(1).map((_, at) => {
    const bend = (y(at) + y(at + 1)) / 2;
    return `C${x(at)} ${bend} ${x(at + 1)} ${bend} ${x(at + 1)} ${y(at + 1)}`;
  });
  return `${x(0)} 0V${y(0)}${turns.join("")}V${ROW * halves.length}`;
}

/** The stream itself, half as wide at each step as `halves` says. */
function Water({ halves }: { halves: readonly number[] }) {
  const paint = useId();
  const tall = ROW * halves.length;
  const right = bank(halves, 1);
  const left = bank(halves, -1);
  // The left bank again, upwards, to close the water between the two.
  const up = halves
    .map((_, index) => halves.length - 1 - index)
    .map((index, at) => {
      const x = MIDDLE - halves[index]!;
      const y = ROW * index + ROW / 2;
      if (!at) return `L${x} ${tall}V${y}`;
      const below = MIDDLE - halves[index + 1]!;
      const bend = y + ROW / 2;
      return `C${below} ${bend} ${x} ${bend} ${x} ${y}`;
    })
    .join("");
  return (
    <svg
      viewBox={`0 0 ${MIDDLE * 2} ${tall}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={paint} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" data-stop="shallow" />
          <stop offset="1" data-stop="pooled" />
        </linearGradient>
      </defs>
      <path d={`M${right}${up}V0Z`} fill={`url(#${paint})`} />
      <path className={styles.bank} d={`M${left}`} />
      <path className={styles.bank} d={`M${right}`} />
    </svg>
  );
}

/** Calls flowing down to meetings: one stream of water at the side, as wide at
 *  each step as that step is; the counts stand beside it in their own columns
 *  (owner, 18 Dec 2026: "all text going outside"). */
function Stream({
  steps,
  phone = false,
}: {
  steps: readonly Step[];
  /** A phone: no icons, and a share stands under its word with what it is a
   *  share of, so nothing is ever under the round +. */
  phone?: boolean;
}) {
  const most = Math.max(...steps.map((step) => step.value));
  return (
    <div className={styles.stream}>
      <Water halves={steps.map((step) => half(step.value, most))} />
      {steps.map((step, index) => {
        const said = (
          <>
            <strong>{n(step.value)}</strong>
            {phone ? null : (
              <step.Icon size={18} strokeWidth={2} aria-hidden="true" />
            )}
            {step.key === "held" ? (
              <span data-own="">
                <SlideText>{step.words}</SlideText>
              </span>
            ) : (
              <span>{step.words}</span>
            )}
            {step.rate ? (
              <em>
                {step.rate}
                {phone && step.base ? ` of ${step.base}` : null}
              </em>
            ) : null}
          </>
        );
        return step.href ? (
          <Link
            key={step.key}
            data-sx-feature={`growth_funnel_${step.key}`}
            href={step.href}
            style={turn(index)}
            onClick={() => tick()}
          >
            {said}
          </Link>
        ) : (
          <div key={step.key} style={turn(index)}>
            {said}
          </div>
        );
      })}
    </div>
  );
}

function Fact({
  Icon,
  value,
  words,
}: {
  Icon: LucideIcon;
  value: string;
  words: string;
}) {
  return (
    <span>
      <Icon size={20} strokeWidth={1.9} aria-hidden="true" />
      <span>
        <b>{value}</b>
        <small>{words}</small>
      </span>
    </span>
  );
}

/** A share of the step before; none where a lead can skip that step (a demo
 *  held for a lead who was already interested), as it would pass 100 %. */
const stepRate = (part: number, whole: number) =>
  part && part <= whole ? share(part, whole) : null;

function Funnel({
  effort,
  day,
  phone = false,
}: {
  effort: Effort;
  day: string | null;
  phone?: boolean;
}) {
  // An older day has no list of its own in Calls: its numbers are only numbers.
  const links = tileLinks(effort, null, day);
  const [reached, interested, meetings, held] = (
    ["reached", "interested", "meetings"] as const
  )
    .map((key) => both(effort, key))
    .concat((effort.inbound.held ?? 0) + (effort.cold.held ?? 0));
  const calls = both(effort, "attempted");
  const connected = both(effort, "connected");
  const talked = both(effort, "talk_seconds");
  const steps: Step[] = [
    {
      key: "calls",
      value: calls,
      words: calls === 1 ? "call" : "calls",
      rate: null,
      href: links.attempted,
      Icon: Phone,
    },
    {
      key: "connected",
      value: connected,
      words: "connected",
      rate: share(connected, known(effort.inbound) + known(effort.cold)),
      // Calls whose outcome nobody knows are left out of the share.
      base:
        known(effort.inbound) + known(effort.cold) === calls
          ? "calls"
          : "known calls",
      href: links.connected,
      Icon: PhoneCall,
    },
    {
      key: "reached",
      value: reached!,
      words: "leads reached",
      rate: null,
      // Leads, not calls: a lead called twice is two rows in Calls.
      href: null,
      Icon: UserRoundCheck,
    },
    {
      key: "interested",
      value: interested!,
      words: "interested",
      rate: stepRate(interested!, reached!),
      base: "reached",
      href: links.interested,
      Icon: ThumbsUp,
    },
    {
      key: "meetings",
      value: meetings!,
      words: meetings === 1 ? "meeting" : "meetings",
      rate: stepRate(meetings!, interested!),
      // The line above says who; "of interested" ran under the +.
      base: "them",
      href: links.meetings,
      Icon: CalendarPlus,
    },
    // What the company calls it: "Demo Done", "Site visit done".
    ...(effort.held_label
      ? [
          {
            key: "held",
            value: held!,
            words: effort.held_label,
            rate: stepRate(held!, meetings!),
            base: "them",
            href: links.held,
            Icon: CalendarCheck,
          },
        ]
      : []),
  ];
  return (
    <section className={styles.funnel} aria-label="From calls to meetings">
      <Stream steps={steps} phone={phone} />
      <div className={styles.facts}>
        <Fact Icon={Clock} value={talkTime(talked)} words="talk time" />
        <Fact
          Icon={AudioLines}
          value={talkTime(connected ? talked / connected : 0)}
          words="a call"
        />
        {effort.cold.eligible ? (
          <Fact
            Icon={Crosshair}
            value={share(effort.cold.leads_attempted, effort.cold.eligible)!}
            words="cold leads called"
          />
        ) : null}
      </div>
    </section>
  );
}

/* ---------- Needs attention ---------- */

function Needs({ effort, day }: { effort: Effort; day: string | null }) {
  // Late and not called yet are how the leads stand now, not on a past day.
  const overdue = useLate(effort, null, day);
  const rows = attention(effort, overdue).filter(
    (row) => !day || (row.key !== "late" && row.key !== "backlog"),
  );
  if (!rows.length) return null;
  const missedHref = tileLinks(effort, null, day).missed;
  return (
    <section className={styles.needs} aria-label="Needs attention">
      {rows.map((row) => {
        const { words, Icon } = NEEDS[row.key];
        const inside = (
          <>
            <span>
              <Icon size={24} strokeWidth={1.9} aria-hidden="true" />
              <strong>{row.value === null ? "–" : n(row.value)}</strong>
            </span>
            <small>
              {/* Always today's; a long label takes a second line, whole. */}
              {row.key === "recordings" && effort.days !== 1
                ? "Unrecorded today"
                : words}
            </small>
          </>
        );
        // Calls has no list of a month's missed calls: a number, not a door to
        // To Call with another count on it.
        if (row.key === "missed" && !missedHref)
          return (
            <div key={row.key} data-need={row.key}>
              {inside}
            </div>
          );
        return (
          <Link
            key={row.key}
            data-sx-feature={`growth_needs_${row.key}`}
            href={needHref(row.key, effort, { day, overdue })}
            data-need={row.key}
            onClick={() => tick()}
          >
            {inside}
          </Link>
        );
      })}
    </section>
  );
}

/* ---------- Talk time ---------- */

function TalkBubbles({ sellers }: { sellers: readonly SellerEffort[] }) {
  const all = sellers
    .map((seller) => ({ seller, seconds: both(seller, "talk_seconds") }))
    .filter((row) => row.seconds > 0)
    .sort((a, b) => b.seconds - a.seconds);
  if (all.length < 2) return null;
  const total = all.reduce((sum, row) => sum + row.seconds, 0);
  const shown = all.slice(0, 4);
  // Area follows the share, so twice the talk looks twice as big; the
  // smallest still has room for its words.
  const sizes = shown.map((row) =>
    Math.max(0.74, Math.sqrt(row.seconds / shown[0]!.seconds)),
  );
  const row = sizes.reduce((sum, size) => sum + size, 0);
  return (
    <section
      className={`${styles.block} ${look.plate}`}
      aria-labelledby="growth-talk"
    >
      <h2 id="growth-talk">Who did the talking</h2>
      <ul className={styles.bubbles} aria-label="Talk time by seller">
        {shown.map(({ seller, seconds }, index) => (
          <li
            key={seller.person_id}
            data-place={index}
            style={
              {
                ...turn(index),
                "--part": sizes[index]! / row,
              } as CSSProperties
            }
          >
            <span className={styles.face} aria-hidden="true">
              <Face seller={seller} />
            </span>
            <b>{share(seconds, total)}</b>
            <small title={displayName(seller.name)}>
              <SlideText>{displayName(seller.name).split(" ")[0]}</SlideText>
            </small>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ---------- Inbound and Cold ---------- */

/** One side's number in a row: its words, how full its wing is (0 to 1), and
 *  the list it counts. */
type Cell = { value: ReactNode; full: number; href?: string } | null;
type Pair = { words: string; inbound: Cell; cold: Cell };

/** Both sides' numbers on one scale: the larger fills its wing. */
function pair(
  words: string,
  effort: Effort,
  of: (day: SideEffort) => number,
  {
    show = n,
    href,
  }: {
    show?: (value: number, day: SideEffort) => ReactNode;
    href?: (side: "inbound" | "cold") => string;
  } = {},
): Pair {
  const [left, right] = [of(effort.inbound), of(effort.cold)];
  const most = Math.max(1, left, right);
  return {
    words,
    inbound: {
      value: show(left, effort.inbound),
      full: left / most,
      href: left && href ? href("inbound") : undefined,
    },
    cold: {
      value: show(right, effort.cold),
      full: right / most,
      href: right && href ? href("cold") : undefined,
    },
  };
}

/** "49 24%": a count with its share small beside it. */
const withShare = (part: number, whole: number, count = part) => (
  <>
    {n(count)}
    {whole ? <small> {share(part, whole)}</small> : null}
  </>
);

/** Calls whose outcome the phone told us: a share is of these alone. */
const known = (day: SideEffort) => day.attempted - (day.unknown ?? 0);

/** How the calls went, side by side; always on screen. */
function callPairs(effort: Effort): Pair[] {
  const unknown = effort.inbound.unknown || effort.cold.unknown;
  return [
    pair("Connected", effort, (day) => day.connected, {
      show: (value, day) => withShare(value, known(day)),
    }),
    pair("Talk time", effort, (day) => day.talk_seconds, {
      show: (value, day) =>
        talkOrDash(value, day.talk_estimated_seconds, talkTime),
    }),
    pair("Leads reached", effort, (day) => day.reached),
    ...(unknown
      ? [pair("Unknown outcomes", effort, (day) => day.unknown ?? 0)]
      : []),
  ];
}

/** What the calls led to and what is still waiting: Performance's other
 *  numbers, one tap away on Growth and open on Performance. A number still
 *  zero on both sides is named once, under the rows. */
function morePairs(effort: EffortOf, past: boolean, late: Overdue) {
  const leads = (query: Record<string, string>) => (side: "inbound" | "cold") =>
    leadsHref(side, {
      ...query,
      ...(effort.person ? { seller: effort.person } : {}),
    });
  const moved = (what: ListMoved) => (side: "inbound" | "cold") =>
    movedHref(daysOf(effort), what, side, effort.person);
  const all: { row: Pair; of: (day: SideEffort) => number }[] = [
    {
      row: pair("Leads called", effort, (day) => day.leads_attempted, {
        show: (value, day) => withShare(value, day.eligible),
      }),
      of: (day: SideEffort) => day.leads_attempted,
    },
    {
      row: pair("Interested", effort, (day) => day.interested, {
        show: (value, day) =>
          withShare(day.worked_interested, day.leads_attempted, value),
        href: moved("interested"),
      }),
      of: (day: SideEffort) => day.interested,
    },
    {
      row: pair("Meetings", effort, (day) => day.meetings, {
        href: moved("meetings"),
      }),
      of: (day: SideEffort) => day.meetings,
    },
    ...(effort.held_label
      ? [
          {
            row: pair(effort.held_label, effort, (day) => day.held ?? 0, {
              href: moved("held"),
            }),
            of: (day: SideEffort) => day.held ?? 0,
          },
        ]
      : []),
    {
      row: pair("Won", effort, (day) => day.won, {
        href: moved("won"),
      }),
      of: (day: SideEffort) => day.won,
    },
    {
      row: pair("Missed calls", effort, (day) => day.missed_calls),
      of: (day: SideEffort) => day.missed_calls,
    },
    {
      row: pair("Not called back", effort, (day) => day.not_called_back),
      of: (day: SideEffort) => day.not_called_back,
    },
    // Late and not called yet are how the leads stand now, not on a past day.
    ...(past
      ? []
      : [
          {
            row: {
              ...pair("Overdue", effort, (day) => day.late, {
                show: (value) => (late === "wait" ? "–" : n(value)),
                href: leads({ tab: "all", due: "late" }),
              }),
              // A Cold list has no promised time to be late against.
              ...(effort.cold.late ? {} : { cold: null }),
            },
            of: (day: SideEffort) => day.late,
          },
          {
            row: pair("Still new", effort, (day) => day.backlog, {
              show: (value) => n(value),
              href: leads({ tab: "all", stage: "new" }),
            }),
            of: (day: SideEffort) => day.backlog,
          },
        ]),
  ];
  const rows = all.map(({ row, of }) => ({
    row,
    zero: !of(effort.inbound) && !of(effort.cold),
  }));
  return {
    rows: rows.filter(({ zero }) => !zero).map(({ row }) => row),
    zeros: rows.filter(({ zero }) => zero).map(({ row }) => row.words),
  };
}

function Wings({ rows }: { rows: readonly Pair[] }) {
  const cell = (side: "inbound" | "cold", at: Cell) => (
    <dd
      data-side={side}
      style={{ "--full": at?.full ?? 0 } as CSSProperties}
      data-none={at?.full ? undefined : ""}
    >
      <span className={styles.heard}>
        {side === "inbound" ? "Inbound " : "Cold "}
      </span>
      {at?.href ? (
        <Link href={at.href} onClick={() => tick()}>
          {at.value}
        </Link>
      ) : (
        (at?.value ?? "–")
      )}
    </dd>
  );
  return (
    <dl className={styles.versus}>
      {rows.map(({ words, inbound, cold }) => (
        <div key={words}>
          {cell("inbound", inbound)}
          <dt>{words}</dt>
          {cell("cold", cold)}
        </div>
      ))}
    </dl>
  );
}

/** The two lead types as one piece of glass, parted where their calls part;
 *  under it each number as two wings, the larger one full. */
export function SideGlass({
  effort,
  open = false,
  past = false,
}: {
  effort: EffortOf;
  /** Every number from the start (Performance), not one tap away. */
  open?: boolean;
  /** A chosen past day: how the leads stand now is left out. */
  past?: boolean;
}) {
  const [all, setAll] = useState(open);
  const sides = [
    {
      key: "inbound",
      name: "Inbound",
      Icon: Inbox,
      day: effort.inbound,
    },
    {
      key: "cold",
      name: "Cold",
      Icon: Snowflake,
      day: effort.cold,
    },
  ] as const;
  const calls = effort.inbound.attempted + effort.cold.attempted;
  // Each side as wide as its share of the calls, with room for its words.
  const split = calls
    ? Math.min(0.64, Math.max(0.36, effort.inbound.attempted / calls))
    : 0.5;
  const at = 328 * split;
  // The New layout's lists on a computer leave older leads out: its Overdue is
  // the Inbound list's own length.
  // A team's number adds up its sellers: one with no seller yet is in the list.
  const calm = useDesktopUi();
  const late = useOverdue(
    all && !past && (effort.team || (calm && effort.inbound.late > 0)),
    {
      who: effort.team ? "team" : (effort.person ?? "mine"),
      side: "inbound",
    },
  );
  const more = morePairs(
    typeof late === "number"
      ? { ...effort, inbound: { ...effort.inbound, late } }
      : effort,
    past,
    late,
  );
  return (
    <section
      className={`${styles.block} ${look.plate}`}
      aria-labelledby="growth-sides"
    >
      <h2 id="growth-sides">Inbound and Cold</h2>
      <div
        className={styles.sides}
        style={{ "--split": `${split * 100}%` } as CSSProperties}
      >
        <svg viewBox="0 0 328 88" preserveAspectRatio="none" aria-hidden="true">
          <path
            data-side="inbound"
            d={`M0 0H${at + 12}C${at + 12} 40 ${at - 18} 48 ${at - 18} 88H0Z`}
          />
          <path
            data-side="cold"
            d={`M${at + 18} 0H328V88H${at - 12}C${at - 12} 48 ${at + 18} 40 ${at + 18} 0Z`}
          />
        </svg>
        {sides.map(({ key, name, Icon, day }) => (
          <div key={key} data-side={key}>
            <span>
              <Icon size={22} strokeWidth={2} aria-hidden="true" />
              <strong>{n(day.attempted)}</strong>
            </span>
            <small>{name} calls</small>
          </div>
        ))}
      </div>
      <Wings rows={callPairs(effort)} />
      {all ? (
        <>
          {more.rows.length ? <Wings rows={more.rows} /> : null}
          {more.zeros.length ? (
            <p className={styles.zeros}>
              <b>0</b> {more.zeros.join(" · ")}
            </p>
          ) : null}
        </>
      ) : (
        <button
          data-sx-feature="growth_sides_every_number"
          type="button"
          className={styles.every}
          aria-expanded="false"
          onClick={() => {
            tick();
            setAll(true);
          }}
        >
          Every number
          <ChevronDown size={18} strokeWidth={2.4} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}

/* ---------- Hours ---------- */

const [WIDE, TALL, HEAD] = [328, 96, 22];

/** A smooth line through the points that never dips below a value. */
function curve(points: readonly (readonly [number, number])[]): string {
  return points
    .map(([x, y], index) => {
      if (!index) return `M${x} ${y}`;
      const [px, py] = points[index - 1]!;
      const middle = (px + x) / 2;
      return `C${middle} ${py} ${middle} ${y} ${x} ${y}`;
    })
    .join("");
}

const STILL = curve([
  [16, 86],
  [90, 58],
  [164, 34],
  [238, 60],
  [312, 86],
]);

function HourWave({
  rhythm,
  period,
  past,
}: {
  rhythm: Rhythm;
  period: GrowthPeriod;
  /** A chosen past day. */
  past: boolean;
}) {
  const paint = useId();
  const slots = rhythm.status === "ready" ? rhythm.slots : [];
  const top = busiest(slots);
  const most = Math.max(1, ...slots.map((slot) => slot.calls));
  const x = (index: number) =>
    slots.length < 2
      ? WIDE / 2
      : 16 + (index * (WIDE - 32)) / (slots.length - 1);
  const y = (calls: number) => HEAD + (TALL - HEAD - 4) * (1 - calls / most);
  const line = curve(
    slots.map((slot, index) => [x(index), y(slot.calls)] as const),
  );
  const every = Math.max(1, Math.ceil(slots.length / 5));
  const counted = slots.length <= 12;
  const name = period === "1" ? "Calls by hour" : "Calls by day";
  let words = past ? "No calls" : "No calls yet";
  if (rhythm.status === "loading") words = name;
  else if (rhythm.status === "error") words = `${name} didn't load`;
  else if (top) words = `Busiest ${period === "1" ? "at" : "on"} ${top.label}`;
  return (
    <section
      className={`${styles.block} ${look.plate}`}
      aria-labelledby="growth-hours"
    >
      <h2 id="growth-hours">{words}</h2>
      <div
        className={styles.wave}
        role="img"
        aria-busy={rhythm.status === "loading" || undefined}
        aria-label={
          slots.map((slot) => `${slot.label}: ${n(slot.calls)}`).join(", ") ||
          name
        }
      >
        {rhythm.status === "loading" ? (
          <svg
            className={styles.still}
            viewBox={`0 0 ${WIDE} ${TALL + 20}`}
            aria-hidden="true"
          >
            <path d={`${STILL}L312 ${TALL}L16 ${TALL}Z`} />
          </svg>
        ) : null}
        {top ? (
          <svg viewBox={`0 0 ${WIDE} ${TALL + 20}`} aria-hidden="true">
            <defs>
              <linearGradient id={paint} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" data-stop="crest" />
                <stop offset="1" data-stop="deep" />
              </linearGradient>
            </defs>
            <path
              className={styles.water}
              d={`${line}L${x(slots.length - 1)} ${TALL}L${x(0)} ${TALL}Z`}
              fill={`url(#${paint})`}
            />
            <path className={styles.crest} d={line} pathLength="1" />
            {slots.map((slot, index) => (
              <g
                key={slot.key}
                data-top={slot.key === top.key ? "" : undefined}
              >
                {slot.calls > 0 && (counted || slot.key === top.key) ? (
                  <text
                    className={styles.count}
                    x={x(index)}
                    y={y(slot.calls) - 7}
                  >
                    {n(slot.calls)}
                  </text>
                ) : null}
                {index % every === 0 ? (
                  <text className={styles.hour} x={x(index)} y={TALL + 16}>
                    {slot.short}
                  </text>
                ) : null}
              </g>
            ))}
          </svg>
        ) : null}
      </div>
      {rhythm.status === "ready" && rhythm.partial ? (
        <p>Only the day&apos;s latest calls are counted here.</p>
      ) : null}
      {rhythm.status === "ready" && rhythm.read ? (
        <PartBefore read={rhythm.read} />
      ) : null}
    </section>
  );
}

/* ---------- The page ---------- */

/** Both lead types as one, for Home's card (it shows one side). */
function together(seller: SellerEffort): SellerEffort {
  return {
    ...seller,
    inbound: {
      ...seller.inbound,
      attempted: both(seller, "attempted"),
      connected: both(seller, "connected"),
      talk_seconds: both(seller, "talk_seconds"),
      interested: both(seller, "interested"),
      meetings: both(seller, "meetings"),
    },
    cold: { ...seller.cold, attempted: 0 },
  };
}

export function GrowthPhone({
  effort,
  period,
  day = null,
  of = { period, day },
  every = false,
  came = null,
  sellersAction = null,
  onOpen,
}: {
  effort: Effort;
  period: GrowthPeriod;
  /** The chosen past day, or null for today. */
  day?: string | null;
  /** What `effort` counts: still the last period or day while the chosen one
   *  is read. Its words and links are the numbers' own. */
  of?: { period: GrowthPeriod; day: string | null };
  /** Every number open from the start: Performance. */
  every?: boolean;
  /** By month: what became of the leads that came in. */
  came?: ReactNode;
  /** Beside "Each seller": Performance's export. */
  sellersAction?: ReactNode;
  onOpen: (seller: SellerEffort) => void;
}) {
  const rhythm = useRhythm(
    period,
    effort.team,
    !day ? "today" : day === shiftDay(indiaToday(), -1) ? "yesterday" : null,
  );
  const over = isPastMonth(of.period);
  const past = of.day !== null || over;
  const working = effort.sellers
    .filter((seller) => sellerCalls(seller) > 0)
    .sort((a, b) => sellerCalls(b) - sellerCalls(a));
  // Nobody has called: one line, not a page of noughts.
  const quiet = both(effort, "attempted") === 0;
  // Performance has everyone, those without a call last; Growth who called.
  const cards = every
    ? [...working, ...effort.sellers.filter((seller) => !sellerCalls(seller))]
    : working;
  const minutes = effort.inbound.first_call_minutes;
  // What waits comes before what was done, as on a computer.
  const needs = over ? null : <Needs effort={effort} day={of.day} />;
  // How tall the first plate stands, so its outline waits as tall next time.
  const first = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (first.current) keepRoom("growthfirst", first.current.offsetHeight);
  });
  return (
    <>
      {/* One plate says how it stands now. Nobody has called: that line says
          it, and a dial without a hand has nothing to add. */}
      {quiet ? (
        <GrowthQuiet
          period={of.period}
          day={of.day}
          team={effort.team}
          needs={needs}
          plate={first}
        >
          {(yesterday, on) => <Funnel effort={yesterday} day={on} phone />}
        </GrowthQuiet>
      ) : (
        <>
          <div
            ref={first}
            className={`${look.plate} ${styles.first}`}
            data-dial={minutes === null ? undefined : ""}
          >
            {minutes === null ? (
              <p className={styles.noDial}>
                <Timer size={20} strokeWidth={1.75} aria-hidden="true" />
                {past
                  ? "No first call to a new lead"
                  : "No first call to a new lead yet"}
              </p>
            ) : (
              <SpeedDial minutes={minutes} past={past} />
            )}
            {needs}
          </div>
          <div className={look.plate}>
            <Funnel effort={effort} day={of.day} phone />
          </div>
        </>
      )}
      {came}
      {effort.team && cards.length ? (
        <>
          <section className={styles.block} aria-labelledby="growth-sellers">
            {sellersAction ? (
              <div className={styles.titled}>
                <h2 id="growth-sellers">Each seller</h2>
                {sellersAction}
              </div>
            ) : (
              <h2 id="growth-sellers">Each seller</h2>
            )}
            <SellerCards
              sellers={cards.map(together)}
              label="Each seller's calls"
              past={past}
              onOpen={(id) => {
                const seller = cards.find((item) => item.person_id === id);
                if (seller) onOpen(seller);
              }}
            />
          </section>
          <TalkBubbles sellers={working} />
        </>
      ) : null}
      {/* Calls by the hour are kept for today and yesterday only. */}
      {quiet || (rhythm.status === "ready" && !rhythm.slots.length) ? null : (
        <HourWave
          rhythm={rhythm}
          period={period}
          past={day !== null || isPastMonth(period)}
        />
      )}
      {quiet && !every ? null : (
        <SideGlass
          key={every ? "every" : "some"}
          effort={effort}
          open={every}
          past={past}
        />
      )}
    </>
  );
}

/* ---------- While the first numbers load ---------- */

/** The page's own parts, only the figures still to come: on a phone one under
 *  the other, on a computer on its first two cards. */
const WAIT = {
  speed: (
    <section className={styles.speed}>
      <svg viewBox="0 0 200 106" className={styles.dial}>
        <path className={styles.dialTrack} d={ARC} />
      </svg>
      <span className={styles.dialFoot}>
        <small>At once</small>
        <span>New lead to first call</span>
        <small>2 h+</small>
      </span>
    </section>
  ),
  needs: (
    <section className={`${styles.needs} ${desk.waitNeeds}`}>
      {[0, 1].map((cell) => (
        <span key={cell}>
          <i />
          <i />
        </span>
      ))}
    </section>
  ),
  funnel: (
    <section className={styles.funnel}>
      <div className={`${styles.stream} ${desk.waitStream}`}>
        <Water halves={[54, 32, 29, 14, 9, 7]} />
        {[0, 1, 2, 3, 4, 5].map((row) => (
          <span key={row}>
            <i />
            <i />
            <i />
          </span>
        ))}
      </div>
      <div className={`${styles.facts} ${desk.waitFacts}`}>
        <i />
        <i />
        <i />
      </div>
    </section>
  ),
};

export function GrowthPhoneWait() {
  return (
    <div className={`${desk.wait} ${desk.waitPhone}`} aria-hidden="true">
      <div className={`${look.plate} ${desk.waitFirst}`}>
        <span>
          <i />
        </span>
        <span>
          <i />
          <i />
        </span>
      </div>
      <div className={look.plate}>{WAIT.funnel}</div>
    </div>
  );
}

export function GrowthDeskWait() {
  return (
    <div className={`${desk.wait} ${desk.desk}`} aria-hidden="true">
      <div className={desk.card} data-at="speed">
        {WAIT.speed}
        {WAIT.needs}
      </div>
      <div className={desk.card} data-at="funnel">
        {WAIT.funnel}
      </div>
    </div>
  );
}

/** Growth on a computer: the same pictures on cards, side by side; each seller
 *  is a row there, all of them on screen at once. */
export function GrowthDesk({
  effort,
  period,
  of = period,
  came = null,
  outcomes,
  onOpen,
}: {
  effort: Effort;
  period: GrowthPeriod;
  /** What `effort` counts: still the last period while the chosen one is
   *  read. */
  of?: GrowthPeriod;
  /** By month: what became of the leads that came in. */
  came?: ReactNode;
  /** How sales are going, for the chosen period: whoever sees the team. */
  outcomes: ReactNode;
  onOpen: (seller: SellerEffort) => void;
}) {
  const rhythm = useRhythm(period, effort.team, "today");
  const working = effort.sellers.filter((seller) => sellerCalls(seller) > 0);
  const talked =
    working.filter((seller) => both(seller, "talk_seconds") > 0).length > 1;
  // Nobody has called: one line and yesterday, no empty cards.
  const quiet = both(effort, "attempted") === 0;
  const over = isPastMonth(of);
  // And no day to beat: a dial without a hand says what the line says. What
  // waits and the line stand side by side, as low as they are.
  const [alone, setAlone] = useState(false);
  const line = quiet && (of !== "1" || alone);
  const dial = !line || effort.inbound.first_call_minutes !== null;
  return (
    <div
      className={desk.desk}
      data-own={effort.team ? undefined : ""}
      data-quiet={quiet || undefined}
      data-line={line && !dial ? "" : undefined}
    >
      <div className={desk.card} data-at="speed">
        {dial ? (
          <SpeedDial minutes={effort.inbound.first_call_minutes} past={over} />
        ) : null}
        {over ? null : <Needs effort={effort} day={null} />}
      </div>
      <div className={desk.card} data-at="funnel">
        {quiet ? (
          <GrowthQuiet period={of} team={effort.team} onLine={setAlone}>
            {(yesterday, on) => <Funnel effort={yesterday} day={on} />}
          </GrowthQuiet>
        ) : (
          <Funnel effort={effort} day={null} />
        )}
      </div>
      {came ? (
        <div className={desk.card} data-at="came">
          {came}
        </div>
      ) : null}
      {effort.team && effort.sellers.length && !quiet ? (
        <div className={desk.card} data-at="sellers">
          <section className={styles.block} aria-labelledby="growth-sellers">
            <h2 id="growth-sellers">Each seller</h2>
            <SellerRows
              sellers={effort.sellers}
              past={over}
              recorded={of === "1"}
              face={(seller) => <Face seller={seller} />}
              onOpen={onOpen}
            />
          </section>
        </div>
      ) : null}
      {effort.team && talked ? (
        <div className={desk.card} data-at="talk">
          <TalkBubbles sellers={working} />
        </div>
      ) : null}
      {quiet || (rhythm.status === "ready" && !rhythm.slots.length) ? null : (
        <div className={desk.card} data-at="hours">
          <HourWave
            rhythm={rhythm}
            period={period}
            past={isPastMonth(period)}
          />
        </div>
      )}
      {quiet ? null : (
        <div className={desk.card} data-at="sides">
          <SideGlass effort={effort} past={over} />
        </div>
      )}
      {outcomes ? (
        <div className={desk.card} data-at="outcomes">
          {outcomes}
        </div>
      ) : null}
    </div>
  );
}
