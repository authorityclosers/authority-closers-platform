"use client";

/*
 * Two short pictures between listening and the moments (23 Dec 2026): the voice
 * parts into the people who speak, then their words are read out along it. They
 * play when the call's words really arrive, and only for somebody who saw this
 * call being listened to: whoever comes back later is at the server's own step
 * at once. The server moving on to the report ends them early.
 */
import { useEffect, useState } from "react";

import type { EarlyWords } from "../early-words";
import { stepIndexForStage } from "../processing-steps";
import { HEARD_LINE_MS } from "./heard-lines";

export type Beat = "voices" | "words";

export const VOICES_MS = 3_400;
export const WORDS_MS = HEARD_LINE_MS * 3;

/** The calls whose two pictures were shown since the app was opened. */
const shown = new Set<string>();

export function useVoicesBeat(
  submissionId: string | null | undefined,
  stage: string | null,
  words: EarlyWords | null,
): Beat | null {
  const step = stepIndexForStage(stage);
  const [listened, setListened] = useState<string | null>(null);
  if (step === 0 && submissionId && listened !== submissionId)
    setListened(submissionId);
  const [beat, setBeat] = useState<Beat | null>(null);
  // One voice has nobody to part from.
  const ready =
    step === 1 &&
    !!submissionId &&
    listened === submissionId &&
    (words?.voices ?? 0) > 1 &&
    (words?.turns.length ?? 0) > 1;

  useEffect(() => {
    if (!ready || !submissionId || shown.has(submissionId)) return;
    const clocks = [
      setTimeout(() => {
        shown.add(submissionId);
        setBeat("voices");
      }, 0),
      setTimeout(() => setBeat("words"), VOICES_MS),
      setTimeout(() => setBeat(null), VOICES_MS + WORDS_MS),
    ];
    return () => {
      clocks.forEach(clearTimeout);
      setBeat(null);
    };
  }, [ready, submissionId]);

  return ready ? beat : null;
}

/** "Two voices on this call" */
export function voicesLine(voices: number): string {
  const many = ["", "", "Two", "Three", "Four"][voices] ?? String(voices);
  return `${many} voices on this call`;
}
