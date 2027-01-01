"use client";

/**
 * "4 calls today have no recording · Fix" (competitor teardown #13, 1 Nov
 * 2026): one line at the top of Calls and Reports, never a card floating over
 * a call or the follow-ups, and never on Home, whose Tried row already carries
 * the count. Owner, 30 Oct 2026 (fix 5): a connected call with no recording
 * two minutes after it ended tells the seller how to fix it.
 *
 * The server counts the seller's own connected lead calls with no recording,
 * from the same calls Home counts as Tried (call_ai/missing_recordings.py), so
 * the calls made never show beside "Tried 0"; the lead calls the seller
 * answered are counted beside them, and the line says how many came in. The
 * count opens the calls themselves, and a call whose recording the phone found
 * says so; Fix opens the setup at the step that fails on this phone
 * (capture-setup-rules.ts failingStep), or phone setup's call history screen
 * when only that is missing, unless every recording was found.
 *
 * The bell's reminder opens Calls at its own day, ?no-recording=2026-10-30
 * (phone personas ph1-27, 1 Nov 2026: its See why did nothing): the line then
 * names that day, as the bell does, with its calls listed.
 *
 * While "Analyse my calls automatically" is still to choose, the line once a
 * day says what that costs instead (owner, 3 Nov 2026): "3 calls today could
 * have had a coaching report · Turn on · Not now". With uploads off those are
 * the same calls, still on the phone. Turn on opens the checklist's consent
 * row with its sealed words (Settings on the web); Not now keeps it away a
 * week (leads/auto-start.ts).
 *
 * It never pushes a list someone is already reading (22 Dec 2026): the count
 * of the day is drawn with the page, from what this phone last heard, and a
 * first answer that arrives once the page has settled waits for its next
 * opening. A line that is there changes its words in its own place.
 */

import { useCompanyApp } from "../company-app";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  askOpen,
  AUTO_ANALYSIS_SETTINGS_HREF,
  markNudged,
  notNow,
  nudgeDue,
} from "../leads/auto-start";
import {
  captureForSetup,
  inPhoneApp,
  onPhoneSignal,
  setupStatus,
} from "../leads/native-phone";
import { readAutoAnalysis } from "../settings/auto-analysis-client";
import { SlideText } from "../report-library/call-parts";
import { useWorkspaceAccess } from "../workspace-access";
import {
  readMissingRecordings,
  type MissingRecordings,
} from "./capture-setup-client";
import { openCaptureSetup } from "./capture-setup-gate";
import {
  failingStep,
  onlyCallHistoryMissing,
  phoneFacts,
} from "./capture-setup-rules";
import own from "./capture-setup.module.css";
import { unrecorded } from "./missing-words";
import { askConsent, openSetupStep } from "./permissions-gate";
import { noCallsKey, readKey } from "./setup-walk-steps";

const EVERY_MS = 120_000;
/** After this the page is being read: a line that isn't there yet waits. */
const SETTLES_MS = 1_000;
/** The day's count, kept so the next opening draws the line with the page. */
const LAST_KEY = "sx.recordingLine.today";
/** The bell's reminder: Calls, at that day's calls without a recording. */
export const DAY_PARAM = "no-recording";

/** Today in India, the day the server counts. */
function today(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

/** The day the bell's reminder asked for, when it isn't today. */
function askedDay(): string | null {
  if (typeof window === "undefined") return null;
  const day = new URLSearchParams(window.location.search).get(DAY_PARAM);
  return day && /^\d{4}-\d{2}-\d{2}$/.test(day) && day !== today() ? day : null;
}

/** "30 Oct", as the bell names the day. */
function dayName(day: string): string {
  return new Date(`${day}T12:00:00+05:30`).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    timeZone: "Asia/Kolkata",
  });
}

/**
 * "4 calls today have no recording", or the bell's "30 Oct: 4 calls had no
 * recording"; ", 2 of them incoming" when the lead called.
 */
export function missingWords(
  made: number,
  day: string | null,
  incoming = 0,
): string {
  const said = unrecorded(made, incoming);
  if (!said) return "";
  if (day) return `${dayName(day)}: ${said.calls} had no recording${said.part}`;
  return `${said.calls} today ${said.one ? "has" : "have"} no recording${said.part}`;
}

const clock = (at: string) =>
  new Date(at).toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  });

const talk = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** "3 calls today could have had a coaching report" (owner, 3 Nov 2026). */
export function nudgeWords(calls: number): string {
  return `${calls === 1 ? "1 call" : `${calls} calls`} today could have had a coaching report`;
}

/** The day's gentle ask, in the line's place: Turn on, or Not now for a week. */
export function ConsentNudge({
  calls,
  onTurnOn,
  onNotNow,
}: {
  calls: number;
  onTurnOn: () => void;
  onNotNow: () => void;
}) {
  return (
    <section className={own.missingLine} aria-label="Automatic analysis">
      <p>
        <span>{nudgeWords(calls)}</span>
        <span aria-hidden="true">·</span>
        {inPhoneApp() ? (
          <button
            data-sx-feature="capture_setup_recording_check_turn_on"
            type="button"
            data-fix=""
            onClick={onTurnOn}
          >
            Turn on
          </button>
        ) : (
          <Link
            data-sx-feature="capture_setup_recording_check_turn_on"
            href={AUTO_ANALYSIS_SETTINGS_HREF}
            onClick={onTurnOn}
          >
            Turn on
          </Link>
        )}
        <span aria-hidden="true">·</span>
        <button
          data-sx-feature="capture_setup_recording_check_not_now"
          type="button"
          onClick={onNotNow}
        >
          Not now
        </button>
      </p>
    </section>
  );
}

/**
 * Fix: the setup, at the step that fails on this phone; on the web, "open the
 * app". `company` is the workspace on screen: call history is asked for only
 * there, and never on a phone its seller doesn't call from.
 */
export async function fixRecording(company = true) {
  const [status, capture] = inPhoneApp()
    ? await Promise.all([setupStatus(), captureForSetup()])
    : [null, null];
  const phone = phoneFacts(status, capture);
  if (
    company &&
    phone &&
    onlyCallHistoryMissing(phone) &&
    readKey(noCallsKey(phone.device)) !== "1"
  )
    openSetupStep("call_log");
  else openCaptureSetup(failingStep(phone));
}

/** The calls made that the line counts: none beside Home's "Tried 0" today. */
const madeOf = (missing: MissingRecordings, day: string | null) =>
  day || missing.tried > 0 ? missing.calls : 0;

/** Every call the line counts, made and answered. */
const allOf = (missing: MissingRecordings, day: string | null) =>
  madeOf(missing, day) + missing.incoming;

/** The line: the count opens the calls themselves, Fix the step that fails. */
export function MissingLine({
  missing,
  day = null,
  arrived = false,
  onFix = fixRecording,
}: {
  missing: MissingRecordings;
  /** A past day the bell's reminder asked for: named, its calls listed. */
  day?: string | null;
  /** The recordings arrived while the line was on the page: it says so in its place. */
  arrived?: boolean;
  onFix?: () => void | Promise<void>;
}) {
  const [open, setOpen] = useState(day !== null);
  const complete = missing.calls + missing.incoming === 0;
  // The bell's day, after its recordings arrived: say so, never a dead end.
  if (complete && (day || arrived))
    return (
      <section className={own.missingLine} data-state="fine">
        <p role="status">
          {day
            ? `${dayName(day)}: every call has its recording now`
            : "Every call today has its recording now"}
        </p>
      </section>
    );
  if (allOf(missing, day) === 0) return null;
  // Every recording was found: this phone records, so nothing on it needs a fix.
  const found = missing.refused >= allOf(missing, day);
  const [first, part] = missingWords(
    madeOf(missing, day),
    day,
    missing.incoming,
  ).split(", ");
  return (
    <section className={own.missingLine} aria-label="Calls without a recording">
      <p>
        <button
          data-sx-feature="capture_setup_recording_check_open"
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {first}
          {part ? (
            <>
              , <span data-part="">{part}</span>
            </>
          ) : null}
        </button>
        {found ? null : (
          <>
            <span aria-hidden="true">·</span>
            <button
              data-sx-feature="capture_setup_recording_check_fix"
              type="button"
              data-fix=""
              onClick={() => void onFix()}
            >
              Fix
            </button>
          </>
        )}
      </p>
      {open && missing.items.length ? (
        <ul>
          {missing.items.map((item) => (
            <li key={item.event_id}>
              <Link
                data-sx-feature="capture_setup_recording_check_leads_open"
                href={`/leads?lead=${encodeURIComponent(item.lead_id)}`}
              >
                <SlideText>{item.lead_name ?? "A lead"}</SlideText>
              </Link>
              <small>
                {item.incoming ? "Incoming · " : ""}
                {clock(item.at)} · {talk(item.seconds)}
              </small>
              {item.refused ? (
                <small data-why="">
                  Found, not attached: add it on the lead
                </small>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** What the line says: the calls it counts, and whether it asks instead. */
type Said = Readonly<{
  missing: MissingRecordings;
  /** The India day it counts. */
  on: string;
  ask: boolean;
  /** It was on the page when the last recording arrived. */
  arrived?: boolean;
}>;

/** Today's line has something to say: calls made or answered have no recording. */
const speaks = (said: Pick<Said, "missing"> | null): boolean =>
  !!said && allOf(said.missing, null) > 0;

/** The line is on the page: with its count, or saying the last one arrived. */
const shows = (said: Said | null): boolean =>
  speaks(said) || said?.arrived === true;

/** What the line counted earlier today for this person: counts, never names. */
function saidToday(who: string): Said | null {
  try {
    const last: unknown = JSON.parse(localStorage.getItem(LAST_KEY) ?? "null");
    if (typeof last !== "object" || last === null) return null;
    const { calls, incoming, refused, tried, ask, day, person } =
      last as Record<string, unknown>;
    if (person !== who || day !== today()) return null;
    if (!Number.isInteger(calls) || !Number.isInteger(tried)) return null;
    return {
      missing: {
        calls: calls as number,
        // Not kept before answered calls were counted.
        incoming: Number.isInteger(incoming) ? (incoming as number) : 0,
        refused: Number.isInteger(refused) ? (refused as number) : 0,
        tried: tried as number,
        latest_at: null,
        items: [],
      },
      on: day,
      ask: ask === true && askOpen(),
    };
  } catch {
    return null;
  }
}

function keepToday(who: string, { missing, ask, on }: Said) {
  try {
    localStorage.setItem(
      LAST_KEY,
      JSON.stringify({
        person: who,
        day: on,
        calls: missing.calls,
        incoming: missing.incoming,
        refused: missing.refused,
        tried: missing.tried,
        ask,
      }),
    );
  } catch {
    // Private windows: the line arrives with its answer, as before.
  }
}

const nothingToWatch = () => () => undefined;

/** False on the server and while its page is being taken over, true from then
 *  on: the server cannot know what this device kept, so the kept line joins
 *  right after, and the page is the same on both sides until it does. */
const useOnDevice = () =>
  useSyncExternalStore(
    nothingToWatch,
    () => true,
    () => false,
  );

/** Calls and Reports: the seller's own calls without a recording, today or the bell's day. */
export function RecordingLine() {
  if (useCompanyApp()) return null;
  return <LegacyRecordingLine />;
}

function LegacyRecordingLine() {
  const access = useWorkspaceAccess();
  const who =
    access?.authenticated === true &&
    access.status === "ready" &&
    access.context !== null
      ? `${access.context.tenantId}:${access.context.personId}`
      : null;
  const [day] = useState(askedDay);
  const onDevice = useOnDevice();
  return who && onDevice ? <OwnLine key={who} who={who} day={day} /> : null;
}

/** One person's line. It opens with what this phone last heard today. */
function OwnLine({ who, day }: { who: string; day: string | null }) {
  const [said, setSaid] = useState<Said | null>(() =>
    day ? null : saidToday(who),
  );
  const openedAt = useRef<number | null>(null);
  // Read only once the line has calls to name; the ask is decided once a visit.
  const ask = useRef<boolean | null>(null);
  const asking = useRef(false);

  const asks = speaks(said) && said?.ask === true;
  useEffect(() => {
    asking.current = asks;
    // The day's one ask is on the page: never again today.
    if (asks) markNudged();
  }, [asks]);

  useEffect(() => {
    openedAt.current ??= performance.now();
    const controller = new AbortController();
    // A line that waited takes its place while nobody is reading the list:
    // as the page is left (a kept tab comes back with it) or the app returns.
    const opens = () =>
      setSaid((was) =>
        day || (speaks(was) && was?.on === today()) ? was : saidToday(who),
      );
    const read = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const missing = await readMissingRecordings(
          controller.signal,
          day ?? undefined,
        );
        const on = day ?? today();
        if (!day && ask.current === null && speaks({ missing }))
          ask.current = await readAutoAnalysis(controller.signal).then(
            (view) =>
              // Already asked on this page: it stays until it is answered.
              asking.current
                ? !view.can_start && view.state === "ask"
                : nudgeDue(view),
            () => asking.current,
          );
        if (controller.signal.aborted) return;
        const next: Said = { missing, on, ask: ask.current === true };
        if (!day) keepToday(who, next);
        const settled =
          performance.now() - (openedAt.current ?? 0) >= SETTLES_MS;
        setSaid((was) => {
          if (day) return next;
          if (shows(was) && was?.on === on)
            return speaks(next) ? next : { ...next, arrived: true };
          return settled && !shows(was) ? was : next;
        });
      } catch {
        // A failed read shows nothing; the next one tries again.
      }
    };
    void read();
    const timer = window.setInterval(() => void read(), EVERY_MS);
    const stop = onPhoneSignal((event) => {
      if (event !== "resume") return;
      opens();
      void read();
    });
    return () => {
      controller.abort();
      window.clearInterval(timer);
      stop();
      opens();
    };
  }, [who, day]);

  if (!said) return null;
  if (asks) {
    const answered = () => {
      ask.current = false;
      setSaid((was) => was && { ...was, ask: false });
    };
    return (
      <ConsentNudge
        calls={allOf(said.missing, day)}
        onTurnOn={() => {
          if (inPhoneApp()) askConsent();
          answered();
        }}
        onNotNow={() => {
          notNow();
          answered();
        }}
      />
    );
  }
  return (
    <MissingLine missing={said.missing} day={day} arrived={said.arrived} />
  );
}
