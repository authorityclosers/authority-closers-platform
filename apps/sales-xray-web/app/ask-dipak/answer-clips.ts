/**
 * Video answers (owner, 12 Dec 2026: every Ask Dipak question can get a video,
 * and small points get short clips cut from Dipak's longer lessons with their
 * transcript piece, like the jump to a matching moment in a call recording).
 *
 * The shape, as GET /v1/sales-xray/ask-dipak/videos serves it beside a
 * lesson's video (lesson-videos.ts reads it, each part optional):
 *
 *   transcript  [{start, end, text}]: the approved lines on the lesson timeline.
 *   clips       Dipak's approved points. A clip can use a time range of the
 *               shared lesson file or its own cut, which starts at zero.
 *
 * Which clip an answer plays: the server may name it on the message
 * (`clip: {lesson_id, clip_id}`); otherwise the answer's lesson (the lesson it
 * is, or the first lesson it cites that has a video) and, inside it, the clip
 * whose keywords and words the answer shares most, else the lesson's primary
 * clip.
 */
import type { ChatMessage } from "./chat-state";
import type { LessonVideoFile } from "./lesson-videos";

export type TranscriptLine = Readonly<{
  start: number;
  end: number;
  text: string;
}>;

export type VideoSource = "none" | "recorded" | "ai_character" | "edit";

export type LessonClip = Readonly<{
  id: string;
  start: number;
  end: number;
  title: string;
  keywords: readonly string[];
  primary?: boolean;
  src?: string;
  poster?: string;
  voice?: "own" | "clone";
  video_source?: VideoSource;
  approval_state?: "approved";
  approved_by?: string;
  approved_at?: string;
}>;

export type AnswerClipPick = Readonly<{
  lesson: string;
  video: LessonVideoFile;
  clip: LessonClip;
  /** The transcript lines inside the clip. */
  lines: readonly TranscriptLine[];
}>;

const MAX_LINES = 400;
const MAX_CLIPS = 24;
const MAX_TEXT = 600;
const ID = /^[a-z0-9-]{1,40}$/;
const URL_OK = /^(\/(?!\/)[\w.~/-]+|https:\/\/[\w.-]+(\/[\w.~%/-]*)?)$/;

export const mediaAddress = (value: unknown, ends: RegExp): string | null =>
  typeof value === "string" &&
  URL_OK.test(value) &&
  !value.includes("..") &&
  ends.test(value.toLowerCase())
    ? value
    : null;

export const isVideoSource = (value: unknown): value is VideoSource =>
  value === "none" ||
  value === "recorded" ||
  value === "ai_character" ||
  value === "edit";

const seconds = (value: unknown, limit: number): value is number =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= limit;

const text = (value: unknown, max = MAX_TEXT): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;

/** The served transcript, in time order; unreadable lines are left out. */
export function readTranscript(
  raw: unknown,
  length: number,
): readonly TranscriptLine[] {
  if (!Array.isArray(raw)) return [];
  const out: TranscriptLine[] = [];
  for (const item of raw.slice(0, MAX_LINES)) {
    if (typeof item !== "object" || item === null) continue;
    const line = item as Record<string, unknown>;
    if (
      !seconds(line.start, length) ||
      !seconds(line.end, length) ||
      line.end < line.start ||
      !text(line.text)
    )
      continue;
    out.push({ start: line.start, end: line.end, text: line.text.trim() });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** The served clips; a clip outside the recording or unnamed is left out. */
export function readClips(raw: unknown, length: number): readonly LessonClip[] {
  if (!Array.isArray(raw)) return [];
  const out: LessonClip[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, MAX_CLIPS)) {
    if (typeof item !== "object" || item === null) continue;
    const clip = item as Record<string, unknown>;
    const src = mediaAddress(clip.src, /\.mp4$/);
    const poster = mediaAddress(clip.poster, /\.(jpe?g|png|webp)$/);
    if (
      typeof clip.id !== "string" ||
      !ID.test(clip.id) ||
      seen.has(clip.id) ||
      !seconds(clip.start, length) ||
      !seconds(clip.end, length) ||
      clip.end - clip.start < 3 ||
      !text(clip.title, 120) ||
      (clip.src !== undefined && !src) ||
      (clip.approval_state !== undefined && clip.approval_state !== "approved")
    )
      continue;
    seen.add(clip.id);
    out.push({
      id: clip.id,
      start: clip.start,
      end: clip.end,
      title: clip.title.trim(),
      keywords: Array.isArray(clip.keywords)
        ? clip.keywords
            .filter((word): word is string => text(word, 60))
            .slice(0, 40)
        : [],
      ...(clip.primary === true ? { primary: true } : {}),
      ...(src ? { src } : {}),
      ...(poster ? { poster } : {}),
      ...(clip.voice === "own" || clip.voice === "clone"
        ? { voice: clip.voice }
        : {}),
      ...(isVideoSource(clip.video_source)
        ? { video_source: clip.video_source }
        : {}),
      ...(clip.approval_state === "approved"
        ? { approval_state: clip.approval_state }
        : {}),
      ...(typeof clip.approved_by === "string"
        ? { approved_by: clip.approved_by }
        : {}),
      ...(typeof clip.approved_at === "string"
        ? { approved_at: clip.approved_at }
        : {}),
    });
  }
  return out;
}

/** The lessons an answer is, or cites, in order. */
export function answerLessons(message: ChatMessage): readonly string[] {
  const all = [
    message.clip?.lesson_id,
    message.lesson_id,
    ...(message.lesson_ids ?? []),
    message.related_lesson_id,
  ].filter((id): id is string => typeof id === "string" && id.length > 0);
  return [...new Set(all)];
}

// Words too common to say which point an answer makes (English, Hindi).
const COMMON = new Set(
  (
    "the and you your yours they them their what that this with for are not but " +
    "can will would should could have has had was were from into about when then " +
    "than there here just also only very more most some any all its it's our out " +
    "one two who how why which been being does did don't sir ask say said " +
    "है हैं में के की को से और नहीं भी तो कि एक यह वह आप हम ये वो पर था थी " +
    "करें करो करना होता होती कोई कुछ अगर लिए साथ बात"
  ).split(" "),
);

const wordsOf = (value: string): Set<string> =>
  new Set(
    (
      value
        .toLowerCase()
        .normalize("NFC")
        .match(/[\p{L}\p{M}\p{N}']{3,}/gu) ?? []
    )
      .map((word) => word.replace(/'/g, ""))
      .filter((word) => word.length >= 3 && !COMMON.has(word)),
  );

/** How well a clip matches an answer: its keywords count three, shared words one. */
export function scoreClip(
  clip: LessonClip,
  lines: readonly TranscriptLine[],
  answer: string,
): number {
  const said = answer.toLowerCase().normalize("NFC");
  const words = wordsOf(said);
  let score = 0;
  for (const keyword of clip.keywords) {
    const key = keyword.toLowerCase().normalize("NFC");
    if (key.includes(" ") ? said.includes(key) : words.has(key)) score += 3;
  }
  const spoken = wordsOf(
    inside(lines, clip)
      .map((l) => l.text)
      .join(" "),
  );
  for (const word of spoken) if (words.has(word)) score += 1;
  return score;
}

/** The transcript lines that fall inside a time range. */
export function inside(
  lines: readonly TranscriptLine[],
  range: { start: number; end: number },
): readonly TranscriptLine[] {
  return lines.filter(
    (line) => line.end > range.start + 0.2 && line.start < range.end - 0.2,
  );
}

/** The clip an answer plays from one video, or null when it has none. */
export function pickClip(
  video: LessonVideoFile,
  answer: string,
  named?: string,
): LessonClip | null {
  const clips = video.clips ?? [];
  if (clips.length === 0) return null;
  const chosen = named ? clips.find((clip) => clip.id === named) : undefined;
  if (chosen) return chosen;
  const lines = video.transcript ?? [];
  const fallback = clips.find((clip) => clip.primary) ?? clips[0]!;
  let best = fallback;
  let top = 0;
  for (const clip of clips) {
    const score = scoreClip(clip, lines, answer);
    // A tie goes to the lesson's primary clip.
    if (score > top || (score === top && score > 0 && clip.primary)) {
      best = clip;
      top = score;
    }
  }
  return best;
}

/** An answer's clip, from the videos the server allows, or null. */
export function pickAnswerClip(
  message: ChatMessage,
  videos: Readonly<Record<string, LessonVideoFile>> | null,
): AnswerClipPick | null {
  if (!videos || message.role !== "assistant") return null;
  if (message.source === "diagnosis" || !message.text.trim()) return null;
  for (const lesson of answerLessons(message)) {
    const video = videos[lesson];
    if (!video) continue;
    const named =
      message.clip?.lesson_id === lesson ? message.clip.clip_id : undefined;
    const clip = pickClip(video, message.text, named);
    if (!clip) continue;
    return { lesson, video, clip, lines: inside(video.transcript ?? [], clip) };
  }
  return null;
}
