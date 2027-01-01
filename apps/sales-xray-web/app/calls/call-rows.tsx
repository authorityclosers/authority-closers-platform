"use client";

/**
 * Call rows: one way to show a call wherever calls are listed, on Calls (Your
 * calls) and on Home (Recent), owner 27 Oct 2026: "really hard for her to see
 * who she called". Each row has the lead's name with capitals, who called whom
 * and for how long (missed calls in red), the time, and a Report chip when the
 * call has one. A tap opens the Report, or else the lead at that call. Phone
 * calls come from My work's read; saved calls from the calls list.
 *
 * On Calls (`states`) the chip says where the report is (after-call spec,
 * owner 11 Dec 2026): Open report, Ready in ~2 min, Short call or No
 * recording, from the server's report state on each call row.
 */

import {
  AudioLines,
  FileText,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  PhoneOutgoing,
  Upload,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";

import { storyHref, type LibrarySubmission } from "../acquisition-client";
import { callTitle } from "../call-label";
import { displayName } from "../display-name";
import { late } from "../ui/late";
import { handOverLead } from "../leads/lead-handoff";
import {
  isCallsMonth,
  LeadsError,
  readActivity,
  readDayCalls,
  type ActivityItem,
  type ActivityPage,
  type CallsMonth,
  type LeadEvent,
} from "../leads/leads-client";
import { clockTime } from "../leads/phone-call-text";
import { useAppRouter } from "../shell/app-router";
import { Avatar } from "../ui/kit";
import { useReadingPoll } from "./ready-poll";
import {
  OPEN_FILL,
  SCREEN_READER_ONLY,
  WAIT_FILL,
  readCallReady,
  readyChip,
  soonestReading,
  type CallReady,
} from "./ready-state";
import { SlideText } from "../report-library/call-parts";
import { VoiceMark } from "../voice-stage/voice-mark";
import styles from "./phone-calls.module.css";

// A row with a report or a final chip never needs the recording tools on Home.
const AutoCaptureState = late(() =>
  import("../leads/auto-capture-state").then(
    (module) => module.AutoCaptureState,
  ),
);

/** "You called · 3:12", "They called · 1:05", "Missed call": the seller's
 *  side. Where the seconds came from when the read says, and "outcome
 *  unknown" when the phone never said how a dial went (owner and Dipak, 2 Nov
 *  2026). `caller`: who made a call out. */
/** A call the phone couldn't tell the end of, in its seller's own answer:
 *  "talked to them: Interested" or "not connected: did not pick", as the lead
 *  says it. The phone's evidence, when there is some, wins. */
function answerLine(answer: LeadEvent): string {
  return answer.connected
    ? `talked to them${answer.stage_label ? `: ${answer.stage_label}` : ""}`
    : `not connected${answer.reason_label ? `: ${answer.reason_label.toLowerCase()}` : ""}`;
}

/**
 * Each call's own answer: the first one its seller logged on that lead after
 * it, before the lead's next call (Redmi QA, 10 Nov 2026: a call answered
 * "We talked · Interested" still read "outcome unknown" on Calls). An undone
 * answer counts nowhere.
 */
export function answersFor(
  items: readonly ActivityItem[],
): Map<string, LeadEvent> {
  const byLead = new Map<string, ActivityItem[]>();
  for (const item of items) {
    const kind = item?.event?.kind;
    if (!item?.lead_id || (kind !== "call" && kind !== "result")) continue;
    if (item.event.answer_undone) continue;
    const list = byLead.get(item.lead_id) ?? [];
    list.push(item);
    byLead.set(item.lead_id, list);
  }
  const answers = new Map<string, LeadEvent>();
  for (const list of byLead.values()) {
    let open: ActivityItem | null = null;
    for (const item of [...list].sort(
      (a, b) => Date.parse(a.event.at) - Date.parse(b.event.at),
    )) {
      if (item.event.kind === "call") open = item;
      else if (open) {
        answers.set(open.event_id, item.event);
        open = null;
      }
    }
  }
  return answers;
}

export function callLine(
  event: LeadEvent,
  caller = "You",
  answer: LeadEvent | null = null,
): string {
  const talk = event.duration_seconds ? clockTime(event.duration_seconds) : "";
  const from =
    event.seconds_from === "recording"
      ? " from the phone's recording"
      : event.seconds_from === "call_log"
        ? " from call history"
        : "";
  switch (event.direction) {
    case "incoming":
      return talk ? `They called · ${talk}${from}` : "They called";
    case "missed":
      return "Missed call";
    case "rejected":
      return "You cut their call";
    case "blocked":
      return "Blocked call";
    default:
      if (event.simulated) return "Sample call";
      if (event.outcome === "unknown")
        return answer
          ? `${caller} called · ${answerLine(answer)}`
          : `${caller} called · outcome unknown`;
      if (talk) return `${caller} called · ${talk}${from}`;
      return event.via === "phone" || event.outcome === "not_connected"
        ? `${caller} called · no answer`
        : `${caller} called`;
  }
}

/** Home's line for a call: its outcome in a word or two, with its length
 *  when it connected (Dipak's picture, 2 Nov 2026: "Connected · 11:20 AM";
 *  the time is the row's own). Calls says where the seconds came from. */
export function outcomeLine(event: LeadEvent): string {
  const talk = event.duration_seconds ? clockTime(event.duration_seconds) : "";
  switch (event.direction) {
    case "incoming":
      return talk ? `They called · ${talk}` : "They called";
    case "missed":
      return "Missed call";
    case "rejected":
      return "You cut their call";
    case "blocked":
      return "Blocked call";
  }
  if (event.simulated) return "Sample call";
  if (event.outcome === "unknown") return "Outcome unknown";
  if (talk) return `Connected · ${talk}`;
  if (event.outcome === "connected") return "Connected";
  return event.outcome === "not_connected" || event.via === "phone"
    ? "No answer"
    : "Called";
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** "Today", "Yesterday", or "Monday 26 Oct". */
export function dayLabel(at: string, now: Date = new Date()): string {
  const day = new Date(at);
  if (sameDay(day, now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(day, yesterday)) return "Yesterday";
  // "Friday, 18 Dec", in the app's words whatever the phone's language is.
  return day.toLocaleDateString("en-IN", {
    weekday: "long",
    day: "numeric",
    month: "short",
  });
}

/** "2:18 pm", as every other screen writes a time, whatever the phone's own
 * language setting. */
export const clock = (at: string) =>
  new Date(at).toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
  });

/** Without day headings: the time today, else "Yesterday" or the weekday. */
export function shortWhen(at: string, now: Date = new Date()): string {
  const day = dayLabel(at, now);
  if (day === "Today") return clock(at);
  if (day === "Yesterday") return day;
  return new Date(at).toLocaleDateString("en-IN", { weekday: "short" });
}

/** Moves to a screen in the app, or loads it where no app router is mounted
 *  (tests, static previews): next/navigation's useRouter throws there. */
export function useGo(): (href: string) => void {
  const router = useAppRouter();
  return useCallback(
    (href: string) => {
      if (router) router.push(href);
      else window.location.assign(href);
    },
    [router],
  );
}

/** A call as a row shows it, from the phone's call log or the calls list. */
export type CallRow = {
  key: string;
  /** Display-ready: capitals, or the call's own name. */
  name: string;
  at: string;
  line: string;
  kind: "outgoing" | "incoming" | "missed" | "blocked" | "saved";
  /** The saved call whose Report a tap opens, or null. */
  report: string | null;
  leadId: string | null;
  /** A connected phone call with a lead: it shows its way to a Report (dialled → report ready). */
  talked?: boolean;
  /** Where its report is, as the server says (phone call rows only). */
  ready?: CallReady | null;
};

export function rowFromActivity(
  item: ActivityItem,
  /** Its seller's answer, when the phone couldn't tell (answersFor). */
  answer: LeadEvent | null = null,
): CallRow {
  const direction = item.event.direction;
  return {
    key: item.event_id,
    name: displayName(item.lead_name),
    at: item.event.at,
    line: callLine(item.event, "You", answer),
    kind:
      direction === "missed" || direction === "rejected"
        ? "missed"
        : direction === "incoming" || direction === "blocked"
          ? direction
          : "outgoing",
    report: item.event.submission_id ?? null,
    leadId: item.lead_id,
    talked:
      Boolean(item.event.duration_seconds) &&
      !item.event.simulated &&
      (direction === "outgoing" || direction === "incoming" || !direction),
    ready: readCallReady(item.report),
  };
}

/** A seller's or the team's call: who made it, by their first name. */
export function rowFromTheirs(
  item: ActivityItem,
  answer: LeadEvent | null = null,
): CallRow {
  const caller = item.event.actor_name
    ? displayName(item.event.actor_name).split(" ")[0]
    : "A seller";
  return {
    ...rowFromActivity(item, answer),
    line: callLine(item.event, caller, answer),
  };
}

/** Calls opened from a number (owner, 2 Nov 2026): one day's calls, the last
 *  7 days' or a whole month's, the viewer's own, a seller's or the team's, one side's, with one
 *  outcome; the calls they missed, or the ones without a recording. */
export type CallsFilter = {
  day: "today" | "yesterday" | "week" | CallsMonth;
  person: string | null;
  team: boolean;
  side: "inbound" | "cold" | null;
  outcome:
    | "connected"
    | "not_connected"
    | "unknown"
    | "known"
    | "missed"
    | "no_recording"
    | null;
};

const DAYS = ["today", "yesterday", "week"] as const;
const OUTCOMES = [
  "connected",
  "not_connected",
  "unknown",
  "known",
  "missed",
  "no_recording",
] as const;

/** The filter in Calls' address, or null without one (the week's calls). */
export function callsFilter(params: URLSearchParams): CallsFilter | null {
  const asked = params.get("day");
  const day = isCallsMonth(asked)
    ? asked
    : DAYS.find((value) => value === asked);
  if (!day) return null;
  const side = params.get("side");
  const outcome = params.get("outcome");
  return {
    day,
    person: params.get("person"),
    team: params.get("team") === "1",
    side: side === "cold" || side === "inbound" ? side : null,
    outcome: OUTCOMES.find((value) => value === outcome) ?? null,
  };
}

// Not calls out (the store's NOT_OUT): every number that opens Calls counts calls out.
const NOT_OUT = new Set(["incoming", "missed", "rejected", "blocked"]);

/** Whether the filter counts this call: a call out, as the number that opened
 *  it, except where the number counts missed calls. */
export function inFilter(item: ActivityItem, filter: CallsFilter): boolean {
  if (filter.side && item.side && item.side !== filter.side) return false;
  // Not picked up, or cut by the seller: as the number counts them.
  if (filter.outcome === "missed")
    return ["missed", "rejected"].includes(item.event.direction ?? "");
  if (NOT_OUT.has(item.event.direction ?? "")) return false;
  if (filter.outcome === "no_recording")
    return readCallReady(item.report)?.state === "no_recording";
  const outcome = item.event.outcome;
  if (filter.outcome === "known") return outcome !== "unknown";
  return filter.outcome === null || outcome === filter.outcome;
}

const OUTCOME_WORDS: Record<NonNullable<CallsFilter["outcome"]>, string> = {
  connected: "connected",
  not_connected: "not connected",
  unknown: "outcome unknown",
  known: "outcome known",
  missed: "missed",
  no_recording: "no recording",
};
const DAY_WORDS: Record<Exclude<CallsFilter["day"], CallsMonth>, string> = {
  today: "Today's calls",
  yesterday: "Yesterday's calls",
  week: "Calls in 7 days",
};

/** "Calls in October", with its year when that isn't this one. */
function monthWords(month: CallsMonth): string {
  const at = new Date(`${month}-15T12:00:00+05:30`);
  const same = at.getFullYear() === new Date().getFullYear();
  return `Calls in ${at.toLocaleDateString("en-GB", {
    month: "long",
    year: same ? undefined : "numeric",
    timeZone: "Asia/Kolkata",
  })}`;
}

/** "Today's calls · outcome unknown". */
export function filterTitle(filter: CallsFilter): string {
  const day = isCallsMonth(filter.day)
    ? monthWords(filter.day)
    : DAY_WORDS[filter.day];
  return filter.outcome ? `${day} · ${OUTCOME_WORDS[filter.outcome]}` : day;
}

export function rowFromSaved(call: LibrarySubmission): CallRow {
  const talk = call.durationSeconds > 0 ? clockTime(call.durationSeconds) : "";
  return {
    key: `saved-${call.id}`,
    name: call.lead
      ? displayName(call.lead.name)
      : callTitle(call.label, "Saved call"),
    at: call.createdAt,
    line: `${call.hasReport ? "Report ready" : call.state === "processing" ? "Analysing" : "Saved call"}${talk ? ` · ${talk}` : ""}`,
    kind: "saved",
    report: call.id,
    leadId: call.lead?.leadId ?? null,
  };
}

/** Phone and saved calls, newest first; a phone call saved for analysis shows once. */
export function mergeCalls(
  phone: readonly CallRow[],
  saved: readonly CallRow[],
): CallRow[] {
  const joined = new Set(phone.map((row) => row.report).filter(Boolean));
  return [...phone, ...saved.filter((row) => !joined.has(row.report))].sort(
    (a, b) => Date.parse(b.at) - Date.parse(a.at),
  );
}

/** Each event once (as My work: an older page can repeat a few), without
 *  importing My work and the lead page with it. */
function uniqueEvents(items: readonly ActivityItem[]): ActivityItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (!item || seen.has(item.event_id)) return false;
    seen.add(item.event_id);
    return true;
  });
}

/** This week's calls, newest first, each once; nothing from an odd answer. */
export function weekCalls(items: unknown): ActivityItem[] {
  if (!Array.isArray(items)) return [];
  return uniqueEvents(items as ActivityItem[]).filter(
    (item) => item?.event?.kind === "call",
  );
}

export type WeekActivity =
  | { status: "loading" }
  | {
      status: "ready";
      items: ActivityItem[];
      more: boolean;
      /** A number's calls: where the next ones start, or null at the end. */
      before?: string | null;
      /** Its next pages are on their way by themselves. */
      reading?: boolean;
    }
  | { status: "error" }
  // Outside an organisation, or signed out.
  | { status: "off" };

/** A day's calls, every page of them (a team's day can run past one). A long
 *  week stops after five and goes on from `before` when asked for more.
 *  `onPart`: told what is read so far, while more pages are on their way. */
async function dayCalls(
  filter: CallsFilter,
  signal: AbortSignal | undefined,
  from: string | null = null,
  onPart?: (part: ActivityPage) => void,
): Promise<ActivityPage> {
  const items: ActivityItem[] = [];
  let before: string | null = from;
  for (let page = 0; page < 5; page += 1) {
    const read: ActivityPage = await readDayCalls(
      filter.day,
      { ...filter, connected: filter.outcome === "connected" },
      before,
      signal,
    );
    if (Array.isArray(read?.items)) items.push(...read.items);
    before = read?.next_before ?? null;
    if (!before) break;
    if (page < 4)
      onPart?.({ items: [...items], next_before: before, counts: {} });
  }
  return { items, next_before: before, counts: {} };
}

/** The week's calls, or a day's (Calls opened from a number). */
function readCalls(
  day: CallsFilter["day"] | undefined,
  person: string | null,
  team: boolean,
  outcome: CallsFilter["outcome"],
  signal: AbortSignal,
  onPart?: (part: ActivityPage) => void,
): Promise<ActivityPage> {
  return day
    ? dayCalls({ day, person, team, side: null, outcome }, signal, null, onPart)
    : readActivity("week", null, signal);
}

/** This week's own work (My work's read), once per mount, with a retry;
 *  with a filter, that day's calls (Calls opened from a number). `poll`
 *  (Calls): while a call's report is being made, the calls are read again
 *  quietly, at its estimate then backing off, and not while the page is
 *  hidden (after-call spec, 11 Dec 2026); a quiet read that fails keeps what
 *  shows. */
export function useWeekActivity(
  filter: CallsFilter | null = null,
  poll = false,
): [WeekActivity, () => void, () => Promise<void>] {
  const [state, setState] = useState<WeekActivity>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const day = filter?.day;
  const person = filter?.person ?? null;
  const team = filter?.team ?? false;
  // A month is long: the server lists its connected calls alone.
  const outcome =
    isCallsMonth(day ?? null) && filter?.outcome === "connected"
      ? "connected"
      : null;
  const quiet = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const show = (page: ActivityPage, reading = false) =>
      setState({
        status: "ready",
        items: Array.isArray(page?.items) ? uniqueEvents(page.items) : [],
        more: Boolean(page?.next_before),
        before: page?.next_before ?? null,
        reading,
      });
    // The newest calls show as soon as they are read; a month's next pages
    // come in under them.
    let part: ActivityPage | null = null;
    readCalls(day, person, team, outcome, controller.signal, (page) => {
      if (controller.signal.aborted) return;
      part = page;
      show(page, true);
    }).then(
      (page) => show(page),
      (reason: unknown) => {
        if (reason instanceof DOMException && reason.name === "AbortError")
          return;
        // A later page failed: what shows stays, and Show more goes on there.
        if (part && !controller.signal.aborted) {
          show(part);
          return;
        }
        setState(
          reason instanceof LeadsError &&
            [401, 403, 404].includes(reason.status)
            ? { status: "off" }
            : { status: "error" },
        );
      },
    );
    return () => {
      controller.abort();
      quiet.current?.abort();
    };
  }, [attempt, day, person, team, outcome]);
  const retry = useCallback(() => {
    setState({ status: "loading" });
    setAttempt((value) => value + 1);
  }, []);
  const readQuietly = useCallback(() => {
    quiet.current?.abort();
    const controller = new AbortController();
    quiet.current = controller;
    readCalls(day, person, team, outcome, controller.signal).then(
      (page) => {
        if (controller.signal.aborted) return;
        const items = Array.isArray(page?.items)
          ? uniqueEvents(page.items)
          : [];
        setState((shown) =>
          // More were loaded below: the newest are renewed, the rest stay.
          day && shown.status === "ready" && shown.items.length > items.length
            ? { ...shown, items: uniqueEvents([...items, ...shown.items]) }
            : {
                status: "ready",
                items,
                more: Boolean(page?.next_before),
                before: page?.next_before ?? null,
              },
        );
      },
      () => undefined,
    );
  }, [day, person, team, outcome]);
  /** The number's next calls, under the ones shown; throws when they fail. */
  const before = state.status === "ready" ? (state.before ?? null) : null;
  const next = useCallback(async () => {
    if (!day || !before) return;
    const page = await dayCalls(
      { day, person, team, side: null, outcome },
      undefined,
      before,
    );
    setState((shown) =>
      shown.status === "ready" && shown.before === before
        ? {
            status: "ready",
            items: uniqueEvents([...shown.items, ...page.items]),
            more: Boolean(page.next_before),
            before: page.next_before ?? null,
          }
        : shown,
    );
  }, [day, person, team, outcome, before]);
  const reading =
    poll && state.status === "ready" && !state.reading
      ? soonestReading(
          weekCalls(state.items).map((item) => readCallReady(item.report)),
        )
      : undefined;
  useReadingPoll(reading, readQuietly, state);
  const polling = reading !== undefined;
  useEffect(() => {
    if (!polling) return;
    const again = () => {
      if (document.visibilityState === "visible") readQuietly();
    };
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
  }, [polling, readQuietly]);
  return [state, retry, next];
}

const ICONS: Record<CallRow["kind"], LucideIcon> = {
  outgoing: PhoneOutgoing,
  incoming: PhoneIncoming,
  missed: PhoneMissed,
  blocked: PhoneOff,
  saved: AudioLines,
};

/**
 * `days`: a heading per day (Calls); without, each row says when (Home).
 */
/** The row a seller opened, and where it sat on screen, so Back puts it there
 *  again once the list is back (Redmi QA batch 6, 13 Nov 2026: Back from a
 *  lead opened on Calls landed at the top of the list). In memory only. */
let opened: {
  key: string;
  top: number;
  path: string;
  // When Back first put it there: the list may come twice as it loads.
  since?: number;
} | null = null;
// How long the row is held in place as the page fills in.
const HOLD_MS = 3_000;

export function keepPlace(key: string, row: HTMLElement) {
  opened = {
    key,
    top: row.getBoundingClientRect().top,
    path: window.location.pathname,
  };
}

/** The box that scrolls the row: the nearest that scrolls, else the page. */
function scrollRow(row: HTMLElement, by: number) {
  for (let box = row.parentElement; box; box = box.parentElement) {
    const { overflowY } = getComputedStyle(box);
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      box.scrollHeight > box.clientHeight
    ) {
      box.scrollTop += by;
      return;
    }
  }
  window.scrollBy(0, by);
}

/** Back on the list, the opened row sits where it was; again as the page
 *  fills in, until the seller scrolls or taps themself. `count`: the list's
 *  rows, as a later page may be the one that brings the row. */
export function useOpenedPlace(
  list: RefObject<HTMLOListElement | null>,
  count: number,
) {
  useEffect(() => {
    const kept = opened;
    if (!kept || kept.path !== window.location.pathname) return;
    if (kept.since !== undefined && Date.now() - kept.since > HOLD_MS) {
      opened = null;
      return;
    }
    const find = () =>
      [
        ...(list.current?.querySelectorAll<HTMLElement>("[data-call-key]") ??
          []),
      ].find((row) => row.dataset.callKey === kept.key);
    if (!find()) {
      // Not here yet. Whoever moves the page meanwhile keeps it where it is.
      const leave = () => {
        if (opened === kept) opened = null;
      };
      const moves = ["touchstart", "wheel", "keydown"] as const;
      for (const move of moves)
        window.addEventListener(move, leave, { passive: true });
      return () => {
        for (const move of moves) window.removeEventListener(move, leave);
      };
    }
    kept.since ??= Date.now();
    const place = () => {
      const row = find();
      if (row) {
        const by = row.getBoundingClientRect().top - kept.top;
        if (Math.abs(by) >= 1) scrollRow(row, by);
      }
    };
    place();
    // The page under and above the list fills in after it: each time it
    // grows, and on a few beats, for three seconds. A list that comes again
    // in that time (it loads twice) carries on.
    const grows =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    grows?.observe(document.documentElement);
    grows?.observe(document.body);
    const timers = [250, 800, 1600].map((ms) => window.setTimeout(place, ms));
    const stop = () => {
      grows?.disconnect();
      timers.forEach((timer) => window.clearTimeout(timer));
      window.removeEventListener("touchstart", done);
      window.removeEventListener("wheel", done);
      window.removeEventListener("keydown", done);
    };
    // Held long enough, or the seller moves the page: theirs from now on.
    const done = () => {
      if (opened === kept) opened = null;
      stop();
    };
    timers.push(
      window.setTimeout(done, Math.max(0, kept.since + HOLD_MS - Date.now())),
    );
    window.addEventListener("touchstart", done, { passive: true });
    window.addEventListener("wheel", done, { passive: true });
    window.addEventListener("keydown", done);
    return stop;
  }, [list, count]);
}

/** A row's report chip: the list's own pill, filled green to open a report. */
const CHIP_LOOK = {
  open: { ...OPEN_FILL, display: "inline-flex", alignItems: "center", gap: 4 },
  wait: { ...WAIT_FILL, display: "inline-flex", alignItems: "center", gap: 4 },
} as const;

/** The chip's icon: the report, the call's own voice while it is made, an
 *  upload. A narrow phone (under 375 px) keeps only the report's, so the grey
 *  chips fit beside the call's line without wrapping it (the mock's compact
 *  one). */
function ChipIcon({ ready, narrow }: { ready: CallReady; narrow: boolean }) {
  if (ready.state === "reading")
    return narrow ? null : <VoiceMark className={styles.voice} />;
  const Icon =
    ready.state === "ready"
      ? FileText
      : ready.state === "no_recording" && !narrow
        ? Upload
        : null;
  return Icon ? <Icon size={12} aria-hidden="true" /> : null;
}

const NARROW = "(max-width: 374.98px)";
const watchNarrow = (change: () => void) => {
  const query = window.matchMedia?.(NARROW);
  query?.addEventListener?.("change", change);
  return () => query?.removeEventListener?.("change", change);
};
const isNarrow = () => window.matchMedia?.(NARROW).matches ?? false;

/** A narrow phone, read where the rows are drawn (after their read, never
 *  on the server): the chips' compact look. */
function useNarrow(on: boolean): boolean {
  const narrow = useSyncExternalStore(watchNarrow, isNarrow, () => false);
  return on && narrow;
}

export function CallRows({
  rows,
  now,
  label,
  days = true,
  states = false,
}: {
  rows: readonly CallRow[];
  now: Date;
  label: string;
  days?: boolean;
  /** Calls: each chip says where the call's report is (Open report, Ready
   *  in ~2 min, Short call, No recording); elsewhere the Report chip. */
  states?: boolean;
}) {
  const go = useGo();
  const list = useRef<HTMLOListElement>(null);
  const narrow = useNarrow(states);
  useOpenedPlace(list, rows.length);
  return (
    <ol ref={list} className={styles.list} aria-label={label}>
      {rows.map((row, index) => {
        const Icon = ICONS[row.kind];
        const day = dayLabel(row.at, now);
        const newDay =
          days && (index === 0 || dayLabel(rows[index - 1].at, now) !== day);
        const leadId = row.leadId;
        const chip = states ? readyChip(row.ready, narrow) : null;
        // A ready report opens by the id its state names (one tap).
        const report =
          chip && row.ready?.state === "ready" ? row.ready.id : row.report;
        return (
          <Fragment key={row.key}>
            {newDay ? (
              <li className={styles.day} aria-hidden="true">
                {day}
              </li>
            ) : null}
            <li>
              <Link
                className={styles.row}
                href={report ? storyHref(report) : "/leads"}
                data-sx-action={report ? "report_open" : "lead_open"}
                data-missed={row.kind === "missed" ? "" : undefined}
                data-call-key={row.key}
                data-ready={states ? row.ready?.state : undefined}
                onClick={(click) => {
                  keepPlace(row.key, click.currentTarget);
                  if (report || !leadId) return;
                  click.preventDefault();
                  // Its Back comes back here (Redmi QA R2, 10 Nov 2026).
                  handOverLead(leadId, false, row.at, true);
                  go("/leads");
                }}
              >
                <Avatar name={row.name} size={36} />
                <span className={styles.text}>
                  <strong title={row.name}>
                    <SlideText>{row.name}</SlideText>
                  </strong>
                  <span className={styles.line}>
                    <Icon size={14} aria-hidden="true" />
                    {row.line}
                  </span>
                  {/* The chip at the row's end says "No recording": once. */}
                  {row.talked &&
                  !row.report &&
                  !(states && row.ready?.state === "no_recording") ? (
                    <AutoCaptureState eventId={row.key} links={false} />
                  ) : null}
                </span>
                <span className={styles.end}>
                  <time dateTime={row.at}>
                    {days ? clock(row.at) : shortWhen(row.at, now)}
                  </time>
                  {chip && row.ready ? (
                    <span
                      className={styles.report}
                      style={CHIP_LOOK[chip.tone]}
                    >
                      <ChipIcon ready={row.ready} narrow={narrow} />
                      {chip.label === chip.word ? (
                        chip.word
                      ) : (
                        <>
                          <span aria-hidden="true">{chip.word}</span>
                          <span style={SCREEN_READER_ONLY}>{chip.label}</span>
                        </>
                      )}
                    </span>
                  ) : row.report ? (
                    <span className={styles.report}>Report</span>
                  ) : null}
                </span>
              </Link>
            </li>
          </Fragment>
        );
      })}
    </ol>
  );
}
