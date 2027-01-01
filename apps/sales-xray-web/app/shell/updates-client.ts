import { isIPhoneApp, namesAndroid } from "../in-app";

export type UpdateNote = Readonly<{
  key: string;
  version: number;
  release_id: string;
  date: string;
  title: string;
  items: string[];
  major: boolean;
  draft: boolean;
  seen: boolean;
  published_at: string | null;
}>;
export type UpdateNotification = Readonly<{
  id: string;
  kind:
    | "updates"
    | "report_ready"
    | "analysis_paused"
    | "invite_received"
    | "bug_solved"
    // A lead given to you, by the lead rules or a manager (27 Oct 2026).
    | "lead_assigned"
    // A lead that came in by itself, for owners, admins and managers (17 Nov 2026).
    | "lead_new"
    // The founder answered Founders Brain questions (18 Dec 2026); two lines.
    | "founders_brain"
    | "task_given"
    // A chat AI left to a person, or an answer that didn't go.
    | "ai_reply"
    // WhatsApp approved, refused or rested a message template; two lines.
    | "whatsapp_template"
    // Somebody paid, or a lead was won (27 Dec 2026).
    | "payment";
  title: string;
  href: string | null;
  urgent: boolean;
  created_at: string;
  read: boolean;
  count?: number;
  body?: string;
}>;

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("invalid_updates_response");
  return value as Record<string, unknown>;
}
function text(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
function count(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}
function timestamp(value: unknown): value is string {
  return (
    text(value) &&
    /^\d{4}-\d{2}-\d{2}T/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}
export function isRelativeUpdateHref(value: unknown): value is string {
  return (
    text(value) &&
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !/[\\\u0000-\u001f\u007f]/.test(value)
  );
}
function note(value: unknown): UpdateNote {
  const v = record(value);
  if (
    !text(v.key) ||
    !count(v.version) ||
    v.version < 1 ||
    !text(v.release_id) ||
    !text(v.date) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(v.date) ||
    !Number.isFinite(Date.parse(v.date)) ||
    !text(v.title) ||
    !Array.isArray(v.items) ||
    !v.items.length ||
    !v.items.every(text) ||
    typeof v.major !== "boolean" ||
    typeof v.draft !== "boolean" ||
    typeof v.seen !== "boolean" ||
    !(v.published_at === null || timestamp(v.published_at))
  )
    throw new Error("invalid_updates_response");
  return v as UpdateNote;
}
// The kinds this app shows; a newer server's kind is left out, not an error, so one new
// kind never empties the whole bell (bug_solved, v0.93).
const KINDS = [
  "report_ready",
  "analysis_paused",
  "invite_received",
  "bug_solved",
  "lead_assigned",
  "lead_new",
  "founders_brain",
  "task_given",
  "ai_reply",
  "whatsapp_template",
  "payment",
];
function notification(value: unknown): UpdateNotification | null {
  const v = record(value);
  const release = v.kind === "updates";
  if (!release && !KINDS.includes(String(v.kind))) return null;
  if (
    !text(v.id) ||
    !text(v.title) ||
    !timestamp(v.created_at) ||
    typeof v.read !== "boolean" ||
    typeof v.urgent !== "boolean" ||
    (release
      ? !count(v.count) || v.count < 1 || v.href !== null || v.urgent !== false
      : typeof v.body !== "string" || typeof v.href !== "string")
  )
    throw new Error("invalid_notifications_response");
  // A bad destination must not hide an otherwise valid notification.
  return {
    ...v,
    href: isRelativeUpdateHref(v.href) ? v.href : null,
  } as UpdateNotification;
}
export function parseUpdates(value: unknown) {
  const v = record(value);
  if (!Array.isArray(v.updates) || !count(v.unseen_count))
    throw new Error("invalid_updates_response");
  return { notes: v.updates.map(note), unseen_count: v.unseen_count };
}
export function parseNotifications(value: unknown) {
  const v = record(value);
  if (!Array.isArray(v.notifications) || !count(v.unread_count))
    throw new Error("invalid_notifications_response");
  return {
    notifications: v.notifications.flatMap((item: unknown) => {
      const shown = notification(item);
      return shown ? [shown] : [];
    }),
    unread_count: v.unread_count,
  };
}
export function parseSeen(value: unknown) {
  const v = record(value);
  if (!count(v.unseen_count)) throw new Error("invalid_seen_response");
  return { unseen_count: v.unseen_count };
}
export function parseRead(value: unknown) {
  const v = record(value);
  if (!count(v.unread_count)) throw new Error("invalid_read_response");
  return { unread_count: v.unread_count };
}
/**
 * What's new for the iPhone app: lines about the Android app or its store are
 * left out, and a note with nothing left goes. Unseen then counts what shows,
 * so the badge never waits on a note nobody can open.
 */
export function updatesForIPhone(
  updates: ReturnType<typeof parseUpdates>,
): ReturnType<typeof parseUpdates> {
  const notes = updates.notes.flatMap((entry) => {
    if (namesAndroid(entry.title)) return [];
    const items = entry.items.filter((item) => !namesAndroid(item));
    return items.length ? [{ ...entry, items }] : [];
  });
  return { notes, unseen_count: notes.filter((entry) => !entry.seen).length };
}
const onIPhone = () =>
  typeof navigator !== "undefined" && isIPhoneApp(navigator.userAgent, window);
/** How far this device's clock is ahead of the server's, by the Date of its
 *  last answer; 0 while that is not known, or less than a minute. */
let ahead = 0;
function keepServerTime(headers: Headers) {
  const off = Date.now() - Date.parse(headers.get("date") ?? "");
  ahead = Math.abs(off) >= 60_000 ? off : 0;
}
/** Now by the server's clock: how old a line is never depends on a phone or a
 *  computer whose own clock is set wrong. */
export const serverNow = () => Date.now() - ahead;

async function request(path: string, body?: object): Promise<unknown> {
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: {
      accept: "application/json",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok)
    throw new Error(`updates_request_failed:${response.status}`);
  keepServerTime(response.headers);
  return response.json();
}
export const readUpdates = async () => {
  const updates = parseUpdates(await request("/v1/updates"));
  return onIPhone() ? updatesForIPhone(updates) : updates;
};
export const readNotifications = async () =>
  parseNotifications(await request("/v1/notifications"));
export const markUpdatesSeen = async (keys: string[]) =>
  parseSeen(await request("/v1/updates/seen", { keys }));
export const markNotificationsRead = async (ids: string[]) =>
  parseRead(await request("/v1/notifications/read", { ids }));
