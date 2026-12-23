/**
 * The Outreach view's small words (v1.95): when, what, its delivery state.
 * Pure, so tests read them without a page.
 */
import type { OutreachLeadRow, TouchView } from "./outreach-client";

const TZ = "Asia/Kolkata";

/** Today's date in India, "2026-11-22" (the server's team day). */
export function teamDay(now = Date.now(), back = 0): string {
  const shifted = new Date(now + 330 * 60_000 - back * 86_400_000);
  return shifted.toISOString().slice(0, 10);
}

const CLOCK = new Intl.DateTimeFormat("en-IN", {
  timeZone: TZ,
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});
const DAY = new Intl.DateTimeFormat("en-IN", {
  timeZone: TZ,
  day: "numeric",
  month: "short",
});

/** "Today 11:02 am", "Yesterday 6:40 pm", "20 Nov, 10:15 am". Where a line is
 *  too short it breaks before the time, never inside it. */
export function whenWords(at: string, now = Date.now()): string {
  const { day, comma, clock } = whenParts(at, now);
  return `${day}${comma} ${clock}`;
}

/** The same words apart, for a narrow column: the day over the time. */
export function whenParts(
  at: string,
  now = Date.now(),
): { day: string; comma: "" | ","; clock: string } {
  const teams = teamDay(Date.parse(at));
  const clock = CLOCK.format(new Date(at)).replace(
    /\s?([AP]M)$/i,
    (_, m) => `\u00a0${String(m).toLowerCase()}`,
  );
  if (teams === teamDay(now)) return { day: "Today", comma: "", clock };
  if (teams === teamDay(now, 1)) return { day: "Yesterday", comma: "", clock };
  return { day: DAY.format(new Date(at)), comma: ",", clock };
}

export const CHANNEL_NAMES: Record<string, string> = {
  whatsapp: "WhatsApp",
  sms: "SMS",
  email: "Email",
  call: "Call",
  messenger: "Messenger",
  instagram: "Instagram",
  in_person: "In person",
  other: "Other",
};

const STATUS_WORDS: Record<string, string> = {
  queued: "Waiting",
  opened: "Opened to send",
  sent: "Sent",
  delivered: "Delivered",
  read: "Read",
  failed: "Failed",
  expired: "Not sent",
};

export const statusWords = (status: string) =>
  STATUS_WORDS[status] ??
  status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " ");

/** "45 sec", "4 min", "4 min 20 sec". */
function talkWords(seconds: number): string {
  const min = Math.floor(seconds / 60);
  const sec = Math.round(seconds % 60);
  if (!min) return `${sec} sec`;
  return sec ? `${min} min ${sec} sec` : `${min} min`;
}

/** What was sent, in one short line: the summary, the template or the file;
 *  a call says how it went. */
export function whatWords(touch: TouchView): string {
  if (touch.summary) return touch.summary;
  if (touch.template_name) return `Template: ${touch.template_name}`;
  if (touch.attachment?.name) return touch.attachment.name;
  if (touch.channel === "call") {
    if (touch.call?.outcome === "not_connected") return "Did not pick";
    if (touch.call?.outcome === "connected")
      return touch.call.duration_seconds
        ? `Talked ${talkWords(touch.call.duration_seconds)}`
        : "Picked up";
    return "Call";
  }
  return `${CHANNEL_NAMES[touch.channel] ?? "Message"} message`;
}

/** Whether a touch went past a limit (the guard warned or held it). */
export const pastLimit = (touch: TouchView) =>
  touch.verdict !== "ok" || touch.after_block;

/** How often a lead was reached on each channel, the most used first. Null
 *  when the row holds fewer lines than its count: then only the total is
 *  true. */
export function channelCounts(
  row: Pick<OutreachLeadRow, "touches" | "received">,
): { channel: string; count: number }[] | null {
  if (row.received.length < row.touches) return null;
  const counts = new Map<string, number>();
  for (const touch of row.received)
    counts.set(touch.channel, (counts.get(touch.channel) ?? 0) + 1);
  return [...counts]
    .map(([channel, count]) => ({ channel, count }))
    .sort((a, b) => b.count - a.count);
}

/** Who reached the lead, the latest first, each once. */
export function senderNames(received: readonly TouchView[]): string[] {
  const names: string[] = [];
  for (const touch of [...received].reverse())
    if (touch.by_name && !names.includes(touch.by_name))
      names.push(touch.by_name);
  return names;
}
