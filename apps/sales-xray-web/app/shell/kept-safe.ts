/**
 * An answer as this device may keep it (kept-data.ts: never a full phone
 * number, a recording's address or a sign-in code). A number typed as a name
 * or in a note keeps its last four digits; fields that carry a whole number,
 * a recording's address or ready messages stay behind. Everything else is as
 * it came: ids, keys, times and links are never touched.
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
const MACHINE = /(?:^|_)(?:id|key|at|url|href)$|(?:Id|Key|At|Url|Href)$/;
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** "2026-12-23", alone or with its time, and nothing after it. */
const DATE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}[\d:.]*(?:Z|[+-]\d{2}:?\d{2})?)?$/;
/** Digits with the marks people put between them, on their own in a text. */
const DIGITS = /(^|[^A-Za-z0-9-])(\+?\d[\d\s().-]{8,}\d)(?![A-Za-z0-9-])/g;

function hideNumbers(text: string): string {
  if (ID.test(text) || DATE.test(text)) return text;
  return text.replace(DIGITS, (whole, before: string, number: string) => {
    const digits = number.replace(/\D/g, "");
    return digits.length < 10 ? whole : `${before}••••${digits.slice(-4)}`;
  });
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

/** The server says this is no longer theirs to see: what was kept of it goes
 *  too. */
export const noLongerTheirs = (error: unknown): boolean =>
  (error as { status?: unknown } | null)?.status === 403;
