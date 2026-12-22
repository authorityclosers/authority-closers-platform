/**
 * What a call in a list says about itself: the day it belongs to, how long it
 * was and when, how it ended and what the Report says happened.
 */
import { callDate } from "../call-status";
import { readyChip } from "../calls/ready-state";
import type { DisplayDates } from "../display-dates";
import type { ReportRow } from "./report-filter";

/** "Today", "Yesterday", "13 Nov": the day groups, newest first. */
export function dayGroups(
  rows: readonly ReportRow[],
  dates: DisplayDates,
): { label: string; rows: ReportRow[] }[] {
  const groups: { label: string; rows: ReportRow[] }[] = [];
  for (const row of rows) {
    const label = callDate(row.createdAt, undefined, dates);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.rows.push(row);
    else groups.push({ label, rows: [row] });
  }
  return groups;
}

/** The verdict word the Report leads its assessment with, if any. */
export function verdictHead(summary: string | null): string | null {
  const at = (summary ?? "").indexOf(":");
  if (at <= 0) return null;
  return (summary ?? "").slice(0, at).trim().toLowerCase();
}

/** Any verdict word, Won and Lost included: the card never shows it. */
const VERDICT =
  /^(follow[- ]?up|meeting|deferred|decision (later|pending)|disqualified|not a fit|no clear next step|won|closed|sale made|deal closed|lost|no sale)/;

/**
 * The assessment without its leading verdict ("Lost: buyer declines…" reads
 * "Buyer declines…"); any other text before a colon is kept, as written.
 */
export function verdictLine(summary: string | null): string | null {
  if (!summary) return null;
  const head = verdictHead(summary);
  if (!head || !VERDICT.test(head)) return summary;
  const rest = summary.slice(summary.indexOf(":") + 1).trim();
  return rest ? rest[0].toLocaleUpperCase() + rest.slice(1) : null;
}

/**
 * Its first sentence, whole: a row says what happened in a line or two and
 * the Report says the rest. A dot after a short word ("Dr.", "Ltd.") or before
 * a number ends no sentence.
 */
export function firstSentence(text: string): string {
  const end = /[^\s.]{4,}[.!?\u0964]["'\u201D\u2019)]?(?=\s+[^\s\d])/u.exec(
    text,
  );
  return end ? text.slice(0, end.index + end[0].length) : text;
}

/**
 * How the Report says the call ended, in one word (sx-redesign 21 Nov 2026).
 * Never Won or Lost: only a person records those, and this is the analysis'
 * own kind, so an AI "closed" or "no sale" shows no chip (AGENTS.md; Codex
 * review on #837, 17 Dec 2026). "future_date" is a decision put off, not a
 * meeting booked.
 */
export const OUTCOME_WORD: Record<string, { word: string; tone: string }> = {
  follow_up: { word: "Follow-up", tone: "action" },
  future_date: { word: "Decision later", tone: "calls" },
  disqualified: { word: "Not a fit", tone: "muted" },
};

/**
 * The report's state, short: Open report, Ready in ~2 min, Short call (from
 * the list's report state, after-call spec 11 Dec 2026); else, as before,
 * Report ready, Analysing, Needs review, … `label`: the words a screen reader
 * hears when the chip's own are shorter.
 */
export function statusWord(row: ReportRow): {
  word: string;
  tone: string;
  label?: string;
} {
  const chip = readyChip(row.report);
  if (chip)
    return {
      word: chip.word,
      tone: chip.tone === "open" ? "open" : "muted",
      ...(chip.label !== chip.word ? { label: chip.label } : {}),
    };
  if (row.ready) return { word: "Report ready", tone: "good" };
  if (row.active) return { word: "Analysing", tone: "calls" };
  if (row.needsReview) return { word: "Needs review", tone: "action" };
  return { word: row.status.split(" · ")[0], tone: "muted" };
}

/** "4 min 12 s", "56 s": the call's own length. */
export function lengthWords(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) return `${Math.max(1, whole)} s`;
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
}

/** "10:40 am" in the reader's zone. */
export function clockWords(
  row: Pick<ReportRow, "createdAt">,
  dates: Pick<DisplayDates, "locale" | "timeZone">,
): string {
  const at = new Date(row.createdAt);
  if (Number.isNaN(at.getTime())) return "";
  return new Intl.DateTimeFormat(dates.locale, {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: dates.timeZone,
  })
    .format(at)
    .replace(
      /\s?([ap])\.?\s?m\.?$/i,
      (_, half: string) => ` ${half.toLowerCase()}m`,
    );
}
