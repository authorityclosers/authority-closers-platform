"use client";

/**
 * The AI's suggested reply in a chat ("Suggest" mode): one chip above the reply
 * box puts a draft in the box to read, change and send. It shows only while
 * the organisation's AI replies are on for this channel (Admin switch and the
 * organisation's own setting), and says plainly when a person should answer.
 */

import { Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  draftReply,
  draftStatus,
  HANDOFF_WORDS,
  leadAi,
  type AiDraft,
  type AiLeadState,
} from "../leads/ai-replies-client";
import { LeadsError } from "../leads/leads-client";
import type { ChatChannel } from "./chats-client";
import styles from "./chats.module.css";

const SLOW_AFTER = 20_000;
const DRAFT_LIMIT = 240_000;
const SLOW_WORDS = "The AI is slow right now — try again in a minute.";

function handoffWords(reason?: string | null): string {
  return reason && Object.hasOwn(HANDOFF_WORDS, reason)
    ? HANDOFF_WORDS[reason]
    : "AI left this one for you.";
}

/** This lead's AI state, or null when there is none (off, or not answering). */
export function useLeadAiState(leadId: string): AiLeadState | null {
  const [state, setState] = useState<AiLeadState | null>(null);
  useEffect(() => {
    let live = true;
    leadAi(leadId)
      .then(
        (data) =>
          live && setState(data && Array.isArray(data.handoffs) ? data : null),
      )
      .catch(() => live && setState(null));
    return () => {
      live = false;
    };
  }, [leadId]);
  return state;
}

/** The chip shows for this channel only while drafts can come. */
export function aiOffers(
  ai: AiLeadState | null,
  channel: ChatChannel,
): boolean {
  return (
    !!ai &&
    ai.available &&
    ai.mode !== "off" &&
    ai.channels.includes(channel) &&
    ai.ready &&
    !ai.paused
  );
}

async function written(
  leadId: string,
  first: AiDraft,
  signal: AbortSignal,
  deadline: number,
): Promise<AiDraft> {
  let answer = first;
  let delay = 1500;
  while (answer.status === "queued" && answer.replyId) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((done) => setTimeout(done, Math.min(delay, remaining)));
    signal.throwIfAborted();
    try {
      answer = await draftStatus(leadId, answer.replyId, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (
        !(
          error instanceof TypeError ||
          (error instanceof LeadsError && error.status >= 500)
        )
      )
        throw error;
    }
    delay = Math.min(8000, Math.ceil(delay * 1.4));
  }
  return answer;
}

export function AiChip({
  ai,
  leadId,
  channel,
  accountId,
  onDraft,
}: {
  ai: AiLeadState | null;
  leadId: string;
  channel: ChatChannel;
  accountId?: string | null;
  onDraft: (text: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [],
  );
  const [note, setNote] = useState<{ words: string; tone: string } | null>(
    null,
  );
  // Only while the organisation's AI replies are on for this channel.
  if (!ai?.available || ai.mode === "off" || !ai.channels.includes(channel))
    return null;
  const handoff = ai.handoffs.find((item) => item.channel === channel);
  if (!aiOffers(ai, channel) && !handoff) return null;
  const ask = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const deadline = Date.now() + DRAFT_LIMIT;
    const slow = setTimeout(() => {
      if (request.current === controller)
        setNote({ words: "Still working…", tone: "accent" });
    }, SLOW_AFTER);
    const limit = setTimeout(() => controller.abort(), DRAFT_LIMIT);
    setBusy(true);
    setNote(null);
    try {
      const answer = await written(
        leadId,
        await draftReply(leadId, { channel, accountId }, controller.signal),
        controller.signal,
        deadline,
      );
      if (request.current !== controller) return;
      if (answer.draft && !answer.handoff && answer.status !== "queued") {
        onDraft(answer.draft);
        setNote({
          words: "AI draft in the box: read it, change anything, then send.",
          tone: "accent",
        });
      } else
        setNote({
          words:
            answer.status === "queued" && answer.replyId
              ? SLOW_WORDS
              : answer.status === "handoff" ||
                  (!answer.status && answer.handoff)
                ? handoffWords(answer.reason)
                : answer.words || HANDOFF_WORDS.failed,
          tone: "warn",
        });
    } catch (reason) {
      if (request.current !== controller) return;
      setNote({
        words: controller.signal.aborted
          ? SLOW_WORDS
          : reason instanceof LeadsError
            ? reason.message
            : HANDOFF_WORDS.failed,
        tone: "warn",
      });
    } finally {
      clearTimeout(slow);
      clearTimeout(limit);
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  };
  return (
    <div className={styles.aiRow}>
      {aiOffers(ai, channel) ? (
        <button
          data-sx-feature="chats_ai_chip_ask"
          type="button"
          className={styles.aiChip}
          aria-busy={busy || undefined}
          disabled={busy}
          onClick={() => void ask()}
        >
          <Sparkles size={14} aria-hidden="true" />
          {busy ? "Writing a draft…" : "Suggest a reply"}
        </button>
      ) : null}
      {note ? (
        <span className={styles.aiNote} data-tone={note.tone} role="status">
          {note.words}
        </span>
      ) : handoff ? (
        <span className={styles.aiNote} data-tone="warn" role="status">
          {handoffWords(handoff.reason)}
        </span>
      ) : null}
    </div>
  );
}
