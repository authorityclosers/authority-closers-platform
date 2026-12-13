/**
 * Ask Dipak's approved lesson videos, as the server's switch allows (owner, 19 Nov 2026
 * 23:36 IST: "the videos are not approved for Ask Dipak, so make sure they won't go live on
 * the app in the next update").
 *
 * GET /v1/sales-xray/ask-dipak/videos
 *     {videos: {<lesson id>: {src, poster, seconds}}}: empty while the switch is off
 *     (ask_dipak/videos.py; scripts/data-changes/admin.py ask-dipak videos on|off,
 *     add-video, remove-video). No file ships with the app.
 *
 * Asked once per visit and never kept on the phone, so switching off takes effect at the next
 * visit. No answer, a failed one or one not understood: no video.
 */
import { useEffect, useState } from "react";
import { useWorkspaceAccess } from "../workspace-access";

import {
  isVideoSource,
  mediaAddress,
  readClips,
  readTranscript,
  type LessonClip,
  type TranscriptLine,
  type VideoSource,
} from "./answer-clips";

export const VIDEOS_PATH = "/v1/sales-xray/ask-dipak/videos";

export type LessonVideoFile = {
  src?: string;
  poster?: string;
  /** Whole seconds, for the time on the poster. */
  seconds: number;
  captions?: { src: string; lang: string; label: string };
  /** "dipak": his own recording; "ai": made with AI, and labelled so. */
  recorded?: "dipak" | "ai";
  video_source?: VideoSource;
  placeholder?: true;
  title?: string;
  /** Its lines with their times, and the points inside it (answer-clips.ts). */
  transcript?: readonly TranscriptLine[];
  clips?: readonly LessonClip[];
};

export type Videos = Readonly<Record<string, LessonVideoFile>>;

const NONE: Videos = Object.freeze({});
/** The server's answer in the app's shape; anything unreadable is left out. */
export function fromServed(raw: unknown): Videos {
  if (typeof raw !== "object" || raw === null) return NONE;
  const videos = (raw as { videos?: unknown }).videos;
  if (typeof videos !== "object" || videos === null) return NONE;
  const out: Record<string, LessonVideoFile> = {};
  for (const [id, value] of Object.entries(videos)) {
    if (typeof value !== "object" || value === null) continue;
    const item = value as Record<string, unknown>;
    if (
      item.placeholder === true &&
      item.video_source === "ai_character" &&
      item.voice === "clone" &&
      item.approval_state === "pending" &&
      item.not_reviewed_by_dipak === true
    ) {
      out[id] = { seconds: 0, video_source: "ai_character", placeholder: true };
      continue;
    }
    const src = mediaAddress(item.src, /\.mp4$/);
    const poster = mediaAddress(item.poster, /\.(jpe?g|png|webp)$/);
    const seconds = item.seconds;
    if (
      typeof seconds !== "number" ||
      !Number.isInteger(seconds) ||
      seconds < 1
    )
      continue;
    const transcript = readTranscript(item.transcript, seconds);
    const full = src && poster ? { src, poster } : null;
    const clips = readClips(item.clips, seconds).filter(
      (clip) => full || clip.src,
    );
    if (!full && !clips.length) continue;
    out[id] = {
      ...full,
      seconds,
      ...(item.recorded === "dipak" || item.recorded === "ai"
        ? { recorded: item.recorded }
        : {}),
      ...(isVideoSource(item.video_source)
        ? { video_source: item.video_source }
        : {}),
      ...(typeof item.title === "string" &&
      item.title.trim() &&
      item.title.length <= 120
        ? { title: item.title.trim() }
        : {}),
      ...(transcript.length ? { transcript } : {}),
      ...(clips.length ? { clips } : {}),
    };
  }
  return out;
}

let asked: { scope: string; reply: Promise<Videos> } | null = null;

/** The approved videos, asked of the server once per visit. */
export function loadVideos(scope = "review"): Promise<Videos> {
  if (asked?.scope !== scope) {
    const reply = (async () => {
      try {
        const response = await fetch(VIDEOS_PATH, {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          headers: { accept: "application/json" },
        });
        return response.ok ? fromServed(await response.json()) : NONE;
      } catch {
        return NONE;
      }
    })();
    asked = { scope, reply };
  }
  return asked.reply;
}

/** Forget this visit's answer (tests). */
export function forgetVideos() {
  asked = null;
}

/** Every approved video, or null while asking. */
export function useLessonVideos(): Videos | null {
  const access = useWorkspaceAccess();
  const identity = access?.context;
  const scope = identity
    ? `${identity.sessionId}:${identity.tenantId}`
    : access
      ? null
      : "review";
  const [result, setResult] = useState<{
    scope: string;
    videos: Videos;
  } | null>(null);
  useEffect(() => {
    if (scope === null) {
      forgetVideos();
      return;
    }
    let live = true;
    void loadVideos(scope).then((videos) => {
      if (live) setResult({ scope, videos });
    });
    return () => {
      live = false;
    };
  }, [scope]);
  return result?.scope === scope ? result.videos : null;
}

/** A lesson's approved video, or null: while asking, when off, or when it has none. */
export function useLessonVideoFile(id: string): LessonVideoFile | null {
  return useLessonVideos()?.[id] ?? null;
}
