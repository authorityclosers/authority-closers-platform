/**
 * Video answers (owner, 12 Dec 2026: every Ask Dipak question can get a video,
 * and small points get short clips cut from Dipak's longer lessons with their
 * transcript piece, like the jump to a matching moment in a call recording).
 *
 * The shape, as GET /v1/sales-xray/ask-dipak/videos serves it beside a
 * lesson's video (lesson-videos.ts reads it, each part optional):
 *
 *   transcript  [{start, end, text}]: the approved lines on the lesson timeline.
 *   clips       Points available to this workspace. A clip can use a range of the
 *               shared lesson file or its own cut, which starts at zero.
 *
 * The server names the clip and its excerpt on the message. An answer with
 * no choice has no video, even when a cited lesson has clips.
 */
import type { ChatMessage } from "./chat-state";
import type { LessonVideoFile } from "./lesson-videos";

export type TranscriptLine = Readonly<{
  start: number;
  end: number;
  text: string;
}>;

export type VideoSource = "none" | "recorded" | "ai_character" | "edit";
export const NOT_REVIEWED_BY_DIPAK = "not reviewed by Dipak";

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
  approval_state?: "approved" | "pending";
  not_reviewed_by_dipak?: true;
  approved_by?: string;
  approved_at?: string;
}>;

export type AnswerClipPick = Readonly<{
  lesson: string;
  video: LessonVideoFile;
  clip: LessonClip;
  /** The transcript lines inside the clip. */
  lines: readonly TranscriptLine[];
  segment?: Readonly<{ start: number; end: number }>;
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
      (clip.approval_state !== undefined &&
        clip.approval_state !== "approved" &&
        !(
          clip.approval_state === "pending" &&
          clip.not_reviewed_by_dipak === true
        ))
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
      ...(clip.approval_state === "pending"
        ? { approval_state: "pending", not_reviewed_by_dipak: true }
        : clip.approval_state === "approved"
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

/** The transcript lines that fall inside a time range. */
export function inside(
  lines: readonly TranscriptLine[],
  range: { start: number; end: number },
): readonly TranscriptLine[] {
  return lines.filter(
    (line) => line.end > range.start + 0.2 && line.start < range.end - 0.2,
  );
}

/** Resolve the named excerpt against the media available to this workspace. */
export function pickAnswerClip(
  message: ChatMessage,
  videos: Readonly<Record<string, LessonVideoFile>> | null,
): AnswerClipPick | null {
  if (!videos || message.role !== "assistant" || message.source === "diagnosis")
    return null;
  const named = message.clip;
  if (!named || !message.text.trim()) return null;
  const lesson = named.lesson_id;
  const video = videos[lesson];
  const clip = video?.clips?.find(
    (candidate) => candidate.id === named.clip_id,
  );
  if (!video || !clip) return null;
  const { start, end, transcript } = named;
  if (start === undefined && end === undefined && transcript === undefined)
    return { lesson, video, clip, lines: inside(video.transcript ?? [], clip) };
  if (
    !seconds(start, clip.end) ||
    !seconds(end, clip.end) ||
    start < clip.start ||
    end <= start
  )
    return null;
  const lines = readTranscript(transcript, end).filter(
    (line) => line.start >= start && line.end > line.start,
  );
  return lines.length
    ? { lesson, video, clip, lines, segment: { start, end } }
    : null;
}
