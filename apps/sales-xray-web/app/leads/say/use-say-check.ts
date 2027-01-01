"use client";

/**
 * Words that leave from the seller's own WhatsApp go past our server, so they
 * are held against the approved answers while they are written. Without an
 * answer from the server they go: nobody is kept from writing by a bad line.
 */

import { useEffect, useState } from "react";

import { checkSay } from "./say-client";

const PAUSE_MS = 400;

export function useSayCheck(lead: string | null, words: string) {
  const [done, setDone] = useState<{
    words: string;
    held: string | null;
    canGo: boolean;
  } | null>(null);
  useEffect(() => {
    if (!lead || !words) return;
    let left = false;
    const timer = setTimeout(() => {
      const put = (held: string | null, canGo: boolean) => {
        if (!left) setDone({ words, held, canGo });
      };
      checkSay(lead, words).then(
        (next) => put(next?.held ?? null, Boolean(next?.can_go)),
        () => put(null, false),
      );
    }, PAUSE_MS);
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [lead, words]);
  const now = done?.words === words ? done : null;
  return {
    checking: Boolean(lead && words) && !now,
    held: lead ? (now?.held ?? null) : null,
    canGo: now?.canGo ?? false,
  };
}
