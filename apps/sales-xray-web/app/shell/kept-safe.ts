/**
 * An answer as this device may keep it (kept-data.ts: never a full phone
 * number, a recording's address or a sign-in code). A number typed as a name
 * or in a note keeps its last four digits, whatever is written against it and
 * in any script's digits, and a typed link ends before its "?"; fields that
 * carry a whole number, a recording's address or ready messages stay behind.
 * Everything else is as it came: ids, keys, times and links are never touched.
 */

const LEFT_OUT: ReadonlySet<string> = new Set([
  "phone",
  "phones",
  "phone_number",
  "phone_numbers",
  "audio_url",
  "audioUrl",
  "playback_url",
  "playbackUrl",
  "recording_url",
  "recordingUrl",
  "templates",
]);

/** Fields a person never types in. */
const MACHINE =
  /(?:^|_)(?:id|key|at|url|href|sha|sha256|hash|digest)$|(?:Id|Key|At|Url|Href|Sha|Sha256|Hash|Digest)$/;
const IDS = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
/** "2026-12-23", alone or with its time, and nothing after it. */
const DATE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}[\d:.]*(?:Z|[+-]\d{2}:?\d{2})?)?$/;
/** Digits with the marks people put between them. */
const DIGITS = /\+?\p{Nd}[\p{Nd}\s().-]{8,}\p{Nd}/gu;
/** A link and what follows its "?": a meeting's passcode, a sign-in code. */
const LINK = /((?:https?:\/\/|\b[\w-]+\.)[^\s?#]*\/[^\s?#]*)[?#]\S+/gi;

function hideNumbers(text: string): string {
  if (DATE.test(text)) return text;
  // Whole ids stand aside: one may hold ten digits in a row.
  const ids: string[] = [];
  return text
    .replace(LINK, "$1")
    .replace(IDS, (id) => `\uE000${ids.push(id) - 1}\uE000`)
    .replace(DIGITS, (whole) => {
      const digits = whole.match(/\p{Nd}/gu)!;
      return digits.length < 10 ? whole : `••••${digits.slice(-4).join("")}`;
    })
    .replace(/\uE000(\d+)\uE000/g, (_, at: string) => ids[Number(at)]);
}

function safe(value: unknown, field: string): unknown {
  if (typeof value === "string")
    return MACHINE.test(field) ? value : hideNumbers(value);
  if (Array.isArray(value)) return value.map((item) => safe(item, field));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !LEFT_OUT.has(key))
      .map(([key, item]) => [key, safe(item, key)]),
  );
}

export const forDevice = <T>(value: T): T => safe(value, "") as T;

/** The server says this is no longer theirs to see, or no longer there: what
 *  was kept of it goes too. */
export const noLongerTheirs = (error: unknown): boolean =>
  [403, 404].includes(
    Number((error as { status?: unknown } | null)?.status ?? 0),
  );
