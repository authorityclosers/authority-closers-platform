"use client";

/**
 * One chat's AI, read once for everything around the reply box: whose turn it is,
 * the answer that stands ready, the follow-up they asked for and what happened
 * while the person was away. It is read again when a message comes or goes, and
 * when the server says that something changed (here.ts); a tap's own answer takes
 * its place at once.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import {
  leadAi,
  type AiChannel,
  type AiLeadState,
} from "../leads/ai-replies-client";
import { standIn, useTurnStamp } from "./here";

/** undefined: not read yet; null: there is none, or it couldn't be read. */
export type ChatAi = AiLeadState | null | undefined;

const usable = (state: unknown): AiLeadState | null =>
  state && Array.isArray((state as AiLeadState).handoffs)
    ? (state as AiLeadState)
    : null;

export function useChatAi(
  leadId: string | null,
  channel: AiChannel,
  /** The chat's newest message. */
  newest?: string | null,
): { ai: ChatAi; put: (next: AiLeadState) => void; again: () => void } {
  const [ai, setAi] = useState<ChatAi>(undefined);
  const [round, setRound] = useState(0);
  const stamp = useTurnStamp(leadId ?? "", channel);
  const known = useRef<string | null>(null);
  // Answers come back in any order: only the newest question's counts.
  const asked = useRef(0);

  useEffect(() => {
    if (!leadId) return;
    return standIn(leadId, channel);
  }, [leadId, channel]);

  // The first sign belongs to what is being read already.
  useEffect(() => {
    if (!stamp || known.current === stamp) return;
    const first = known.current === null;
    known.current = stamp;
    if (!first) queueMicrotask(() => setRound((value) => value + 1));
  }, [stamp]);

  useEffect(() => {
    if (!leadId) return;
    const mine = ++asked.current;
    leadAi(leadId).then(
      (state) => mine === asked.current && setAi(usable(state)),
      // A bad line keeps what stands there; nothing yet: no line at all.
      () => mine === asked.current && setAi((now) => now ?? null),
    );
    return () => {
      if (mine === asked.current) asked.current += 1;
    };
  }, [leadId, channel, newest, round]);

  const put = useCallback((next: AiLeadState) => {
    asked.current += 1;
    setAi(usable(next));
  }, []);
  const again = useCallback(() => setRound((value) => value + 1), []);
  return { ai, put, again };
}

/** The chat's own AI may write here: on, with something to answer from. */
export function aiWorks(ai: ChatAi, channel: AiChannel): ai is AiLeadState {
  return (
    !!ai &&
    ai.available &&
    ai.mode !== "off" &&
    ai.ready &&
    !ai.paused &&
    ai.channels.includes(channel)
  );
}
