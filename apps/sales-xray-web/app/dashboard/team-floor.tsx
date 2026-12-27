"use client";

/**
 * The team's Home (owner and Dipak, 31 Oct 2026): every figure Dipak's
 * handoff asks of an owner's Home, one lead type at a time, Inbound or Cold,
 * never mixed.
 *
 * - The side's leads: New leads (Inbound) or Unworked (Cold), Open leads,
 *   late follow-ups and leads with no owner, each the count of the exact list
 *   it opens.
 * - Today's calls on that side: tried, connected, not connected, talk time;
 *   then speed: first call (Inbound) or coverage (Cold), Open → Interested,
 *   leads reached, calls without a recording.
 * - Needs you now: what is waiting, worst first, each one tap into its list.
 * - Each seller's day (owners and admins only; sellers never see a ranking):
 *   tries, connects, talk time, the longest break (red when nobody set it)
 *   and the last call.
 *
 * On a phone one column, the figures in a slider; from 1024 px a full-width
 * grid: the work on the left, what needs you on the right.
 */

import { controlChoiceValue } from "../ui/kit";
import {
  AlarmClock,
  ArrowRight,
  BellRing,
  CalendarCheck,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Coffee,
  MicOff,
  Phone,
  PhoneMissed,
  PhoneOff,
  RefreshCw,
  Rocket,
  ThumbsUp,
  UserPlus,
  UserX,
  Users,
} from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
} from "react";

import { displayName } from "../display-name";
import { deskRequest, type LeadPage } from "../leads/leads-client";
import {
  readEffort,
  type Effort,
  type SellerEffort,
  type SideEffort,
} from "../performance/performance-client";
import { useDesk } from "../ui/desk";
import { haptic } from "../ui/haptics";
import { late } from "../ui/late";
import { Sheet } from "../ui/sheet";
import { SlideText } from "../report-library/call-parts";
import type { Side } from "../ui/side-selector";
import { FloorSides } from "./floor-sides";
import {
  SIDE_WORD,
  otherSide,
  sellerDay,
  sideParam,
  teamDay,
  type FloorSide,
} from "./home-side";
import { breakLength } from "./home-today";
import { Count, FigureCard, minutes, share, type More } from "./metric-pager";
import { leadsHref } from "./seller-home";
import { useDesktopUi } from "../shell/calm/desktop-ui";
import { OlderNotice } from "../shell/calm/older/older-notice";
import { shortCount } from "../performance/short-count";
import { NeedsNow, clearWords } from "./needs-now";
import { keepHome, useHomeBefore, useHomeKept, useHomeRead } from "./home-load";
import { dayName, indiaToday, shiftDay, useHomeDay } from "./home-day";
import { noteHomeQuiet } from "./home-shape";
import { COUNT_ONLY, LATE_LEADS } from "./overdue";
import { watchCarouselSwipe } from "../telemetry-controls";
import { ControlsRoom } from "./team-controls";
import styles from "./team-floor.module.css";
import { talkOrDash } from "./talk-time";
import { useWideHome } from "./wide-home";
import { look } from "../ui/one/one";

const everyHalfMinute = (onChange: () => void) => {
  const timer = window.setInterval(onChange, 30_000);
  return () => window.clearInterval(timer);
};
const WEEKDAY = new Intl.DateTimeFormat("en-IN", {
  weekday: "short",
  timeZone: "Asia/Kolkata",
});
const nowMinute = () => Math.floor(Date.now() / 60_000);
const noMinute = () => 0;

/** How fresh today's numbers are (critique 01): "just now" for a minute, then
 *  "4 min ago", then the time. It changes when the numbers are read again. */
function Freshness({ at }: { at: number | null }) {
  // What stands here from an earlier day says so, until today's is in.
  const before = useHomeBefore();
  if (before !== null)
    return (
      <span className={styles.updated} title={`From ${beforeWords(before)}`}>
        <RefreshCw
          className={styles.syncGlyph}
          size={14}
          strokeWidth={2}
          aria-hidden="true"
        />
        <span className={styles.updatedWord}>Updated </span>
        {beforeWords(before)}
      </span>
    );
  return at === null ? null : <Updated at={at} />;
}

/** "Yesterday, 6:40 pm", or "Fri, 6:40 pm" after a weekend. */
export function beforeWords(at: number): string {
  const day = indiaToday(new Date(at));
  const name =
    day === shiftDay(indiaToday(), -1) ? "Yesterday" : WEEKDAY.format(at);
  return `${name}, ${CLOCK.format(at)}`;
}

function Updated({ at }: { at: number }) {
  const minute = useSyncExternalStore(everyHalfMinute, nowMinute, noMinute);
  const ago = minute ? minute - Math.floor(at / 60_000) : null;
  const words =
    ago === null || ago >= 60
      ? CLOCK.format(at)
      : ago < 1
        ? "just now"
        : `${ago} min ago`;
  return (
    <span
      className={styles.updated}
      title={`Read at ${CLOCK.format(at)}`}
      data-young={(ago !== null && ago < 5) || undefined}
    >
      {/* Turns once when new numbers land (top bar v2, from v4). */}
      <RefreshCw
        key={at}
        className={styles.syncGlyph}
        size={14}
        strokeWidth={2}
        aria-hidden="true"
      />
      <span className={styles.updatedWord}>Updated </span>
      {words}
    </span>
  );
}

/** Today's figures from the Performance engine; the last good ones if a read
 *  fails; null until the first arrives. */
export function useEffort(day: string | null) {
  // Today keeps its own key, which other parts of Home share.
  return useHomeRead(day ? `effort:1:${day}` : "effort:1", (signal) =>
    readEffort(1, signal, false, day ?? undefined),
  );
}

/** The stages the New and Open leads cards open, found by meaning on the server (the
 *  desk's new_key and open_key); null where the organisation's stages have none. An
 *  organisation on older stages has no "open_leads" (phone personas, 31 Oct 2026). */
export type StageKeys = { newKey: string | null; openKey: string | null };

type SideCounts = {
  fresh: number | null;
  open: number | null;
  unowned: number;
  late: number;
};

/** The lead counts of the type shown, each the total of the very list its card
 *  opens, late follow-ups too, on a phone as on a computer (22 Dec 2026: the
 *  two gave different overdue counts); none until the stage keys are known, and
 *  none for a stage the organisation lacks. */
export function useSideCounts(
  side: FloorSide,
  stages: StageKeys | undefined,
  freshOnly: boolean,
) {
  const which = stages
    ? `${stages.newKey ?? "-"}:${stages.openKey ?? "-"}`
    : "wait";
  return useHomeRead<SideCounts | null>(
    `counts:${side}:${which}${freshOnly ? ":fresh" : ""}`,
    async (signal) => {
      if (!stages) return null;
      const total = (query: string) =>
        deskRequest<LeadPage>(`/leads?${query}${freshOnly ? "&fresh=1" : ""}`, {
          signal,
        }).then((page) => page.total);
      const step = (key: string) => encodeURIComponent(key);
      const only = sideParam(side);
      const [fresh, open, unowned, late] = await Promise.all([
        stages.newKey
          ? // A first call is promised to an enquiry: with both types shown,
            // New leads are Inbound's; Cold's own are its Unworked.
            total(
              `scope=team&side=${side === "cold" ? "cold" : "inbound"}&view=to_call&step=${step(stages.newKey)}`,
            )
          : null,
        stages.openKey
          ? total(`scope=team${only}&view=all&step=${step(stages.openKey)}`)
          : null,
        total(`scope=unassigned${only}`),
        total(`scope=team${only}${LATE_LEADS}&offset=${COUNT_ONLY}`),
      ]);
      return { fresh, open, unowned, late };
    },
  );
}

/** A number keeps its place in a circle and beside its name: whole to 9,999,
 *  then "45K" and "1.3 L", as on Performance. */
const count = (value: number | undefined | null) =>
  value === undefined || value === null ? null : shortCount(value);

/** Said always: without one, Leads opens on the person's usual side. */
const listSide = (side: FloorSide) => `&side=${side}`;

const LATE = (side: FloorSide) => `/leads?tab=all&due=late${listSide(side)}`;

/** The calls of the day shown on the lead type shown: Calls lists both when none
 *  is named. Its address knows today and yesterday; an older day has no list. */
function callsOf(
  side: FloorSide,
  past: string | null,
  outcome?: string,
): string | null {
  const day = !past
    ? "today"
    : past === shiftDay(indiaToday(), -1)
      ? "yesterday"
      : null;
  return day
    ? `/analysis/calls?day=${day}&team=1${sideParam(side)}${outcome ? `&outcome=${outcome}` : ""}`
    : null;
}

/** An unexplained gap of an hour or more: red. */
const isLongGap = (gap: SellerEffort["breaks"][number]) =>
  !gap.planned && gap.minutes >= 60;
const longGap = (seller: SellerEffort) => seller.breaks.some(isLongGap);

export type Need = {
  key: string;
  count: number;
  label: string;
  href: string;
  /** The count's colour by meaning (design-research piece 07): missed calls
   *  rose; late, no owner and breaks orange; waiting sky; recordings neutral. */
  tone: "emerald" | "orange" | "rose" | "violet" | "sky" | "slate";
  /** A second line, where the alert counts something other than the side shown. */
  note?: string;
};

/** What is waiting on the owner, worst first; only what is above zero. */
export function needs(
  side: FloorSide,
  counts: SideCounts | null,
  effort: Effort | null,
  stages: StageKeys | undefined,
  past: string | null,
): Need[] {
  const day = teamDay(effort, side);
  const unrecorded = callsOf(side, past, "no_recording");
  // Most urgent first (design-research piece 07): a customer who called and
  // wasn't called back, then promises already late, then new leads waiting.
  const list: Need[] = [
    side !== "cold" && effort
      ? {
          key: "missed",
          count: effort.inbound.not_called_back,
          label: "Missed calls not called back",
          tone: "rose",
          // The missed calls themselves where Calls has that day's list; To Call
          // holds every lead that is due, and showed its own larger count.
          href:
            callsOf("inbound", past, "missed") ??
            leadsHref("inbound", { view: "to_call" }),
        }
      : null,
    counts
      ? {
          key: "late",
          count: counts.late,
          label: "Overdue follow-ups",
          tone: "orange",
          href: LATE(side),
        }
      : null,
    side !== "cold" && counts?.fresh != null && stages?.newKey
      ? {
          key: "fresh",
          count: counts.fresh,
          label: "New leads waiting for a first call",
          tone: "sky",
          href: leadsHref("inbound", { view: "to_call", step: stages.newKey }),
        }
      : null,
    counts
      ? {
          key: "unowned",
          count: counts.unowned,
          label: "Leads with no owner",
          tone: "orange",
          href: `/leads?tab=all&stage=open&who=unassigned${listSide(side)}`,
        }
      : null,
    effort
      ? {
          key: "gaps",
          count: effort.sellers.filter(longGap).length,
          label: "Sellers with a 1h+ break",
          note: "Unexplained · All lead types",
          tone: "orange",
          href: "/growth",
        }
      : null,
    effort && unrecorded
      ? {
          key: "recordings",
          // The side shown's own (owner, 4 Nov 2026, #174 #175: Inbound said 0
          // tried beside 11 without a recording, all on Cold); an older
          // server's total otherwise.
          count: day?.missing_recordings ?? effort.missing_recordings,
          label: "Calls missing a recording",
          tone: "slate",
          // The very calls it counts, as Growth opens them.
          href: unrecorded,
        }
      : null,
  ].filter((need): need is Need => !!need && need.count > 0);
  return list;
}

function pages(
  side: FloorSide,
  counts: SideCounts | null,
  day: SideEffort | null,
  stages: StageKeys | undefined,
  past: string | null,
): { leads: More[]; calls: More[]; speed: More[] } {
  const cold = side === "cold";
  const when = past ? "that day" : "today";
  // Calls whose outcome the phone never told us are neither connected nor
  // not; each number opens the calls it counts (owner and Dipak, 2 Nov 2026).
  const unknown = day?.unknown ?? 0;
  const list = (outcome?: string) => callsOf(side, past, outcome) ?? undefined;
  // A card whose stage the organisation doesn't have is left out, never "0".
  const has = (key: string | null | undefined) => !stages || !!key;
  return {
    leads: [
      ...(has(stages?.newKey)
        ? [
            {
              key: "new",
              label: cold ? "Unworked" : "New leads",
              value: count(counts?.fresh),
              red: (counts?.fresh ?? 0) > 0,
              href: leadsHref(cold ? "cold" : "inbound", {
                view: "to_call",
                step: stages?.newKey ?? "new",
              }),
              help: cold
                ? "Cold leads nobody has called yet"
                : "Enquiries waiting for their first call",
            },
          ]
        : []),
      ...(has(stages?.openKey)
        ? [
            {
              key: "open",
              label: "Open leads",
              value: count(counts?.open),
              href: leadsHref(side, {
                view: "all",
                step: stages?.openKey ?? "open_leads",
              }),
              help: "Leads called and still in discussion",
            },
          ]
        : []),
      {
        key: "late",
        label: "Follow-ups late",
        value: count(counts?.late),
        red: (counts?.late ?? 0) > 0,
        href: LATE(side),
        help: "Follow-ups past their time",
      },
      {
        key: "unowned",
        label: "No owner",
        value: count(counts?.unowned),
        red: (counts?.unowned ?? 0) > 0,
        href: `/leads?tab=all&stage=open&who=unassigned${listSide(side)}`,
        help: "Leads no seller has been given",
      },
    ],
    calls: [
      {
        key: "tried",
        label: "Tried",
        value: count(day?.attempted),
        href: list(),
        help: `Calls made ${when}`,
      },
      unknown && day
        ? {
            key: "known",
            label: "Outcome known",
            value: shortCount(day.attempted - unknown),
            note: `${day.connected} connected · ${day.attempted - unknown - day.connected} not`,
            href: list("known"),
            help: `Calls whose outcome the phone told us ${when}, and how many connected`,
          }
        : {
            key: "connected",
            label: "Connected",
            value: count(day?.connected),
            note:
              day && day.attempted
                ? share(day.connected, day.attempted)
                : undefined,
            href: list("connected"),
            help: `Calls answered ${when}, and their share of the calls made`,
          },
      {
        key: "not_connected",
        label: "Not connected",
        value: day ? shortCount(day.attempted - day.connected - unknown) : null,
        href: list("not_connected"),
        help: `Calls nobody answered ${when}`,
      },
      {
        key: "talk",
        label: "Talk time",
        value: day
          ? talkOrDash(day.talk_seconds, day.talk_estimated_seconds, minutes)
          : null,
        href: list("connected"),
        help: `Time spent on answered calls ${when}`,
      },
    ],
    speed: [
      cold
        ? {
            key: "coverage",
            label: "Coverage",
            value: day ? share(day.leads_attempted, day.eligible) : null,
            help: "Of the leads open or called today, the share called at least once",
          }
        : {
            key: "first_call",
            label: "First call in",
            value: day
              ? day.first_call_minutes === null
                ? "–"
                : `${day.first_call_minutes} min`
              : null,
            help: "Typical minutes from an enquiry arriving to its first call",
          },
      {
        key: "interested",
        label: "Open → Interested",
        value: day ? share(day.worked_interested, day.leads_attempted) : null,
        help: "Of the leads called today, the share moved to Interested or Won",
      },
      {
        key: "reached",
        label: "Leads reached",
        value: count(day?.reached),
        help: "Different leads spoken to today",
      },
      {
        key: "meetings",
        label: "Meetings",
        value: count(day?.meetings),
        help: "Leads given a meeting today",
      },
    ],
  };
}

const CLOCK = new Intl.DateTimeFormat("en-IN", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "Asia/Kolkata",
});

/** Talk time in the sellers' table, compact so it never breaks over two lines at
 *  363 px: "7m", "1h 11m" (the owner's OnePlus, 15 Nov 2026). */
export function talkShort(seconds: number): string {
  const all = Math.round(seconds / 60);
  return all < 60 ? `${all}m` : `${Math.floor(all / 60)}h ${all % 60}m`;
}

/** How many working sellers Home lists; the rest are a tap away (piece 03). */
const SELLERS_ON_HOME = 5;
// Sellers not started yet: the faces on their one row.
const IDLE_FACES = 4;

function longCallGap(seller: SellerEffort) {
  return worked(seller) ? seller.breaks.find(isLongGap) : undefined;
}

/** One seller's card (owner's pick B, live bench 11 Dec 2026): face, name and
 *  their last call or a long gap on top, then Tried, Connected and Talk time in
 *  three equal columns. A zero is muted, never faded as if switched off. */
function SellerRow({
  seller,
  side,
  me,
  tone,
  deck = false,
  past = false,
  onOpen,
}: {
  seller: SellerEffort;
  side: FloorSide;
  me: string | null;
  tone: number | undefined;
  /** In the swipe deck: one big card with the seller's connect ring. */
  deck?: boolean;
  /** A day that is over: no calls then, not "yet". */
  past?: boolean;
  /** On Growth: opens this seller's day here instead of going there. */
  onOpen?: () => void;
}) {
  // The deck's card in one row on top is a phone's (owner, 18 Dec 2026); a
  // computer keeps the card it has.
  const phoneCard = !useDesk() && deck;
  const day = sellerDay(seller, side);
  const other: Side = side === "cold" ? "inbound" : "cold";
  const lastAt =
    day.attempted && seller.last_call_at
      ? CLOCK.format(new Date(seller.last_call_at))
      : null;
  const recent = lastAt
    ? `Last call ${lastAt}`
    : side !== "all" && seller[other].attempted
      ? `${seller[other].attempted} on ${SIDE_WORD[other]}`
      : past
        ? "No calls"
        : "No calls yet";
  // A gap is time between calls inside the working day: worth a chip only when
  // it was an hour or more and not a set break.
  const unplanned = longCallGap(seller);
  const gap =
    unplanned && day.attempted
      ? `Longest gap ${breakLength(unplanned.minutes)}`
      : null;
  const name = seller.person_id === me ? "You" : seller.name;
  const meta = (
    <span className={styles.sellerMeta}>
      {lastAt ? (
        <small aria-label={recent} title={recent}>
          <Phone size={12} strokeWidth={2.4} aria-hidden="true" />
          {lastAt}
        </small>
      ) : (
        <small>{recent}</small>
      )}
      {gap ? (
        <span className={styles.sellerStatus} data-gap="">
          {phoneCard ? (
            <>
              <span className={styles.quietTitle}>Longest </span>
              {gap.replace("Longest gap", "gap")}
            </>
          ) : (
            gap
          )}
        </span>
      ) : null}
    </span>
  );
  return (
    <li>
      <Link
        data-sx-feature="home_team_floor_growth_open"
        className={`${styles.sellerRow} ${styles.previewSeller}`}
        href="/growth"
        aria-haspopup={onOpen ? "dialog" : undefined}
        onClick={
          onOpen
            ? (event) => {
                event.preventDefault();
                onOpen();
              }
            : undefined
        }
      >
        <span className={styles.sellerPreviewTop}>
          <span className={styles.rowWho}>
            {deck ? (
              <SellerRing day={day}>
                <Face seller={seller} tone={tone} />
              </SellerRing>
            ) : (
              <span className={styles.rowFace} aria-hidden="true">
                <Face seller={seller} tone={tone} />
              </span>
            )}
            <span className={styles.previewName}>
              <strong>
                {phoneCard ? (
                  <SlideText>{displayName(name)}</SlideText>
                ) : (
                  displayName(name)
                )}
              </strong>
              {phoneCard ? meta : null}
            </span>
          </span>
          {/* What the calls led to, at the card's right end (owner, 18 Dec
              2026: "so much space on the right is empty"). */}
          {phoneCard ? (
            <span className={styles.sellerWins}>
              <span data-zero={!day.interested || undefined}>
                <ThumbsUp size={17} strokeWidth={2} aria-hidden="true" />
                <b>{day.interested}</b>
                <small className={styles.quietTitle}>Interested</small>
              </span>
              <span data-zero={!day.meetings || undefined}>
                <CalendarCheck size={17} strokeWidth={2} aria-hidden="true" />
                <b>{day.meetings}</b>
                <small className={styles.quietTitle}>Meetings</small>
              </span>
            </span>
          ) : null}
        </span>
        {/* Last call and the long gap share one line above the counts, so the
            face and name keep their room (owner, live bench, 11 Dec 2026). */}
        {phoneCard ? null : meta}
        <span className={styles.sellerCardStats}>
          <span data-zero={!day.attempted || undefined}>
            <b>{day.attempted}</b>
            <small>Tried</small>
          </span>
          <span data-zero={!day.connected || undefined}>
            <b>
              {day.connected}
              {deck && day.attempted ? (
                <em> · {Math.round((day.connected / day.attempted) * 100)}%</em>
              ) : null}
            </b>
            <small>Connected</small>
          </span>
          <span data-zero={!day.talk_seconds || undefined}>
            <b>{minutes(day.talk_seconds)}</b>
            <small>Talk time</small>
          </span>
        </span>
      </Link>
    </li>
  );
}

function Sellers({
  effort,
  side,
  me,
  chosenDay = null,
  manages = false,
  top = null,
  end = null,
}: {
  /** On a phone: the rows before and after who has not started, on one plate. */
  top?: ReactNode;
  end?: ReactNode;
  /** May invite people (a Viewer sees no invite link; bug review, 12 Dec 2026). */
  manages?: boolean;
  effort: Effort | null;
  side: FloorSide;
  /** The viewer: their own row reads You. */
  me: string | null;
  /** A chosen past day: the day's own numbers, no Updated time. */
  chosenDay?: string | null;
}) {
  // The sellers with no calls on this side: one row until opened.
  const [idleOpen, setIdleOpen] = useState(false);
  const idleListId = useId();
  const plate = Boolean(top || end);
  const rows = (idle: ReactNode) => (
    <div className={`${look.plate} ${styles.teamPlate}`}>
      <ul className={look.rows}>
        {top ? <li>{top}</li> : null}
        {idle ? <li>{idle}</li> : null}
        {end}
      </ul>
    </div>
  );
  if (!effort)
    return (
      <>
        <div className={styles.loading} aria-busy="true" />
        {plate ? rows(null) : null}
      </>
    );
  const sellers = [...effort.sellers].sort(
    (a, b) => sellerDay(b, side).attempted - sellerDay(a, side).attempted,
  );
  // No one here yet: say who shows here and offer the one way to fix it
  // (owner, live bench, 11 Dec 2026: "needs a call to action, an easy way
  // to add a seller"). Team opens with its invite form (?invite=1).
  if (!sellers.length) {
    const invite = (
      <div className={styles.noSellers}>
        <span className={styles.noSellersArt} aria-hidden="true">
          <UserPlus size={22} strokeWidth={2.2} />
        </span>
        <span className={styles.noSellersWords}>
          <b>
            {side === "all"
              ? "No sellers yet"
              : `No sellers on ${SIDE_WORD[side]} yet`}
          </b>
          <small>
            {manages ? "Invite your team: each" : "Each"} seller&rsquo;s calls,
            talk time and follow-ups show here.
          </small>
        </span>
        {manages ? (
          <Link
            data-sx-feature="home_team_floor_invite_a_seller"
            className={styles.noSellersGo}
            href="/settings/team?invite=1"
          >
            <UserPlus size={16} strokeWidth={2.4} aria-hidden="true" />
            Invite a seller
          </Link>
        ) : null}
      </div>
    );
    return plate ? (
      <>
        {invite}
        {rows(null)}
      </>
    ) : (
      invite
    );
  }
  const tones = faceTones(sellers);
  const sideName = SIDE_WORD[side];
  const working = sellers.filter(
    (seller) => sellerDay(seller, side).attempted > 0,
  );
  const idle = sellers.filter((seller) => !sellerDay(seller, side).attempted);
  const shown = working.slice(0, SELLERS_ON_HOME);
  // The viewer always sees their own card among the five.
  const viewer = working.find((seller) => seller.person_id === me);
  if (viewer && !shown.includes(viewer)) shown[shown.length - 1] = viewer;
  const notStarted = idle.length ? (
    <section className={styles.notStarted} aria-label="Not started">
      {/* One row: their faces and how many; who they are is a tap away
                (22 Dec 2026: three tall rows for people with no calls). */}
      <button
        data-sx-feature="home_team_floor_idle_open"
        type="button"
        className={styles.notStartedHead}
        aria-expanded={idleOpen}
        aria-controls={idleListId}
        onClick={() => setIdleOpen((open) => !open)}
      >
        <span className={styles.notStartedFaces} aria-hidden="true">
          {idle.slice(0, IDLE_FACES).map((seller) => (
            <span key={seller.person_id} className={styles.rowFace}>
              <Face seller={seller} tone={tones.get(seller.person_id)} />
            </span>
          ))}
        </span>
        <span>
          <b>{idle.length}</b> not started
          {side === "all" ? "" : ` on ${sideName}`}
        </span>
        <ChevronDown size={18} strokeWidth={2.25} aria-hidden="true" />
        <span className={styles.notStartedMark} aria-hidden="true">
          <PhoneOff size={20} strokeWidth={1.75} />
        </span>
      </button>
      <ul id={idleListId} hidden={!idleOpen}>
        {(idleOpen ? idle : []).map((seller) => {
          const elsewhereCalls =
            side === "all"
              ? 0
              : seller[side === "cold" ? "inbound" : "cold"].attempted;
          const late = seller.tasks_late;
          return (
            <li key={seller.person_id}>
              <span className={styles.rowFace} aria-hidden="true">
                <Face seller={seller} tone={tones.get(seller.person_id)} />
              </span>
              <span className={styles.notStartedWho}>
                <strong>
                  <SlideText>
                    {seller.person_id === me ? "You" : displayName(seller.name)}
                  </SlideText>
                </strong>
                {elsewhereCalls || late ? (
                  <small>
                    {elsewhereCalls
                      ? `${elsewhereCalls} ${elsewhereCalls === 1 ? "call" : "calls"} on ${side === "cold" ? "Inbound" : "Cold"}`
                      : null}
                    {/* Late tasks as a small chip of their own that never
                              breaks mid-word (owner, live bench, 11 Dec 2026). */}
                    {late ? (
                      <em title={`${late} task${late === 1 ? "" : "s"} late`}>
                        <AlarmClock
                          size={12}
                          strokeWidth={2.4}
                          aria-hidden="true"
                        />
                        {late} late
                      </em>
                    ) : null}
                  </small>
                ) : null}
              </span>
              <Link
                data-sx-feature="home_team_floor_leads"
                className={styles.notStartedGo}
                href={leadsHref(side, {
                  tab: "all",
                  seller: seller.person_id,
                })}
                aria-label={`${displayName(seller.name)}'s ${side === "all" ? "" : `${sideName} `}leads`}
              >
                Leads
                <ChevronRight size={16} strokeWidth={2.25} aria-hidden="true" />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  ) : null;
  return (
    <>
      <div className={styles.sellerTable}>
        {shown.length ? (
          <SellerDeck
            label={
              chosenDay
                ? `Each seller · ${dayName(chosenDay)}`
                : "Each seller today"
            }
            people={shown.map((seller) => ({
              key: seller.person_id,
              name: seller.person_id === me ? "You" : displayName(seller.name),
              calls: sellerDay(seller, side).attempted,
              connected: sellerDay(seller, side).connected,
            }))}
            team={working.reduce(
              (sum, seller) => ({
                calls: sum.calls + sellerDay(seller, side).attempted,
                connected: sum.connected + sellerDay(seller, side).connected,
              }),
              { calls: 0, connected: 0 },
            )}
            ranks={working.map((seller) => seller.person_id)}
          >
            {shown.map((seller) => (
              <SellerRow
                key={seller.person_id}
                seller={seller}
                side={side}
                me={me}
                tone={tones.get(seller.person_id)}
                deck
              />
            ))}
          </SellerDeck>
        ) : null}
        {plate ? null : notStarted}
        {working.length > SELLERS_ON_HOME ? (
          <Link
            data-sx-feature="home_team_floor_view_all_sellers"
            className={styles.viewAll}
            href="/growth"
          >
            View all {sellers.length} sellers
            <ChevronRight size={16} strokeWidth={2.25} aria-hidden="true" />
          </Link>
        ) : null}
      </div>
      {plate ? rows(notStarted) : null}
    </>
  );
}

/** Home's seller cards for Growth's period, both lead types together (owner,
 *  18 Dec 2026: "why not keep each seller's card as it is on Home?"). */
export function SellerCards({
  sellers,
  label,
  past = false,
  onOpen,
}: {
  /** Sellers with calls, most first, their calls summed under `inbound`. */
  sellers: readonly SellerEffort[];
  label: string;
  /** The day shown is over, so a seller without calls had none. */
  past?: boolean;
  onOpen: (personId: string) => void;
}) {
  const tones = faceTones([...sellers]);
  return (
    <div className={styles.sellers} data-look="b" data-side="inbound">
      <SellerDeck
        label={label}
        people={sellers.map((seller) => ({
          key: seller.person_id,
          name: displayName(seller.name),
          calls: seller.inbound.attempted,
          connected: seller.inbound.connected,
        }))}
        team={sellers.reduce(
          (sum, seller) => ({
            calls: sum.calls + seller.inbound.attempted,
            connected: sum.connected + seller.inbound.connected,
          }),
          { calls: 0, connected: 0 },
        )}
        ranks={sellers.map((seller) => seller.person_id)}
      >
        {sellers.map((seller) => (
          <SellerRow
            key={seller.person_id}
            seller={seller}
            side="inbound"
            me={null}
            tone={tones.get(seller.person_id)}
            deck
            past={past}
            onOpen={() => onOpen(seller.person_id)}
          />
        ))}
      </SellerDeck>
    </div>
  );
}

/** A seller's face inside their connect ring (owner, live bench, 11 Dec
 *  2026): the green arc is the share of tried calls that connected, the same
 *  rate the Connected count beside it gives in words. */
function SellerRing({
  day,
  children,
}: {
  day: SellerEffort[Side];
  children: ReactNode;
}) {
  const rate = day.attempted ? day.connected / day.attempted : 0;
  return (
    <span className={styles.sellerRing} aria-hidden="true">
      <svg viewBox="0 0 120 120">
        <circle className={styles.ringTrack} cx="60" cy="60" r="55" />
        <circle
          className={styles.ringDone}
          cx="60"
          cy="60"
          r="55"
          style={
            {
              "--ring-full": FACE_RING,
              "--ring-off": FACE_RING * (1 - rate),
            } as CSSProperties
          }
        />
      </svg>
      <span className={styles.ringFace}>{children}</span>
    </span>
  );
}

const FACE_RING = 2 * Math.PI * 55;

/**
 * Each seller today as a deck (owner, live bench, 11 Dec 2026): one seller's
 * day per card, swiped sideways; the card nearest the middle is the one on,
 * the phone ticks once as a new card lands, only for a swipe the person made
 * on the deck (never while the page scrolls past it). The faces under it are
 * a dock that follows the swipe and moves to a card when tapped. The first
 * time the deck comes into view it nudges once, to show there is more.
 */
function SellerDeck({
  label,
  people,
  team,
  ranks,
  children,
}: {
  label: string;
  /** Each card's seller, in order, with their calls on this side. */
  people: readonly {
    key: string;
    name: string;
    calls: number;
    connected: number;
  }[];
  /** The whole team's calls on this side, to compare the card with. */
  team: { calls: number; connected: number };
  /** Every seller with calls, most calls first: the card's rank. */
  ranks: readonly string[];
  children: ReactNode;
}) {
  const track = useRef<HTMLUListElement>(null);
  const touched = useRef(false);
  const [active, setActive] = useState(0);
  // The deck's sellers, by who they are: a refresh that reorders them, or
  // the other side's cards, marks the middle card again (bug review, 12 Dec
  // 2026: every card stayed dimmed after Inbound | Cold).
  const who = people.map((person) => person.key).join("|");
  useEffect(() => {
    const list = track.current;
    if (!list) return;
    let frame = 0;
    let rest = 0;
    let current = -1;
    const nearest = () => {
      const cards = [...list.children] as HTMLElement[];
      const middle = list.scrollLeft + list.clientWidth / 2;
      let best = 0;
      let distance = Infinity;
      cards.forEach((card, index) => {
        const away = Math.abs(card.offsetLeft + card.offsetWidth / 2 - middle);
        if (away < distance) {
          distance = away;
          best = index;
        }
      });
      return best;
    };
    const pick = () => {
      frame = 0;
      const best = nearest();
      if (best === current) return;
      [...list.children].forEach((card, index) =>
        card.toggleAttribute("data-on", index === best),
      );
      if (current !== -1 && touched.current) haptic("tap");
      current = best;
      setActive(best);
    };
    const onScroll = () => {
      frame ||= window.requestAnimationFrame(pick);
    };
    const touch = () => {
      touched.current = true;
      window.clearTimeout(rest);
    };
    const settle = () => {
      window.clearTimeout(rest);
      rest = window.setTimeout(() => (touched.current = false), 400);
    };
    // With the next frame: read here, it laid Home out once more by itself.
    onScroll();
    const stopSwipe = watchCarouselSwipe(
      list,
      "home_sellers_card_swipe",
      nearest,
    );
    list.addEventListener("scroll", onScroll, { passive: true });
    list.addEventListener("pointerdown", touch, { passive: true });
    list.addEventListener("touchstart", touch, { passive: true });
    list.addEventListener("scrollend", settle);
    list.addEventListener("touchend", settle, { passive: true });
    // The first time the deck is in view this visit: one small nudge.
    let nudge: IntersectionObserver | null = null;
    let back = 0;
    const still = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (!still && people.length > 1 && !sessionStorage.getItem(NUDGED)) {
      nudge = new IntersectionObserver(
        ([entry]) => {
          if (!entry?.isIntersecting) return;
          nudge?.disconnect();
          sessionStorage.setItem(NUDGED, "1");
          list.scrollBy({ left: 64, behavior: "smooth" });
          back = window.setTimeout(
            () => list.scrollTo({ left: 0, behavior: "smooth" }),
            520,
          );
        },
        { threshold: 0.8 },
      );
      nudge.observe(list);
    }
    return () => {
      stopSwipe();
      window.cancelAnimationFrame(frame);
      window.clearTimeout(rest);
      window.clearTimeout(back);
      nudge?.disconnect();
      list.removeEventListener("scroll", onScroll);
      list.removeEventListener("pointerdown", touch);
      list.removeEventListener("touchstart", touch);
      list.removeEventListener("scrollend", settle);
      list.removeEventListener("touchend", settle);
    };
  }, [who, people.length]);
  const go = (index: number) => {
    const list = track.current;
    const card = list?.children[index] as HTMLElement | undefined;
    if (!list || !card) return;
    list.scrollTo({
      left: card.offsetLeft + card.offsetWidth / 2 - list.clientWidth / 2,
      behavior: "smooth",
    });
  };
  return (
    <div className={styles.deck}>
      <ul
        ref={track}
        className={`${styles.sellerRows} ${styles.deckTrack}`}
        aria-label={label}
      >
        {children}
      </ul>
      {people.length ? (
        <DeckInfo
          person={people[active] ?? people[0]!}
          rank={ranks.indexOf((people[active] ?? people[0]!).key) + 1}
          of={ranks.length}
          team={team}
          onStep={
            people.length > 1
              ? (step) => {
                  const next = Math.min(
                    people.length - 1,
                    Math.max(0, active + step),
                  );
                  if (next === active) return;
                  haptic("tap");
                  go(next);
                }
              : null
          }
          atStart={active === 0}
          atEnd={active === people.length - 1}
        />
      ) : null}
    </div>
  );
}

const NUDGED = "sx.seller-deck-nudged";

const ORDINAL = new Intl.PluralRules("en-IN", { type: "ordinal" });
const SUFFIX: Record<string, string> = {
  one: "st",
  two: "nd",
  few: "rd",
  other: "th",
};

/**
 * Under the deck (owner, live bench, 11 Dec 2026: the faces were not needed):
 * how the seller on the card stands in the team, and a step either way for
 * those who would rather tap than swipe.
 */
function DeckInfo({
  person,
  rank,
  of,
  team,
  onStep,
  atStart,
  atEnd,
}: {
  person: { name: string; calls: number; connected: number };
  rank: number;
  of: number;
  team: { calls: number; connected: number };
  onStep: ((step: number) => void) | null;
  atStart: boolean;
  atEnd: boolean;
}) {
  const rate = person.calls
    ? Math.round((person.connected / person.calls) * 100)
    : 0;
  const teamRate = team.calls
    ? Math.round((team.connected / team.calls) * 100)
    : 0;
  // A phone colours a real gap only: 28 % beside the team's 29 is no alarm.
  const wide = useWideHome();
  const tone =
    rate >= teamRate
      ? "up"
      : wide || teamRate - rate >= 10
        ? "down"
        : undefined;
  const place =
    rank === 1
      ? "Most calls"
      : `${rank}${SUFFIX[ORDINAL.select(rank)] ?? "th"} in calls`;
  return (
    <div className={styles.deckInfo}>
      {onStep ? (
        <button
          data-sx-feature="home_team_floor_previous_seller"
          type="button"
          aria-label="Previous seller"
          disabled={atStart}
          onClick={() => onStep(-1)}
        >
          <ChevronLeft size={18} strokeWidth={2.25} aria-hidden="true" />
        </button>
      ) : null}
      <p aria-live="polite">
        <strong>
          {place}
          {of > 1 && rank > 1 ? ` of ${of}` : ""}
        </strong>
        <span data-tone={tone}>{rate}% picked up</span>
        <small>team {teamRate}%</small>
      </p>
      {onStep ? (
        <button
          data-sx-feature="home_team_floor_next_seller"
          type="button"
          aria-label="Next seller"
          disabled={atEnd}
          onClick={() => onStep(1)}
        >
          <ChevronRight size={18} strokeWidth={2.25} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

const RING = 2 * Math.PI * 52;

/** Each seller's own colour on the floor: their place in the team by id, so no two of up
 *  to eight share one and a person keeps theirs every day (owner on the Note 8, 14 Nov 2026:
 *  "make the AJ, AC, DV... more colorful"). */
const FACE_TONES = 5;
export const faceTones = (sellers: SellerEffort[]) =>
  new Map(
    sellers
      .map((seller) => seller.person_id)
      .sort()
      .map((id, index) => [id, index % FACE_TONES] as const),
  );

/** When nobody has called on the side shown but the team has on the other,
 *  where today's calls are (owner, 4 Nov 2026, #174 #175: "Swamini called and
 *  this panel says zero"; all her calls were on Cold). */
export function elsewhere(side: FloorSide, effort: Effort | null): string {
  if (side === "all") return "";
  const other: Side = side === "cold" ? "inbound" : "cold";
  const here = effort?.[side]?.attempted ?? 0;
  const there = effort?.[other]?.attempted ?? 0;
  if (here || !there) return "";
  return ` · ${there} tried on ${other === "cold" ? "Cold" : "Inbound"}`;
}

/** The line under the hero's ring when the side shown has no calls: where the
 *  team's calls are when the other side has them, else that there are none
 *  (owner, #174 #175, 4 Nov 2026: "Swamini called and this panel says zero";
 *  the hint had dropped out of the hero in the 15 Nov redesign). */
export function noCallsNote(
  side: FloorSide,
  effort: Effort | null,
  past: boolean,
): string {
  const away = elsewhere(side, effort).replace(/^ · /, "");
  return away || (past ? "No calls that day" : "No calls yet today");
}

/** The ring's own short word when the side shown has no calls: one line inside
 *  the ring ("35 on Cold", "No calls"); the full words go under the ring
 *  (noCallsNote). Bugs 239 and 244 (owner, 21 Nov 2026): the long line wrapped
 *  out of the ring on a 363 px phone with large text. */
export function noCallsRingWord(
  side: FloorSide,
  effort: Effort | null,
): string {
  if (side === "all") return "No calls";
  const other: Side = side === "cold" ? "inbound" : "cold";
  const here = effort?.[side]?.attempted ?? 0;
  const there = effort?.[other]?.attempted ?? 0;
  return !here && there
    ? `${there} on ${other === "cold" ? "Cold" : "Inbound"}`
    : "No calls";
}

/** One clock for the ring's middle and its name, so they turn together:
 *  "a" (connected) then "b" (picked up), every 3.5 s; still when motion is
 *  reduced or there is nothing to turn to. */
function useRingTurn(on: boolean): "a" | "b" {
  const [face, setFace] = useState<"a" | "b">("a");
  useEffect(() => {
    if (!on) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible")
        setFace((was) => (was === "a" ? "b" : "a"));
    }, 3500);
    return () => window.clearInterval(timer);
  }, [on]);
  return on ? face : "a";
}

/**
 * The team's numbers as a deck of panels (owner, live bench, 11 Dec 2026):
 * swipe sideways, each settles with a tick. Every panel has the one height, the
 * tallest's, so nothing under the deck moves when it turns (owner, live bench,
 * 18 Dec 2026: "the layout below gets pushed"). It never turns by itself; left alone on its first panel for
 * a while, it nudges, like a game asking for a swipe, now and then (at most six
 * times a visit), until someone swipes.
 */
function TopDeck({
  label,
  panels,
  aside = null,
}: {
  label: string;
  /** Beside the dots: when the numbers were read. */
  aside?: ReactNode;
  panels: readonly { key: string; label: string; content: ReactNode }[];
}) {
  const track = useRef<HTMLUListElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const touched = useRef(false);
  const [active, setActive] = useState(0);
  // The New layout on a computer lays the panels side by side (desktop
  // bench, 12 Dec 2026): every panel is live, none is behind another.
  const flat = useDesktopUi();
  useEffect(() => {
    const list = track.current;
    const deck = shell.current;
    if (!list || !deck) return;
    // Side by side nothing swipes or nudges.
    if (flat) return;
    let frame = 0;
    let rest = 0;
    let idle = 0;
    let hintOff = 0;
    let current = -1;
    let back = 0;
    let snapOn = 0;
    let seen = false;
    let swiped = false;
    let nudges = 0;
    const still = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const nearest = () => {
      const cards = [...list.children] as HTMLElement[];
      const middle = list.scrollLeft + list.clientWidth / 2;
      let best = 0;
      let distance = Infinity;
      cards.forEach((card, index) => {
        const away = Math.abs(card.offsetLeft + card.offsetWidth / 2 - middle);
        if (away < distance) {
          distance = away;
          best = index;
        }
      });
      return best;
    };
    const pick = () => {
      frame = 0;
      const best = nearest();
      if (best === current) return;
      [...list.children].forEach((card, index) =>
        card.toggleAttribute("data-on", index === best),
      );
      if (current !== -1 && touched.current) {
        haptic("tap");
        swiped = true;
      }
      current = best;
      setActive(best);
    };
    // The nudge only leans toward the next panel: with snapping on, the browser
    // could finish the lean by landing on it (owner, 18 Dec 2026: "the nudge
    // moves to the next screen").
    const endLean = () => {
      window.clearTimeout(back);
      window.clearTimeout(snapOn);
      list.style.removeProperty("scroll-snap-type");
    };
    // Left alone on the first panel while in view: a nudge, then rest.
    const wait = (after: number) => {
      window.clearTimeout(idle);
      if (still || panels.length < 2 || swiped || nudges >= 6) return;
      idle = window.setTimeout(() => {
        if (!seen || current !== 0 || touched.current) return wait(8000);
        nudges += 1;
        deck.setAttribute("data-hint", "");
        endLean();
        list.style.setProperty("scroll-snap-type", "none");
        list.scrollTo({ left: 64, behavior: "smooth" });
        back = window.setTimeout(
          () => list.scrollTo({ left: 0, behavior: "smooth" }),
          520,
        );
        window.clearTimeout(hintOff);
        snapOn = window.setTimeout(endLean, 1400);
        hintOff = window.setTimeout(
          () => deck.removeAttribute("data-hint"),
          2400,
        );
        wait(24000);
      }, after);
    };
    const onScroll = () => {
      frame ||= window.requestAnimationFrame(pick);
    };
    const touch = () => {
      touched.current = true;
      window.clearTimeout(rest);
      deck.removeAttribute("data-hint");
      endLean();
      wait(8000);
    };
    const settle = () => {
      window.clearTimeout(rest);
      rest = window.setTimeout(() => (touched.current = false), 400);
    };
    const onScrollEnd = () => {
      settle();
      // Which panel is in front now, even if no frame ran while it moved.
      window.cancelAnimationFrame(frame);
      pick();
    };
    const view = new IntersectionObserver(
      ([entry]) => {
        seen = Boolean(entry?.isIntersecting);
      },
      { threshold: 0.6 },
    );
    view.observe(list);
    // With the next frame, as in the sellers' deck.
    onScroll();
    wait(6000);
    const stopSwipe = watchCarouselSwipe(list, "home_team_card_swipe", nearest);
    list.addEventListener("scroll", onScroll, { passive: true });
    // A tap on a dot mid-nudge goes where it was sent.
    deck.addEventListener("pointerdown", endLean, { passive: true });
    list.addEventListener("pointerdown", touch, { passive: true });
    list.addEventListener("touchstart", touch, { passive: true });
    list.addEventListener("scrollend", onScrollEnd);
    list.addEventListener("touchend", settle, { passive: true });
    return () => {
      stopSwipe();
      window.cancelAnimationFrame(frame);
      window.clearTimeout(rest);
      window.clearTimeout(idle);
      window.clearTimeout(hintOff);
      endLean();
      view.disconnect();
      list.removeEventListener("scroll", onScroll);
      deck.removeEventListener("pointerdown", endLean);
      list.removeEventListener("pointerdown", touch);
      list.removeEventListener("touchstart", touch);
      list.removeEventListener("scrollend", onScrollEnd);
      list.removeEventListener("touchend", settle);
    };
  }, [panels.length, flat]);
  const go = (index: number) => {
    const list = track.current;
    const card = list?.children[index] as HTMLElement | undefined;
    if (!list || !card) return;
    const still = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    list.scrollTo({
      left: card.offsetLeft - (list.clientWidth - card.offsetWidth) / 2,
      behavior: still ? "auto" : "smooth",
    });
  };
  return (
    <div
      ref={shell}
      className={styles.topDeck}
      aria-roledescription="carousel"
      aria-label={label}
    >
      <ul
        ref={track}
        className={styles.topTrack}
        data-deck=""
        data-swipe={flat ? undefined : ""}
      >
        {panels.map((panel, index) => (
          <li
            key={panel.key}
            aria-label={`${panel.label}, ${index + 1} of ${panels.length}`}
            data-open=""
            aria-roledescription="slide"
            inert={(!flat && index !== active) || undefined}
          >
            {panel.content}
          </li>
        ))}
      </ul>
      {panels.length > 1 ? (
        <div className={styles.topDots} role="tablist" aria-label={label}>
          {panels.map((panel, index) => (
            <button
              data-sx-feature="home_team_card_select"
              data-sx-value={controlChoiceValue(
                ["today", "calls", "speed", "inbound", "cold", "sellers"],
                panel.key,
              )}
              data-sx-kind="change"
              key={panel.key}
              type="button"
              role="tab"
              aria-selected={index === active}
              onClick={() => {
                haptic("tap");
                go(index);
              }}
            >
              <span>{panel.label}</span>
            </button>
          ))}
          {aside ? <span className={styles.topAside}>{aside}</span> : null}
          <span className={styles.topSwipe} aria-hidden="true">
            Swipe
            <ChevronRight size={14} strokeWidth={2.4} />
          </span>
        </div>
      ) : null}
    </div>
  );
}

/** Each job's face: its icon, a short name, why it matters and the one verb
 *  that does it. */
const NEED_LOOK: Record<
  string,
  { Icon: typeof Clock; title: string; why: string; verb: string; cta: string }
> = {
  missed: {
    Icon: PhoneMissed,
    title: "Missed calls",
    why: "Nobody called them back",
    verb: "Call back",
    cta: "Call them back",
  },
  late: {
    Icon: AlarmClock,
    title: "Overdue follow-ups",
    why: "",
    verb: "Call",
    cta: "Call them now",
  },
  fresh: {
    Icon: Rocket,
    title: "New leads to call",
    why: "",
    verb: "Call",
    cta: "Call them now",
  },
  unowned: {
    Icon: UserX,
    title: "Leads with no owner",
    why: "",
    verb: "Assign",
    cta: "Give them a seller",
  },
  gaps: {
    Icon: Coffee,
    title: "Long breaks",
    why: "1 h+ without a call",
    verb: "See who",
    cta: "See who",
  },
  recordings: {
    Icon: MicOff,
    title: "Calls with no recording",
    why: "",
    verb: "Check",
    cta: "Check the calls",
  },
};

/** The lead figure a job stands for, so each count shows once (owner, live
 *  bench, 11 Dec 2026: "merge them"). */
const NEED_FIGURE: Record<string, string> = {
  late: "late",
  fresh: "new",
  unowned: "unowned",
};

function NeedRow({
  need,
  first,
  figure,
}: {
  need: Need;
  first: boolean;
  figure?: More;
}) {
  const look = NEED_LOOK[need.key] ?? {
    Icon: BellRing,
    title: need.label,
    why: need.note ?? "",
    verb: "Open",
    cta: "Open",
  };
  return (
    <Link
      data-sx-feature="home_team_floor_need"
      className={styles.need}
      href={need.href}
      title={need.label}
      data-need={need.key}
      data-figure={figure?.key}
      data-red={figure ? figure.red || undefined : undefined}
      data-tone={need.tone}
      data-first={first || undefined}
    >
      <span className={styles.needIcon} aria-hidden="true">
        <look.Icon size={first ? 22 : 18} strokeWidth={2.1} />
      </span>
      <span className={styles.needWhat}>
        <span className={styles.needTitle}>{look.title}</span>
        {look.why ? <small>{look.why}</small> : null}
      </span>
      <span className={styles.needCount}>
        <strong>{shortCount(need.count)}</strong>
        {/* The count and a round arrow on one line, centred on the row
            (owner, live bench, 11 Dec 2026: "3" over "Call ›" sat out of
            line); the verb stays for screen readers. */}
        {first ? null : (
          <span className={styles.needArrow}>
            <span className={styles.needVerb}>{look.verb}</span>
            <ChevronRight size={16} strokeWidth={2.6} aria-hidden="true" />
          </span>
        )}
      </span>
      {first ? (
        <span className={styles.needGo}>
          {look.cta}
          <ArrowRight size={16} strokeWidth={2.4} aria-hidden="true" />
        </span>
      ) : null}
    </Link>
  );
}

/** The lead counts no job above already shows: the open leads, and any queue
 *  at zero, as small chips under the jobs. */
function LeadStrip({ figures }: { figures: More[] }) {
  if (!figures.length) return null;
  // Every figure zero: one calm strip that says so (owner, live bench,
  // 11 Dec 2026: three "0" pills overflowed and looked broken).
  const clear = figures.every((figure) => figure.value === "0");
  return (
    <div className={styles.leadStrip} data-clear={clear || undefined}>
      {clear ? (
        <p className={styles.leadClear}>
          <Check size={14} strokeWidth={2.8} aria-hidden="true" />
          All caught up
        </p>
      ) : null}
      {figures.map((figure) => (
        <Link
          data-sx-feature="home_lead_strip_tile_open"
          key={figure.key}
          href={figure.href ?? "/leads"}
          className={styles.leadChip}
          title={figure.help}
          data-figure={figure.key}
          data-red={figure.red || undefined}
          data-zero={figure.value === "0" || undefined}
        >
          {/* A tile: the number over its name (owner, live bench, 11 Dec
              2026); it never overflows at 360 px. */}
          <strong
            aria-busy={figure.value === null || undefined}
            data-wait={figure.value === null || undefined}
          >
            {figure.value ?? "\u2013"}
          </strong>
          <span className={styles.leadChipName}>{figure.label}</span>
        </Link>
      ))}
    </div>
  );
}

/** Called today, on either lead type (17_18_Hero_Spec.md: participation spans
 *  both; the hero's call figures keep the side shown). */
const worked = (seller: SellerEffort) =>
  seller.inbound.attempted + seller.cold.attempted > 0;

/** A seller's face: their own photo (owner, 15 Nov 2026: so he can see who has
 *  worked), else their initials in their colour; a photo that fails falls back. */
export function Face({
  seller,
}: {
  seller: SellerEffort;
  tone?: number | undefined;
}) {
  const [broken, setBroken] = useState<string | null>(null);
  const photo = seller.photo_url ?? null;
  return photo && broken !== photo ? (
    // eslint-disable-next-line @next/next/no-img-element -- A private photo read with the signed-in session, as the account's own.
    <img
      src={photo}
      alt=""
      referrerPolicy="no-referrer"
      decoding="async"
      loading="lazy"
      onError={() => setBroken(photo)}
    />
  ) : (
    <Character id={seller.person_id} name={seller.name} />
  );
}

/** Holds a drawn face's place until its kit is here, and if it never comes:
 *  a plain round in the page's line colour. */
const NO_FACE =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E";
function FaceRoom() {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- an empty picture, so the place is the face's own
    <img
      src={NO_FACE}
      alt=""
      style={{ background: "var(--sx-line)", borderRadius: "50%" }}
    />
  );
}
const Character = late<{ id: string; name: string }>(
  () =>
    import("./drawn-face").then(
      (module) => module.DrawnFace,
      () => FaceRoom,
    ),
  FaceRoom,
);

/** A value still on its way: a quiet bar, shown only if the read takes more than
 *  150 ms (critique 02); never a zero or a dash that could be read as one. */
const Wait = () => <i className={styles.wait} aria-hidden="true" />;

/** How many faces the team's row shows at once on a phone (four 44 px cells). */

/** The floor at a glance (owner's chosen Home, 01_Home.png; faces from
 *  17_Hero_Team_Faces; critique 02, 15 Nov 2026). Left: the connected ring, whose
 *  count and share are the same thing. Right: Total calls and Connection rate, each
 *  number under its name, then the team. Under both: the two outcomes the ring
 *  doesn't show, Not connected and Unknown. Each part opens what it counts. */
/** owner 15 Nov: a tiny ring that shows this outcome's share of all calls, drawn in. */
function ShareRing({
  value,
  total,
  tone,
}: {
  value: number;
  total: number;
  tone: "on" | "off";
}) {
  const c = 2 * Math.PI * 8;
  const share = total > 0 ? Math.min(1, value / total) : 0;
  return (
    <svg
      className={styles.shareRing}
      data-tone={tone}
      viewBox="0 0 20 20"
      aria-hidden="true"
    >
      <circle className={styles.shareTrack} cx="10" cy="10" r="8" />
      <circle
        className={styles.shareArc}
        cx="10"
        cy="10"
        r="8"
        style={{ strokeDasharray: c, strokeDashoffset: c * (1 - share) }}
      />
    </svg>
  );
}

type Explaining =
  | "ring"
  | "leads"
  | "calls"
  | "rate"
  | "sellers"
  | "worked"
  | "notyet";

/** owner 15 Nov: a calm bottom sheet that says what a number means, with the detail
 *  behind it and "See all" for the full page. Slides up, fades the page behind. */
function ExplainSheet({
  what,
  onClose,
  day,
  notConnected,
  unknown,
  rate,
  sellers,
  worked: workedList,
  past,
  tones,
  side,
}: {
  what: Explaining | null;
  onClose: () => void;
  day: {
    attempted: number;
    connected: number;
    eligible?: number;
    leads_attempted?: number;
  } | null;
  notConnected: number;
  unknown: number;
  rate: number;
  sellers: SellerEffort[];
  worked: SellerEffort[];
  /** A chosen past day, or null for today. */
  past: string | null;
  tones: ReturnType<typeof faceTones>;
  side: FloorSide;
}) {
  // The shared pop-up (owner, 15 Nov 2026: every pop-up the same): the kit
  // Sheet springs in, drags down and closes; the words stay while it slides away.
  const [shown, setShown] = useState<Explaining | null>(what);
  if (what && what !== shown) setShown(what);
  const k = what ?? shown;
  if (!k) return null;
  const total = day?.attempted ?? 0;
  const connected = day?.connected ?? 0;
  const pct = (n: number) => (total ? Math.round((n / total) * 100) : 0);
  const notYet = sellers.filter((x) => !workedList.includes(x));
  const people =
    k === "worked" ? workedList : k === "notyet" ? notYet : sellers;
  // Who made the calls (owner's review, 17 Nov 2026: "total calls, connected
  // and 100% don't say who called"): each seller with calls on this side.
  const callers = sellers
    .filter((x) => sellerDay(x, side).attempted > 0)
    .sort(
      (a, b) => sellerDay(b, side).attempted - sellerDay(a, side).attempted,
    );
  const when = past ? "that day" : "today";
  const head: Record<
    Explaining,
    // No way on where Calls has no list of an older day.
    { title: string; line: string; href: string | null; see: string }
  > = {
    ring: {
      title: "Connected calls",
      line: `${connected} of ${total} calls ${when} were picked up.`,
      href: callsOf(side, past, "connected"),
      see: "See connected calls",
    },
    leads: {
      title: "Total leads",
      line: `${day?.eligible ?? 0} leads open now or called ${when}; ${day?.leads_attempted ?? 0} of them called ${when}.`,
      href: leadsHref(side, { tab: "all", stage: "open" }),
      see: "See open leads",
    },
    calls: {
      title: "Total calls",
      line: `Every call the team made ${when}: ${total}.`,
      href: callsOf(side, past),
      see: "See all calls",
    },
    rate: {
      title: "Connection rate",
      line: `${Math.round(rate * 100)}% of calls were picked up (${connected} ÷ ${total}).`,
      href: callsOf(side, past, "connected"),
      see: "See connected calls",
    },
    sellers: {
      title: "Your team",
      line: `${sellers.length} sellers on this side ${when}.`,
      href: "/growth",
      see: "See team performance",
    },
    worked: {
      title: past ? "Worked that day" : "Worked today",
      line: past
        ? `${workedList.length} sellers made calls that day.`
        : `${workedList.length} sellers have made calls today.`,
      href: "/growth",
      see: "See team performance",
    },
    notyet: {
      title: past ? "No calls" : "Not yet",
      line: past
        ? `${notYet.length} sellers made no call that day.`
        : `${notYet.length} sellers have not made a call yet today.`,
      href: "/growth",
      see: "See team performance",
    },
  };
  const h = head[k];
  const split = k === "ring" || k === "calls" || k === "rate";
  const leadsOpen = Math.max(day?.eligible ?? 0, 0);
  const leadsCalled = Math.min(day?.leads_attempted ?? 0, leadsOpen);
  const leadShare = leadsOpen ? Math.round((leadsCalled / leadsOpen) * 100) : 0;
  return (
    <Sheet
      data-sx-feature="home_team_floor_title_sheet"
      open={what !== null}
      onClose={onClose}
      title={h.title}
      description={h.line}
      className={styles.explainKit}
    >
      {split ? (
        <>
          <div className={styles.explainBar} aria-hidden="true">
            <i data-k="on" style={{ width: `${pct(connected)}%` }} />
            <i data-k="off" style={{ width: `${pct(notConnected)}%` }} />
            {unknown ? (
              <i data-k="unknown" style={{ width: `${pct(unknown)}%` }} />
            ) : null}
          </div>
          <dl className={styles.explainRows}>
            <div data-k="on">
              <dt>Connected</dt>
              <dd>
                {connected}
                <small>{pct(connected)}%</small>
              </dd>
            </div>
            <div data-k="off">
              <dt>Not connected</dt>
              <dd>
                {notConnected}
                <small>{pct(notConnected)}%</small>
              </dd>
            </div>
            {unknown ? (
              <div data-k="unknown">
                <dt>Unknown</dt>
                <dd>
                  {unknown}
                  <small>{pct(unknown)}%</small>
                </dd>
              </div>
            ) : null}
          </dl>
          {callers.length ? (
            <>
              <h3 className={styles.explainWho}>Who called</h3>
              <ul className={styles.explainPeople} aria-label="Who called">
                {callers.map((x, n) => (
                  <li
                    key={x.person_id}
                    style={{ animationDelay: `${Math.min(n, 6) * 12}ms` }}
                  >
                    <Face seller={x} tone={tones.get(x.person_id)} />
                    <span>{x.name}</span>
                    <small data-worked="">
                      {sellerDay(x, side).attempted}{" "}
                      {sellerDay(x, side).attempted === 1 ? "call" : "calls"} ·{" "}
                      {sellerDay(x, side).connected} connected
                    </small>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      ) : k === "leads" ? (
        // Total leads: the leads, not the sellers (bug review, 12 Dec 2026:
        // it listed every seller as Worked or Not yet).
        <>
          <div className={styles.explainBar} aria-hidden="true">
            <i data-k="on" style={{ width: `${leadShare}%` }} />
            <i data-k="off" style={{ width: `${100 - leadShare}%` }} />
          </div>
          <dl className={styles.explainRows}>
            <div data-k="on">
              <dt>{past ? "Called that day" : "Called today"}</dt>
              <dd>
                {leadsCalled}
                <small>{leadShare}%</small>
              </dd>
            </div>
            <div data-k="off">
              <dt>{past ? "Not called" : "Not called yet"}</dt>
              <dd>
                {leadsOpen - leadsCalled}
                <small>{100 - leadShare}%</small>
              </dd>
            </div>
          </dl>
        </>
      ) : (
        <ul className={styles.explainPeople}>
          {people.map((x, n) => (
            <li
              key={x.person_id}
              style={{ animationDelay: `${Math.min(n, 6) * 12}ms` }}
            >
              <Face seller={x} tone={tones.get(x.person_id)} />
              <span>{x.name}</span>
              <small data-worked={workedList.includes(x) ? "" : undefined}>
                {workedList.includes(x) ? "Worked" : "Not yet"}
              </small>
            </li>
          ))}
        </ul>
      )}
      {h.href ? (
        <Link
          data-sx-feature="home_team_floor_close"
          className={styles.explainSee}
          href={h.href}
          onClick={onClose}
        >
          {h.see}
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      ) : null}
    </Sheet>
  );
}

/** How many days back the last day with calls is looked for: past a Sunday
 *  and a holiday beside it. */
const DAYS_LOOKED = 4;

type LastDay = { side: FloorSide; day: string; effort: Effort };

/** The last day before today with calls on the lead type shown: what today has
 *  to beat before its first call. "wait" while it is read, null without one.
 *  Read once today, it is there at once the next time. */
function useLastDay(side: FloorSide, on: boolean): LastDay | "wait" | null {
  const today = indiaToday();
  const kept = `last-day:${side}`;
  const before = useHomeKept<LastDay>(kept);
  const [last, setLast] = useState<LastDay | "wait" | "failed" | null>("wait");
  useEffect(() => {
    if (!on) return;
    const controller = new AbortController();
    const { signal } = controller;
    const read = async (back: number): Promise<LastDay | null> => {
      const day = shiftDay(today, -back);
      const effort = await readEffort(1, signal, false, day);
      return teamDay(effort, side)?.attempted ? { side, day, effort } : null;
    };
    const find = async (): Promise<LastDay | null> => {
      const yesterday = await read(1);
      if (yesterday || signal.aborted) return yesterday;
      // After a day off: the days before it together, and the nearest one.
      const earlier = Array.from({ length: DAYS_LOOKED - 1 }, (_, index) =>
        read(index + 2),
      );
      void Promise.allSettled(earlier);
      for (const day of earlier) {
        const found = await day;
        if (found) return found;
      }
      return null;
    };
    find().then(
      (found) => {
        if (signal.aborted) return;
        keepHome(kept, found, today);
        setLast(found);
      },
      () => {
        // The line stands without that day, or with what it said before.
        if (!signal.aborted) setLast("failed");
      },
    );
    return () => controller.abort();
  }, [kept, on, side, today]);
  if (last === "failed") return before;
  if (last === "wait" || (last && last.side !== side)) return before ?? "wait";
  return last;
}

/** A day with no calls on the lead type shown: one line that says so and the
 *  one thing to do about it, in place of a ring at nought and a row of noughts
 *  (22 Dec 2026). Where the calls are when the other type has them (#174 #175).
 *  On a computer's New layout the card beside the money is taller than a line:
 *  there today's shows how the last day went, in grey, until the first call. */
function QuietDay({
  effort,
  side,
  past,
  at,
  calm,
  last,
  onSide,
}: {
  effort: Effort;
  side: FloorSide;
  past: boolean;
  at: number | undefined;
  /** The New layout on a computer. */
  calm: boolean;
  /** The last day with calls, read once for this card and the table under it. */
  last: LastDay | "wait" | null;
  onSide: (side: FloorSide) => void;
}) {
  const away = elsewhere(side, effort).replace(/^ · /, "");
  const other: Side = side === "cold" ? "inbound" : "cold";
  const morning = calm && !past && !away;
  return (
    <section
      className={styles.quietDay}
      data-side={side}
      data-last={!calm ? undefined : morning && last ? "" : "none"}
      aria-label={`${past ? "The day's" : "Today's"} calls, ${SIDE_WORD[side]}`}
    >
      <span className={styles.quietDayIcon} aria-hidden="true">
        <Phone size={20} strokeWidth={2.2} />
      </span>
      <span className={styles.quietDayWords}>
        <b>{past ? "No calls that day" : "No calls yet"}</b>
        {away ? (
          <small>{away}</small>
        ) : !past && at ? (
          <Freshness at={at} />
        ) : null}
      </span>
      {away ? (
        <button
          data-sx-feature="home_team_floor_other_side"
          type="button"
          className={styles.quietDayGo}
          onClick={() => onSide(other)}
        >
          See {SIDE_WORD[other]}
        </button>
      ) : past ? null : (
        <Link
          data-sx-feature="home_team_floor_who_to_call"
          className={styles.quietDayGo}
          href={leadsHref(side, { view: "to_call" })}
        >
          Who to call
        </Link>
      )}
      {morning && last ? (
        last === "wait" ? (
          <div className={styles.quietLast} data-wait="" aria-hidden="true">
            <span className={styles.quietLastDay} />
            <dl>
              {[0, 1, 2, 3].map((figure) => (
                <div key={figure}>
                  <dt />
                  <dd />
                </div>
              ))}
            </dl>
            <div className={styles.calmMix} />
          </div>
        ) : (
          <QuietLast last={last} />
        )
      ) : null}
    </section>
  );
}

/** The same line while a phone's Home reads the day: it stands where the
 *  numbers' outline would, when this phone's day had no calls yet or the
 *  morning is young (home-shape.ts; the stylesheet shows one of the two). */
function QuietWait() {
  return (
    <div
      className={`${styles.quietDay} ${styles.quietWait}`}
      aria-hidden="true"
      data-quiet-wait=""
    >
      <span className={styles.quietDayIcon} />
      <span className={styles.quietDayWords}>
        <i />
        <i />
      </span>
      <span className={styles.quietDayGo} />
    </div>
  );
}

/** The last day with calls, as the day's own card draws it but without its
 *  colours, so nobody reads it as today. Its name opens that day on Home. */
function QuietLast({ last }: { last: LastDay }) {
  const [, choose] = useHomeDay();
  const day = teamDay(last.effort, last.side);
  if (!day) return null;
  const unknown = day.unknown ?? 0;
  const missed = Math.max(0, day.attempted - day.connected - unknown);
  const figures = [
    ["Connected", count(day.connected)],
    ["Calls tried", count(day.attempted)],
    ["Not connected", count(missed)],
    [
      "Talk time",
      talkOrDash(day.talk_seconds, day.talk_estimated_seconds, minutes),
    ],
  ];
  return (
    <div className={styles.quietLast}>
      <button
        data-sx-feature="home_team_floor_last_day"
        type="button"
        className={styles.quietLastDay}
        onClick={() => choose(last.day)}
      >
        {dayName(last.day)}
        <ChevronRight size={16} strokeWidth={2.25} aria-hidden="true" />
      </button>
      <dl>
        {figures.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className={styles.calmMix} aria-hidden="true">
        <i data-part="connected" style={{ flexGrow: day.connected }} />
        <i data-part="missed" style={{ flexGrow: missed }} />
        {unknown ? (
          <i data-part="unknown" style={{ flexGrow: unknown }} />
        ) : null}
      </div>
    </div>
  );
}

/** A number under the ring and the calls it counts; an older day has no list
 *  of its own calls, so there it is only a number (an anchor with no address,
 *  in the same look). */
function HeroNumber({
  href,
  ...rest
}: { href: string | null } & Omit<ComponentProps<typeof Link>, "href">) {
  if (href) return <Link href={href} {...rest} />;
  return <a>{rest.children}</a>;
}

/** Exported for its test. */
export function FloorHero({
  effort,
  side,
  past,
}: {
  effort: Effort | null;
  side: FloorSide;
  /** A chosen past day ("No calls that day"), or null for today. */
  past: string | null;
}) {
  const day = teamDay(effort, side);
  // The counts' context: a new side or day fades its numbers in, a live update on
  // the same one counts on (motion-research-2.md section 4).
  const countFor = `${side}:${effort?.start ?? ""}`;
  const unknown = day?.unknown ?? 0;
  const notConnected = day
    ? Math.max(0, day.attempted - day.connected - unknown)
    : 0;
  const rate = day && day.attempted ? day.connected / day.attempted : 0;
  const none = day !== null && day.attempted === 0;
  const sellers = effort?.sellers ?? [];
  const tones = faceTones(sellers);
  // Worked first, each group in the engine's own order.
  const done = sellers.filter(worked);
  const ordered = [...done, ...sellers.filter((seller) => !worked(seller))];
  // owner 15 Nov: a tap explains, in a sheet; "See all" opens the full page.
  const [explain, setExplain] = useState<Explaining | null>(null);
  const flipping = Boolean(day && day.attempted);
  const showing = useRingTurn(flipping);
  return (
    <section
      className={styles.hero}
      data-side={side}
      data-look="one"
      aria-busy={effort ? undefined : true}
      aria-label={`${past ? "The day's" : "Today's"} calls, ${SIDE_WORD[side]}`}
    >
      <div className={styles.ringSide}>
        <button
          data-sx-feature="home_team_floor_explain"
          type="button"
          className={styles.ringCell}
          onClick={() => setExplain("ring")}
          aria-label={
            day
              ? `${day.connected} connected of ${day.attempted} calls`
              : "Connected calls"
          }
        >
          <span
            className={styles.dayRing}
            data-none={none || undefined}
            aria-hidden="true"
          >
            <svg viewBox="0 0 120 120">
              <circle className={styles.ringTrack} cx="60" cy="60" r="52" />
              <circle
                className={styles.ringDone}
                cx="60"
                cy="60"
                r="52"
                style={
                  {
                    "--ring": RING,
                    strokeDasharray: RING,
                    strokeDashoffset: RING * (1 - rate),
                  } as CSSProperties
                }
              />
            </svg>
            <span className={styles.ringText}>
              {/* The middle turns between the connected calls and the share
                  picked up (owner, live bench, 11 Dec 2026: "swaps the number
                  38 and instead shows %"). */}
              <span
                className={styles.ringFlip}
                data-flip={flipping ? "" : undefined}
                data-show={showing}
              >
                <span className={styles.ringSlide}>
                  <strong>
                    {day ? (
                      <Count
                        value={shortCount(day.connected)}
                        reveal={!past}
                        context={countFor}
                      />
                    ) : (
                      <Wait />
                    )}
                  </strong>
                </span>
                {day && day.attempted ? (
                  <span className={styles.ringSlide}>
                    <strong>{Math.round(rate * 100)}%</strong>
                  </span>
                ) : null}
              </span>
              {/* Where the calls are when this side has none ("35 on
                  Cold"; bugs #174 #175 239 244). */}
              {none ? (
                <small>
                  {noCallsRingWord(side, effort) !== "No calls"
                    ? noCallsRingWord(side, effort)
                    : past
                      ? "None that day"
                      : "None yet"}
                </small>
              ) : null}
            </span>
          </span>
          <span
            className={`${styles.ringFlip} ${styles.ringLabel}`}
            data-flip={flipping ? "" : undefined}
            data-show={showing}
            aria-hidden="true"
          >
            <span className={styles.ringSlide}>Connected</span>
            {day && day.attempted ? (
              <span className={styles.ringSlide}>Picked up</span>
            ) : null}
          </span>
        </button>
      </div>
      {/* One card (owner, live bench, 11 Dec 2026: "redundant", "needs a
          redesign"): the ring, and the side's three numbers stacked beside it,
          each a tap that explains. The sellers live in the deck below. */}
      <div className={styles.stats}>
        {(
          [
            {
              key: "leads",
              icon: <Users strokeWidth={2} aria-hidden="true" />,
              name: "Leads",
              value: day ? count(day.eligible) : null,
            },
            {
              key: "calls",
              icon: <Phone strokeWidth={2} aria-hidden="true" />,
              name: "Calls",
              value: day ? (
                <Count
                  value={shortCount(day.attempted)}
                  reveal={!past}
                  context={countFor}
                />
              ) : null,
            },
          ] as const
        ).map((row) => (
          <button
            data-sx-feature="home_team_floor_explain"
            key={row.key}
            type="button"
            className={styles.stat}
            data-row={row.key}
            onClick={() => setExplain(row.key)}
          >
            <span className={styles.statName}>
              {row.icon}
              {row.name}
            </span>
            <strong>{row.value ?? <Wait />}</strong>
          </button>
        ))}
      </div>
      <div className={styles.foot}>
        <HeroNumber
          data-sx-feature="home_contact_connected_open"
          href={callsOf(side, past, "connected")}
        >
          <span className={styles.statName}>
            <ShareRing
              value={day ? day.connected : 0}
              total={day ? day.attempted : 0}
              tone="on"
            />
            Connected
          </span>
          <b>{day ? count(day.connected) : <Wait />}</b>
        </HeroNumber>
        <HeroNumber
          data-sx-feature="home_contact_not_connected_open"
          href={callsOf(side, past, "not_connected")}
        >
          <span className={styles.statName}>
            <ShareRing
              value={notConnected}
              total={day ? day.attempted : 0}
              tone="off"
            />
            Not connected
          </span>
          <b>{day ? count(notConnected) : <Wait />}</b>
        </HeroNumber>
        {unknown ? (
          <HeroNumber
            data-sx-feature="home_team_floor_unknown"
            href={callsOf(side, past, "unknown")}
            data-unknown=""
          >
            <span>Unknown</span>
            <b>{count(unknown)}</b>
          </HeroNumber>
        ) : null}
      </div>
      <ExplainSheet
        what={explain}
        onClose={() => setExplain(null)}
        day={day}
        notConnected={notConnected}
        unknown={unknown}
        rate={rate}
        sellers={ordered}
        worked={done}
        past={past}
        tones={tones}
        side={side}
      />
    </section>
  );
}

type FloorProps = {
  side: FloorSide;
  onSide: (side: FloorSide) => void;
  /** Team controls, for those who manage leads. */
  controls: ReactNode;
  /**
   * The month's revenue strip, under the one control row on a computer (owner,
   * 15 Dec 2026: "making it compact"); Home draws it itself everywhere else.
   */
  revenue?: ReactNode;
  /** May give leads and invite people: Home's "Invite a seller" is theirs. */
  manages?: boolean;
  /** The ways on: Performance, the team (its size, once read), reports. */
  more: ReactNode | ((sellers: number) => ReactNode);
  /** On a phone, the Team plate's first row (who needs help) and its last ones
   *  (the team, its results), in place of `more`. */
  helpRow?: ReactNode;
  doors?: (sellers: number) => ReactNode;
  /** The money in the team's leads (money-card.tsx), for those who manage. */
  money?: ReactNode;
  /** The owner's own tasks and follow-ups, for those who work leads. */
  mine?: ReactNode;
  /** The viewer's person id. */
  me?: string | null;
  /** The stages the lead cards open (undefined until the desk is read). */
  stages: StageKeys | undefined;
  /** Home does not know yet whether this company is new. */
  undecided?: boolean;
  older?: number;
};

export function TeamFloor(props: FloorProps) {
  // Home's date: a chosen past day, or null for today (home-day.ts).
  const [day] = useHomeDay();
  const effortRead = useEffort(day);
  // While a newly chosen day's numbers are on the way, the last ones stay,
  // dimmed, rather than an empty outline (motion-research-2.md section 3).
  const [lastEffort, setLastEffort] = useState<Effort | null>(null);
  if (effortRead.value && effortRead.value !== lastEffort)
    setLastEffort(effortRead.value);
  const staleEffort =
    !effortRead.value && !effortRead.failed && lastEffort !== null;
  const calm = useDesktopUi();
  const countsRead = useSideCounts(props.side, props.stages, calm);
  // Needs you now waits for both reads (or a failure), so it never reorders as they land.
  const settled =
    (effortRead.value !== null || effortRead.failed) &&
    (countsRead.value !== null || countsRead.failed);
  const effort = staleEffort ? lastEffort : effortRead.value;
  // A day with no calls may be a new company's, which opens on its first steps
  // instead: the outline stays until Home knows which it is (22 Dec 2026).
  const waits =
    props.undecided === true &&
    effort !== null &&
    !effort.inbound?.attempted &&
    !effort.cold?.attempted;
  return (
    <FloorBody
      {...props}
      effort={waits ? null : effort}
      stale={staleEffort}
      counts={countsRead.value}
      settled={settled && !waits}
      chosenDay={day}
    />
  );
}

/** The floor before anything is read (Home's outline, home-outline.tsx): the
 *  same blocks in the same places as TeamFloor draws them while its reads are
 *  on the way, with no reads of its own. */
export function FloorOutline({
  more,
  money,
  helpRow,
  doors,
}: {
  more: ReactNode;
  money?: ReactNode;
  helpRow?: ReactNode;
  doors?: (sellers: number) => ReactNode;
}) {
  return (
    <FloorBody
      side="all"
      onSide={() => {}}
      controls={<ControlsRoom />}
      more={more}
      money={money}
      helpRow={helpRow}
      doors={doors}
      stages={undefined}
      effort={null}
      counts={null}
      settled={false}
    />
  );
}

/** Home on a computer, the New layout (owner's pick "Team callboard", desktop
 *  bench, 12 Dec 2026): one Calling today strip, the day's four numbers side
 *  by side, each opening the calls it counts, over one bar of how the tries
 *  went (connected, not connected, outcome unknown). */
function CalmNumbers({
  effort,
  side,
  calls,
  chosenDay,
}: {
  effort: Effort | null;
  side: FloorSide;
  calls: More[];
  /** A chosen past day, or null for today. */
  chosenDay: string | null;
}) {
  const day = teamDay(effort, side);
  const unsure = callsOf(side, chosenDay, "unknown");
  const title = chosenDay ? dayName(chosenDay) : "Calling today";
  const pick = (key: string) => calls.find((figure) => figure.key === key);
  const tried = pick("tried");
  const tiles: More[] = [
    {
      key: "connected",
      label: "Connected",
      value: count(day?.connected),
      href: callsOf(side, chosenDay, "connected") ?? undefined,
      help: `Calls answered ${chosenDay ? "that day" : "today"}`,
    },
    ...(tried ? [{ ...tried, label: "Calls tried" }] : []),
    ...(["not_connected", "talk"] as const)
      .map(pick)
      .filter((figure): figure is More => Boolean(figure)),
  ];
  const unknown = day?.unknown ?? 0;
  const missed = day ? Math.max(0, day.attempted - day.connected - unknown) : 0;
  const sideName = SIDE_WORD[side];
  return (
    <section className={styles.calmBoard} aria-label={title}>
      <header className={styles.calmBoardHead}>
        <h3>{title}</h3>
        <span>
          {sideName}
          {day && day.attempted
            ? ` · ${share(day.connected, day.attempted)} of tries connected`
            : null}
        </span>
      </header>
      <ul
        className={styles.calmNumbers}
        aria-label={chosenDay ? "The day's numbers" : "Today's numbers"}
      >
        {tiles.map((tile) => {
          const inside = (
            <>
              <small>{tile.label}</small>
              <b>{tile.value ?? <Wait />}</b>
            </>
          );
          return (
            <li key={tile.key}>
              {tile.href ? (
                <Link
                  data-sx-feature="home_team_numbers_tile_open"
                  className={styles.calmTile}
                  href={tile.href}
                  title={tile.help}
                  data-tile={tile.key}
                >
                  {inside}
                </Link>
              ) : (
                // An older day: Calls has no list of it to open.
                <span
                  className={styles.calmTile}
                  title={tile.help}
                  data-tile={tile.key}
                >
                  {inside}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <div
        className={styles.calmMix}
        aria-hidden="true"
        data-empty={!day || !day.attempted || undefined}
      >
        {day && day.attempted ? (
          <>
            <i data-part="connected" style={{ flexGrow: day.connected }} />
            <i data-part="missed" style={{ flexGrow: missed }} />
            {unknown ? (
              <i data-part="unknown" style={{ flexGrow: unknown }} />
            ) : null}
          </>
        ) : null}
      </div>
      {unknown && unsure ? (
        <Link
          data-sx-feature="home_team_floor_calls_whose_outcome_the"
          className={styles.calmUnknown}
          href={unsure}
          title="Calls whose outcome the phone never sent back"
        >
          {unknown} with no outcome yet
          <ChevronRight size={14} strokeWidth={2.4} aria-hidden="true" />
        </Link>
      ) : null}
    </section>
  );
}

const SELLER_HEADS = (
  <thead>
    <tr>
      <th scope="col">Seller</th>
      <th scope="col">Call mix</th>
      <th scope="col">Tried</th>
      <th scope="col">Connected</th>
      <th scope="col">Picked up</th>
      <th scope="col">Talk</th>
    </tr>
  </thead>
);

/** The sellers' table on its way: its heads and rows where they will be. */
function CalmSellersWait() {
  return (
    <div className={styles.calmSellers} aria-busy="true">
      <table className={styles.calmTable} data-wait="" aria-hidden="true">
        {SELLER_HEADS}
        <tbody>
          {["44%", "56%", "38%", "50%"].map((width) => (
            <tr key={width}>
              <th scope="row">
                <span className={styles.calmWho}>
                  <span className={styles.rowFace}>
                    <Wait />
                  </span>
                  <span style={{ width }}>
                    <Wait />
                  </span>
                </span>
              </th>
              {SELLER_NUMBERS.map((number) => (
                <td key={number}>
                  <Wait />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** "3 of 6 started"; before the first call "None of 6 started today". */
function startedWords(
  sellers: SellerEffort[],
  side: FloorSide,
  today: boolean,
): string {
  const started = sellers.filter(
    (seller) => sellerDay(seller, side).attempted > 0,
  ).length;
  return started
    ? `${started} of ${sellers.length} started`
    : `None of ${sellers.length} started${today ? " today" : ""}`;
}

const SELLER_NUMBERS = ["mix", "tried", "connected", "share", "talk"];

/** Each seller on a computer, the New layout (owner's pick A): one plain
 *  table, the busiest first; who hasn't started sits at its foot with a way
 *  to their leads. */
function CalmSellers({
  effort,
  side,
  me,
  chosenDay = null,
  last = null,
}: {
  effort: Effort | null;
  side: FloorSide;
  me: string | null;
  chosenDay?: string | null;
  /** Before today's first call: the last day with calls, in quiet ink. */
  last?: LastDay | null;
}) {
  if (!effort) return <CalmSellersWait />;
  const before = new Map(
    last?.effort.sellers.map((seller) => [seller.person_id, seller]),
  );
  const tried = (seller: SellerEffort) => {
    const that = last ? before.get(seller.person_id) : seller;
    return that ? sellerDay(that, side).attempted : 0;
  };
  const sellers = [...effort.sellers].sort((a, b) => tried(b) - tried(a));
  if (!sellers.length)
    return (
      <p className={styles.quiet}>
        {side === "all"
          ? "No sellers yet."
          : `No sellers on ${SIDE_WORD[side]} yet.`}
      </p>
    );
  const tones = faceTones(sellers);
  const sideName = SIDE_WORD[side];
  const working = sellers.filter(
    (seller) => sellerDay(seller, side).attempted > 0,
  );
  const idle = sellers.filter((seller) => !sellerDay(seller, side).attempted);
  // Nobody has called yet: every seller still gets their row, with how their
  // last day went where there is one and never a nought, so the card is the same table it becomes once calls start, never a few
  // chips over empty space (owner, 15 Dec 2026: "What exactly will we do
  // with it?").
  const rows = working.length ? working : sellers;
  const name = (seller: SellerEffort) =>
    seller.person_id === me ? "You" : displayName(seller.name);
  return (
    <div className={styles.calmSellers}>
      {rows.length ? (
        <table className={styles.calmTable} data-before={last ? "" : undefined}>
          {SELLER_HEADS}
          <tbody>
            {rows.map((seller) => {
              const that = last ? before.get(seller.person_id) : seller;
              const day = sellerDay(that ?? seller, side);
              const called =
                !chosenDay && seller.last_call_at
                  ? `Last call ${CLOCK.format(new Date(seller.last_call_at))}`
                  : undefined;
              const missed = Math.max(
                0,
                day.attempted - day.connected - (day.unknown ?? 0),
              );
              return (
                <tr key={seller.person_id}>
                  <th scope="row">
                    <Link
                      data-sx-feature="home_team_floor_growth_open"
                      href="/growth"
                      className={styles.calmWho}
                      title={called}
                    >
                      <span className={styles.rowFace} aria-hidden="true">
                        <Face
                          seller={seller}
                          tone={tones.get(seller.person_id)}
                        />
                      </span>
                      <strong>
                        <SlideText>{name(seller)}</SlideText>
                      </strong>
                    </Link>
                  </th>
                  <td>
                    {day.attempted ? null : (
                      <small className={styles.calmNotStarted}>
                        {last ? "No calls" : "Not started"}
                      </small>
                    )}
                    <span
                      className={styles.calmRowMix}
                      aria-hidden="true"
                      hidden={!day.attempted}
                    >
                      <i
                        data-part="connected"
                        style={{ flexGrow: day.connected }}
                      />
                      <i data-part="missed" style={{ flexGrow: missed }} />
                      {day.unknown ? (
                        <i
                          data-part="unknown"
                          style={{ flexGrow: day.unknown }}
                        />
                      ) : null}
                    </span>
                  </td>
                  {/* No calls: the words say it, the numbers stay empty. */}
                  {day.attempted ? (
                    <>
                      <td>{day.attempted}</td>
                      <td>{day.connected}</td>
                      <td>{share(day.connected, day.attempted)}</td>
                      <td>{minutes(day.talk_seconds)}</td>
                    </>
                  ) : (
                    <td colSpan={4} />
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
      {idle.length && working.length ? (
        <div className={styles.calmIdle}>
          <small>Not started{side === "all" ? "" : ` on ${sideName}`}</small>
          <ul>
            {idle.map((seller) => (
              <li key={seller.person_id}>
                <Link
                  data-sx-feature="home_team_floor_link_open"
                  href={leadsHref(side, {
                    tab: "all",
                    seller: seller.person_id,
                  })}
                  aria-label={`${displayName(seller.name)}'s ${side === "all" ? "" : `${sideName} `}leads`}
                >
                  <span className={styles.rowFace} aria-hidden="true">
                    <Face seller={seller} tone={tones.get(seller.person_id)} />
                  </span>
                  {name(seller)}
                  <ChevronRight
                    size={14}
                    strokeWidth={2.25}
                    aria-hidden="true"
                  />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function FloorBody({
  side,
  onSide,
  controls,
  revenue = null,
  more,
  money = null,
  mine = null,
  me = null,
  stages,
  effort,
  counts,
  settled,
  chosenDay = null,
  stale = false,
  older,
  manages = false,
  helpRow = null,
  doors,
}: FloorProps & {
  effort: Effort | null;
  /** The numbers are the last day's, while the chosen day's are read. */
  stale?: boolean;
  counts: SideCounts | null;
  settled: boolean;
  /** A chosen past day, or null for today. */
  chosenDay?: string | null;
}) {
  const day = teamDay(effort, side);
  const figures = pages(side, counts, day, stages, chosenDay);
  const waiting = needs(side, counts, effort, stages, chosenDay);
  // The server says when its numbers are as of (its end), so the time survives
  // any cache and changes whenever they are read again.
  const at = effort ? Date.parse(effort.end) : undefined;
  // An empty side is never "all clear" while the other has leads to work.
  const other = otherSide(side, effort);
  const openLeads = figures.leads.find((figure) => figure.key === "open");
  // Needs you now on a phone: the first three, the rest a tap away.
  const [allNeeds, setAllNeeds] = useState(false);
  // The New layout on a computer draws its own calm Home (pick A).
  const calm = useDesktopUi();
  // Before today's first call the last day with calls stands in, quietly.
  const fresh =
    calm &&
    !chosenDay &&
    !stale &&
    Boolean(effort && day && !day.attempted && !elsewhere(side, effort));
  const lastDay = useLastDay(side, fresh);
  const lastSellers =
    fresh && lastDay && lastDay !== "wait" && effort?.sellers.length
      ? lastDay
      : null;
  // A phone has one place about the team: its cards when someone has called,
  // then one plate of rows; with no card to show, the title is on the plate.
  const team =
    useWideHome() || calm
      ? undefined
      : !effort
        ? "wait"
        : effort.sellers.some((seller) => sellerDay(seller, side).attempted > 0)
          ? "cards"
          : "plate";
  // The next opening's outline: a day without calls is one line.
  const calls = day && !chosenDay && !stale && side === "all" ? day : null;
  const quiet = calls ? !calls.attempted : null;
  useEffect(() => {
    if (quiet !== null) noteHomeQuiet(quiet);
  }, [quiet]);
  return (
    // The room the page has: a computer's cards are laid out by it.
    <div className={styles.room}>
      <div className={styles.floor} data-stale={stale ? "" : undefined}>
        <div className={styles.main}>
          <section
            className={`${styles.block} ${styles.today}`}
            aria-labelledby="floor-title"
          >
            {/* Two rows of controls, not three (owner, live bench, 11 Dec 2026:
              "Today · just now · Controls" under Team | Me and the date felt
              like clutter): the date above already says which day, so the
              title is for screen readers; when the numbers were read sits
              beside the deck's dots; Controls is a round button on the
              Inbound | Cold row. */}
            <h2 id="floor-title" className={styles.quietTitle}>
              {chosenDay ? dayName(chosenDay) : "Today"}
            </h2>
            {/* No "Back to today" row (owner, live bench, 11 Dec 2026: it broke
              the controls): the date pill opens the sheet, Today is first. */}
            <div className={styles.head} data-controls="">
              <FloorSides
                data-sx-feature="home_team_floor_side"
                value={side}
                onChange={onSide}
              />
              {controls}
              {/* Its place is held from the start, so Controls stands at the
                right edge before the numbers arrive too. */}
              {calm ? (
                <span className={styles.calmFresh}>
                  {chosenDay ? null : <Freshness at={at || null} />}
                </span>
              ) : null}
            </div>
            {revenue}
            {/* One deck (owner, live bench, 11 Dec 2026: "panels for scroll, like
              the sellers"): Today, then Calls, a swipe apart. Speed, Inbound
              against Cold and the 7 and 30 days went to Growth (owner, 11 Dec
              2026: Home is what to do now; Growth is how it's going). The
              lead queues joined Needs you now (owner: "merge them"). */}
            {effort && day && !day.attempted ? (
              <QuietDay
                effort={effort}
                side={side}
                past={Boolean(chosenDay)}
                at={calm ? undefined : at}
                calm={calm}
                last={lastDay}
                onSide={onSide}
              />
            ) : calm ? (
              <CalmNumbers
                effort={effort}
                side={side}
                calls={figures.calls}
                chosenDay={chosenDay}
              />
            ) : (
              <>
                {effort || chosenDay || settled ? null : <QuietWait />}
                <TopDeck
                  label="The team's numbers"
                  // Its place is there from the start, so the two names beside it
                  // never step aside for it.
                  aside={chosenDay ? null : <Freshness at={at || null} />}
                  panels={[
                    {
                      key: "today",
                      label: chosenDay ? dayName(chosenDay) : "Today",
                      content: (
                        <FloorHero
                          effort={effort}
                          side={side}
                          past={chosenDay}
                        />
                      ),
                    },
                    {
                      key: "calls",
                      label: "Calls",
                      content: <FigureCard figures={figures.calls} />,
                    },
                  ]}
                />
              </>
            )}
          </section>
          <section
            className={`${styles.block} ${styles.sellers}`}
            aria-labelledby="sellers-title"
            data-look="b"
            data-side={side}
            data-team={team}
          >
            <div className={styles.head}>
              {calm ? (
                <span className={styles.calmIcon} aria-hidden="true">
                  <Users size={18} strokeWidth={2.2} />
                </span>
              ) : null}
              <h2 id="sellers-title">
                {team
                  ? chosenDay
                    ? `Team · ${dayName(chosenDay)}`
                    : "Team"
                  : chosenDay || lastSellers
                    ? `Each seller · ${dayName(chosenDay ?? lastSellers!.day)}`
                    : "Each seller today"}
                {calm ? (
                  <span className={styles.scope}>
                    {SIDE_WORD[side]}
                    {effort?.sellers.length
                      ? ` · ${startedWords(effort.sellers, side, !chosenDay)}`
                      : ""}
                  </span>
                ) : null}
              </h2>
              <Link
                data-sx-feature="home_team_floor_see_details"
                className={styles.seeAll}
                href="/growth"
              >
                See details
                <ChevronRight size={16} aria-hidden="true" />
              </Link>
            </div>
            {calm ? (
              <CalmSellers
                effort={effort}
                side={side}
                me={me}
                chosenDay={chosenDay}
                last={lastSellers}
              />
            ) : (
              <Sellers
                effort={effort}
                side={side}
                me={me}
                chosenDay={chosenDay}
                manages={manages}
                top={team ? helpRow : null}
                end={team ? doors?.(effort?.sellers.length ?? 0) : null}
              />
            )}
          </section>
        </div>
        <aside className={styles.side} aria-label="Needs you">
          <section
            className={`${styles.block} ${styles.needsBlock}`}
            aria-labelledby="needs-title"
          >
            <NeedsNow
              jobs={waiting}
              open={openLeads}
              side={side}
              settled={settled}
              known={Boolean(effort && counts)}
              other={other}
              onSide={onSide}
            >
              {older ? <OlderNotice count={older} /> : null}
            </NeedsNow>
            {/* Computers: one card, worst first (owner's chosen lower Home, 05
              and 15, 14 Nov 2026). */}
            <div className={styles.needsCard} data-look="todo">
              {/* A to-do list, not a table (owner, live bench, 11 Dec 2026: "no
                urgency, no iconography, no colour"): a bell, how many jobs,
                the worst one as "Do first", each with its own verb. */}
              <div className={styles.cardHead}>
                <span
                  className={styles.todoBell}
                  data-ring={settled && waiting.length ? "" : undefined}
                  aria-hidden="true"
                >
                  <BellRing size={18} strokeWidth={2.2} />
                </span>
                <span className={styles.todoTitle}>
                  <h2 id="needs-title">Needs you now</h2>
                  <span className={styles.scope}>Team · {SIDE_WORD[side]}</span>
                </span>
                {settled && waiting.length ? (
                  <span className={styles.todoCount}>
                    {waiting.length} to do
                  </span>
                ) : null}
              </div>
              {!settled ? (
                <ul className={styles.needs} aria-hidden="true">
                  {[0, 1, 2].map((row) => (
                    <li key={row}>
                      <span className={styles.need} data-wait="">
                        <strong />
                        <span />
                      </span>
                    </li>
                  ))}
                </ul>
              ) : waiting.length ? (
                <>
                  <ul
                    id="needs-list"
                    className={styles.needs}
                    data-open={allNeeds || undefined}
                  >
                    {waiting.map((need, index) => (
                      <li key={need.key} data-extra={index >= 3 || undefined}>
                        <NeedRow
                          need={need}
                          first={index === 0}
                          figure={figures.leads.find(
                            (figure) => figure.key === NEED_FIGURE[need.key],
                          )}
                        />
                      </li>
                    ))}
                  </ul>
                  {waiting.length > 3 ? (
                    <button
                      data-sx-feature="home_team_floor_all_needs"
                      type="button"
                      className={styles.showMore}
                      aria-expanded={allNeeds}
                      aria-controls="needs-list"
                      onClick={() => setAllNeeds((open) => !open)}
                    >
                      {allNeeds
                        ? "Show less"
                        : `Show ${waiting.length - 3} more`}
                      <ChevronDown
                        size={18}
                        aria-hidden="true"
                        data-open={allNeeds || undefined}
                      />
                    </button>
                  ) : null}
                </>
              ) : (
                <p className={styles.needsClear}>
                  {effort && counts ? (
                    <>
                      <Check size={18} strokeWidth={2.6} aria-hidden="true" />
                      {clearWords(side, other, openLeads?.value)}
                      {other ? (
                        <button
                          data-sx-feature="home_needs_other_side"
                          type="button"
                          onClick={() => onSide(other)}
                        >
                          See {SIDE_WORD[other]}
                          <ChevronRight
                            size={14}
                            strokeWidth={2.4}
                            aria-hidden="true"
                          />
                        </button>
                      ) : null}
                    </>
                  ) : (
                    " "
                  )}
                </p>
              )}
              {settled ? (
                <LeadStrip
                  figures={figures.leads
                    .filter(
                      (figure) =>
                        !waiting.some(
                          (need) => NEED_FIGURE[need.key] === figure.key,
                        ),
                    )
                    .sort(
                      (a, b) =>
                        Number(b.key === "open") - Number(a.key === "open"),
                    )}
                />
              ) : null}
              {older ? <OlderNotice count={older} /> : null}
            </div>
          </section>
          {/* The money in the team's leads: after what needs you now on a phone,
            beside the team's numbers on a computer. */}
          <div className={styles.moneyBlock}>{money}</div>
          {mine ? <div className={styles.mineBlock}>{mine}</div> : null}
          {/* Go deeper leaves the New layout's computer Home (owner, desktop
            bench, 12 Dec 2026): Performance, the team and call reports sit
            in the sidebar already. */}
          {calm
            ? null
            : typeof more === "function"
              ? more(effort?.sellers.length ?? 0)
              : more}
        </aside>
      </div>
    </div>
  );
}
