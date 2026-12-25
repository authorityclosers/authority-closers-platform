/**
 * "How did it go?" as the seller left it, until it is saved (B03, 10 Dec 2026
 * sweep: Android killed the app 69 times in 30 days while sellers were on a
 * call or half way through the after-call question, and only 32% of call
 * results were finished; "the half-filled result is lost").
 *
 * Every pick on the question (talked or not, what happens next, when, why,
 * the note) is kept twice, per person, workspace and call:
 *
 * - here, in this page's storage, at once, so the next open of the same
 *   question (the lead reloads, the app restarts) starts where they were;
 * - on the phone (app builds with "afterCallKeep"), which writes it to disk
 *   before it answers. The WebView puts its own storage on disk a few seconds
 *   late, so a kill right after a pick could lose the copy here; the phone's
 *   copy is read back at the next launch (restoreAnswerStates) and wins when
 *   it is newer.
 *
 * Only ids, times and the seller's own picks and words; never a number. A
 * save, a skip or the phone forgetting the call removes it, and it ages out
 * with the phone's copy (3 days). Nothing about how the question looks
 * changes: it simply opens with the picks already made.
 */

import {
  answerDoneOnPhone,
  inPhoneApp,
  keepAnswerOnPhone,
  readAnswersOnPhone,
} from "./native-phone";

const KEY = "sx-after-call-state:v1";
/** The phone keeps its copy as long (AfterCallRules.KEEP_MS). */
export const ANSWER_KEEP_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_ROWS = 40;
/** A restored copy arrived from the phone: an open question may take it. */
export const ANSWER_STATE_EVENT = "sx:after-call-state";

/** The picks, as plain values; the question checks each against the lead it opens on. */
export type AnswerPicks = Readonly<{
  talk?: "talked" | "missed" | null;
  reason?: string | null;
  quick?: boolean;
  nextId?: string | null;
  allStages?: boolean;
  stage?: string | null;
  step?: string | null;
  next?: string;
  /** The next call's time was picked by the seller, not left as it opened. */
  nextChosen?: boolean;
  retry?: string | null;
  custom?: string;
  closeReason?: string | null;
  closeNote?: string;
  openReason?: string | null;
  meeting?: Readonly<{
    pick: string | null;
    custom: string;
    mode: string | null;
    link: string;
    location: string;
  }>;
  deal?: string;
  note?: string;
  /** "Interested in", and whether it was typed under Other. */
  interest?: string | null;
  interestOther?: boolean;
  /** "Did a price come up?", and its amount as typed. */
  priceSaid?: string | null;
  priceText?: string;
  /** The lead's stage and step when the picks were made: a moved lead starts fresh. */
  leadStage?: string | null;
  leadStep?: string | null;
}>;

type Row = Readonly<{
  identity: string;
  key: string;
  leadId: string;
  appCallId?: string;
  startedMs?: number;
  savedAt: number;
  state: AnswerPicks;
}>;

/** Which call's question: its app call id, else its start, else a "Log a call". */
export function answerKey(
  leadId: string,
  call: { appCallId?: string; startedMs?: number } | null | undefined,
): string {
  const which = call?.appCallId
    ? call.appCallId
    : call?.startedMs
      ? String(call.startedMs)
      : "log";
  return `${leadId}:${which}`;
}

const text = (value: unknown): value is string => typeof value === "string";
const textOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

/** Only well-formed picks survive a read; anything else is dropped, never guessed. */
export function parsePicks(raw: unknown): AnswerPicks {
  if (!raw || typeof raw !== "object") return {};
  const value = raw as Record<string, unknown>;
  const picks: Record<string, unknown> = {};
  if (value.talk === "talked" || value.talk === "missed" || value.talk === null)
    picks.talk = value.talk;
  for (const key of [
    "reason",
    "nextId",
    "stage",
    "step",
    "retry",
    "closeReason",
    "openReason",
    "leadStage",
    "leadStep",
    "interest",
    "priceSaid",
  ] as const)
    if (key in value && textOrNull(value[key])) picks[key] = value[key];
  for (const key of [
    "next",
    "custom",
    "closeNote",
    "deal",
    "note",
    "priceText",
  ] as const)
    if (text(value[key])) picks[key] = value[key];
  for (const key of [
    "quick",
    "allStages",
    "interestOther",
    "nextChosen",
  ] as const)
    if (typeof value[key] === "boolean") picks[key] = value[key];
  const meeting = value.meeting as Record<string, unknown> | null | undefined;
  if (
    meeting &&
    typeof meeting === "object" &&
    textOrNull(meeting.pick) &&
    text(meeting.custom) &&
    textOrNull(meeting.mode) &&
    text(meeting.link) &&
    text(meeting.location)
  )
    picks.meeting = {
      pick: meeting.pick,
      custom: meeting.custom,
      mode: meeting.mode,
      link: meeting.link,
      location: meeting.location,
    };
  return picks as AnswerPicks;
}

function isRow(value: unknown): value is Row {
  const row = value as Partial<Row> | null;
  return (
    !!row &&
    text(row.identity) &&
    !!row.identity &&
    text(row.key) &&
    !!row.key &&
    text(row.leadId) &&
    typeof row.savedAt === "number" &&
    !!row.state &&
    typeof row.state === "object"
  );
}

function readAll(): Row[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter(isRow) : [];
  } catch {
    return [];
  }
}

function writeAll(rows: Row[], now: number) {
  const kept = rows
    .filter((row) => now - row.savedAt <= ANSWER_KEEP_MS)
    .sort((a, b) => b.savedAt - a.savedAt)
    .slice(0, MAX_ROWS);
  try {
    if (kept.length) localStorage.setItem(KEY, JSON.stringify(kept));
    else localStorage.removeItem(KEY);
  } catch {
    // Storage blocked or full: the phone's copy still holds it.
  }
}

/** The picks kept for this call, while they still count; null when none. */
export function readAnswerState(
  identity: string | null,
  key: string,
  now = Date.now(),
): (AnswerPicks & { savedAt: number }) | null {
  if (!identity) return null;
  const row = readAll().find(
    (item) => item.identity === identity && item.key === key,
  );
  if (!row || now - row.savedAt > ANSWER_KEEP_MS) return null;
  return { ...parsePicks(row.state), savedAt: row.savedAt };
}

/** Keep the picks as they are now: here at once, and on the phone, on disk. */
export function keepAnswerState(
  identity: string | null,
  call: Readonly<{
    key: string;
    leadId: string;
    appCallId?: string;
    startedMs?: number;
  }>,
  state: AnswerPicks,
  now = Date.now(),
): void {
  if (!identity) return;
  const row: Row = {
    identity,
    key: call.key,
    leadId: call.leadId,
    ...(call.appCallId ? { appCallId: call.appCallId } : {}),
    ...(call.startedMs ? { startedMs: call.startedMs } : {}),
    savedAt: now,
    state: parsePicks(state),
  };
  writeAll(
    [
      ...readAll().filter(
        (item) => !(item.identity === identity && item.key === call.key),
      ),
      row,
    ],
    now,
  );
  if (inPhoneApp()) void keepAnswerOnPhone(row);
}

/** Saved, skipped or no longer this seller's: the kept picks go, here and on the phone. */
export function clearAnswerState(identity: string | null, key: string): void {
  if (!identity) return;
  writeAll(
    readAll().filter(
      (item) => !(item.identity === identity && item.key === key),
    ),
    Date.now(),
  );
  if (inPhoneApp()) void answerDoneOnPhone(identity, key);
}

/**
 * At launch and on return to the app: the phone's copies that are newer than
 * this page's (the page's own write didn't reach the disk before Android
 * killed the app) replace them. Returns how many were taken.
 */
export async function restoreAnswerStates(
  identity: string | null,
  now = Date.now(),
): Promise<number> {
  if (!identity || !inPhoneApp()) return 0;
  const phone = parsePhoneRows(await readAnswersOnPhone(identity)).filter(
    (row) => row.identity === identity && now - row.savedAt <= ANSWER_KEEP_MS,
  );
  if (!phone.length) return 0;
  const here = readAll();
  let taken = 0;
  const merged = [...here];
  for (const row of phone) {
    const at = merged.findIndex(
      (item) => item.identity === identity && item.key === row.key,
    );
    if (at >= 0 && merged[at].savedAt >= row.savedAt) continue;
    const next: Row = { ...row, state: parsePicks(row.state) };
    if (at >= 0) merged[at] = next;
    else merged.push(next);
    taken++;
  }
  if (!taken) return 0;
  writeAll(merged, now);
  if (typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent(ANSWER_STATE_EVENT));
  return taken;
}

/** The phone's rows as the bridge returns them (tests and the bridge parser). */
export function parsePhoneRows(raw: unknown): Row[] {
  return Array.isArray(raw) ? raw.filter(isRow) : [];
}
