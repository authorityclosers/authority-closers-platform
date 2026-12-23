"use client";

/**
 * The call's own words while its report is still being made (owner, 22 Dec
 * 2026). The server answers the transcript as soon as its listening step is
 * checked and saved, to exactly the people who may read it later, with the same
 * parts withheld. The waiting screen shows a few of its real lines
 * (voice-stage/heard-lines.tsx). Held in memory for this screen only: nothing is
 * kept on the device, and no words means the screen simply says its step.
 */

import { useEffect, useState } from "react";

import { acquisition, submissionPath } from "./acquisition-client";
import { voicesOf } from "./call-data";
import { parseTranscript, type Transcript } from "./report-contract";

/** One thing somebody said on this call, word for word. */
export type SaidLine = Readonly<{
  /** Its place in the call: the segment, and the sentence within it. */
  id: string;
  /** Who said it, in the order they first spoke. */
  voice: number;
  startMs: number;
  text: string;
}>;

/** One stretch of speech: who, and where in the call (0-1 of its length). */
export type SpokenTurn = Readonly<{ voice: number; from: number; to: number }>;

export type EarlyWords = Readonly<{
  /** Who speaks when, in call order. */
  turns: readonly SpokenTurn[];
  /** In call order. Empty when nothing said is long enough to read. */
  lines: readonly SaidLine[];
  /** How many people speak. */
  voices: number;
  durationMs: number;
}>;

/** The server's steps after listening: from the first of them the words can be there. */
const AFTER_LISTENING = ["C3", "C4", "C5", "C6"];

/** A line somebody reads in passing: a thought, not "haan, okay". */
const LEAST_LETTERS = 20;
const LEAST_WORDS = 4;
const MOST_LETTERS = 110;

/** Parts the server withholds, and a listener's own notes ("[music]"), are no words of the call. */
const NOT_SAID = /[[\]<>]/u;
/** A number read out digit by digit is nothing to put on a waiting screen. */
const LONG_NUMBER = /(?:\d[\s-]?){6,}/u;

/** A stretch of speech as the sentences in it; a long one also at its commas. */
function sentences(text: string): string[] {
  const whole = text.replace(/\s+/gu, " ").trim();
  return whole.split(/(?<=[.!?।？！…])\s+/u).flatMap((sentence) => {
    if (sentence.length <= MOST_LETTERS) return [sentence];
    const parts: string[] = [];
    for (const clause of sentence.split(/(?<=[,;:–—])\s+/u)) {
      const last = parts.at(-1);
      if (last !== undefined && last.length + clause.length + 1 <= MOST_LETTERS)
        parts[parts.length - 1] = `${last} ${clause}`;
      else parts.push(clause);
    }
    return parts;
  });
}

function worthReading(text: string): boolean {
  if (text.length < LEAST_LETTERS || text.length > MOST_LETTERS) return false;
  if (NOT_SAID.test(text) || LONG_NUMBER.test(text)) return false;
  const words = text.toLowerCase().match(/[\p{L}\p{M}\p{N}'’]+/gu) ?? [];
  return new Set(words).size >= LEAST_WORDS;
}

/** The lines of a call worth reading in passing, in call order, each once. */
export function wordsOf(transcript: Transcript): EarlyWords {
  const voices = voicesOf(transcript);
  const seen = new Set<string>();
  const lines: SaidLine[] = [];
  const turns: SpokenTurn[] = [];
  const share = (ms: number) =>
    Math.min(1, Math.max(0, ms / Math.max(1, transcript.duration_ms)));
  for (const segment of transcript.segments) {
    const voice = Math.max(0, voices.indexOf(segment.speaker_id ?? "unknown"));
    const from = share(segment.start_ms);
    const to = share(segment.end_ms ?? segment.start_ms);
    if (to > from) turns.push({ voice, from, to });
    sentences(segment.text).forEach((text, part) => {
      const same = text.toLowerCase();
      if (!worthReading(text) || seen.has(same)) return;
      seen.add(same);
      lines.push({
        id: `${segment.id}:${part}`,
        voice,
        startMs: segment.start_ms,
        text,
      });
    });
  }
  return {
    turns,
    lines,
    voices: voices.length,
    durationMs: transcript.duration_ms,
  };
}

/** The words, or null: not ready, not for this person, no connection. */
export async function readEarlyWords(
  submissionId: string,
  signal: AbortSignal,
  /** The recording's fingerprint when the screen knows it: the words must be its own. */
  sha?: string,
): Promise<EarlyWords | null> {
  try {
    const answer = await acquisition(
      `${submissionPath(submissionId)}/transcript?early=true`,
      { signal },
    );
    const own = (answer as { source_sha256?: unknown } | null)?.source_sha256;
    return wordsOf(parseTranscript(answer, sha ?? String(own)));
  } catch {
    // The report brings the words anyway: the wait goes on without them.
    return null;
  }
}

/**
 * This call's words once the server has them, else null. Asked once when the
 * listening step is over and once more at each later step until they are here;
 * never while the screen is hidden (it asks when it is looked at again).
 */
export function useEarlyWords(
  submissionId: string | null | undefined,
  {
    enabled,
    stage,
    sha,
  }: {
    enabled: boolean;
    /** The step the server is on (progress.current_stage, C0 to C6). */
    stage: string | null | undefined;
    sha?: string;
  },
): EarlyWords | null {
  const [found, setFound] = useState<{ id: string; words: EarlyWords } | null>(
    null,
  );
  const step = AFTER_LISTENING.indexOf(stage ?? "");
  const words = found && found.id === submissionId ? found.words : null;
  const ask = enabled && !!submissionId && step >= 0 && words === null;

  useEffect(() => {
    if (!ask || !submissionId) return;
    const request = new AbortController();
    let asked = false;
    const read = () => {
      if (asked || document.visibilityState === "hidden") return;
      asked = true;
      void readEarlyWords(submissionId, request.signal, sha).then((answer) => {
        if (answer && !request.signal.aborted)
          setFound({ id: submissionId, words: answer });
      });
    };
    read();
    document.addEventListener("visibilitychange", read);
    return () => {
      document.removeEventListener("visibilitychange", read);
      request.abort();
    };
  }, [ask, sha, step, submissionId]);

  return words;
}
