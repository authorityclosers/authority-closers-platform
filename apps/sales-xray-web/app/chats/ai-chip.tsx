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
  type AiDraft,
  type AiEnded,
  type AiOffer,
} from "../leads/ai-replies-client";
import { LeadsError } from "../leads/leads-client";
import { LATE_WORDS, type Late, type Put } from "./ai-words";
import type { ChatChannel } from "./chats-client";
import styles from "./chats.module.css";
import reply from "./composer.module.css";
import { WAITS_FOR } from "./ai-turn";
import { aiWorks, type ChatAi } from "./use-chat-ai";

const SLOW_AFTER = 20_000;
const DRAFT_LIMIT = 240_000;
const SLOW_WORDS = "The AI is slow right now — try again in a minute.";

function handoffWords(reason?: string | null): string {
  return reason && Object.hasOwn(HANDOFF_WORDS, reason)
    ? HANDOFF_WORDS[reason]
    : "AI left this one for you.";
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
  said,
  onDraft,
  onOffer,
  empty,
  inBox,
  stands,
  idle = false,
  ended,
  onNone,
}: {
  ai: ChatAi;
  leadId: string;
  channel: ChatChannel;
  accountId?: string | null;
  /** The chat's newest words (said.ts): a note is about these alone. */
  said?: string;
  /** Says why it stays out: they wrote again, or were answered, meanwhile; or
   *  that it stands above the box (other-draft.tsx). */
  onDraft: (text: string, messageId?: string) => Put;
  /** Where the shelf's things can go along: over an empty box the draft stands
   *  there whole (ready-draft.tsx), to send or to change. */
  onOffer?: (offer: AiOffer) => Late;
  /** Nothing of a person's is in the reply box. */
  empty: boolean;
  /** AI's words are in it. */
  inBox: boolean;
  /** An answer stands ready in the box already: nothing to ask for. */
  stands: boolean;
  /** Our answer is on its way: nothing waits for one. */
  idle?: boolean;
  /** AI looked at what waits now and wrote nothing. */
  ended?: AiEnded;
  /** A tap ended without a draft: a ready answer may stand on the server now. */
  onNone?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  // As the box is when the draft comes, not when it was asked for.
  const alone = useRef(empty);
  useEffect(() => {
    alone.current = empty;
  });
  useEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [],
  );
  const [note, setNote] = useState<{
    words: string;
    tone: string;
    /** About the draft in the box: it goes with it. */
    inBox?: boolean;
  } | null>(null);
  if (note?.inBox && !inBox) setNote(null);
  const [about, setAbout] = useState(said);
  if (about !== said) {
    setAbout(said);
    if (note) setNote(null);
  }
  // Only while the organisation's AI replies are on for this channel.
  if (!ai?.available || ai.mode === "off" || !ai.channels.includes(channel))
    return null;
  // AI answers here by itself: "Take over" is the one thing to do, and asking the
  // same AI for a draft beside it would be a second.
  const turn = ai.turns?.[channel];
  if (
    ai.mode === "auto" &&
    turn?.who === "ai" &&
    turn.state !== "waiting_for_person" &&
    !busy &&
    !note
  )
    return null;
  // The line above the box says who should answer, and why.
  const handoff = ai.turns?.[channel]
    ? undefined
    : ai.handoffs.find((item) => item.channel === channel);
  // Nobody waits for an answer: nothing to ask for (an older server doesn't say).
  const offers = aiWorks(ai, channel) && turn?.newestId !== null && !idle;
  // Why AI left the newest one, where the line above the box doesn't say it: a
  // wish for a time, or the day's limit, is not the whole reason there.
  const above =
    turn?.state === "waiting_for_person" &&
    turn.why &&
    turn.why !== "time" &&
    ended?.reason !== "chat_cap" &&
    WAITS_FOR[turn.why];
  const left =
    ended && (!turn || turn.newestId === ended.messageId) && !above
      ? ended.words
      : null;
  const line =
    note ??
    (left
      ? { words: left, tone: "warn" }
      : handoff && !stands
        ? { words: handoffWords(handoff.reason), tone: "warn" }
        : null);
  const asks = (offers || busy) && !stands;
  if (!asks && !line) return null;
  const ask = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const deadline = Date.now() + DRAFT_LIMIT;
    // Words in the box already: the draft joins them, and nothing goes along.
    const whole = Boolean(onOffer) && empty;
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
        await draftReply(
          leadId,
          {
            channel,
            accountId,
            ...(whole ? { things: true } : {}),
          },
          controller.signal,
        ),
        controller.signal,
        deadline,
      );
      if (request.current !== controller) return;
      const offer = answer.offer;
      if (
        whole &&
        offer &&
        answer.status === "drafted" &&
        (offer.thing || offer.buttons?.length)
      ) {
        const late = onOffer?.(offer);
        if (late) setNote({ words: LATE_WORDS[late], tone: "warn" });
      } else if (
        answer.draft &&
        !answer.handoff &&
        answer.status !== "queued"
      ) {
        const under = !alone.current;
        const put = onDraft(answer.draft, offer?.messageId);
        setNote(
          put === "beside"
            ? null
            : put
              ? { words: LATE_WORDS[put], tone: "warn" }
              : {
                  words: under
                    ? "AI draft under your words: read it all, then send."
                    : "AI draft in the box: read it, change anything, then send.",
                  tone: "accent",
                  inBox: true,
                },
        );
      } else {
        onNone?.();
        setNote({
          words:
            answer.status === "queued" && answer.replyId
              ? SLOW_WORDS
              : answer.status === "handoff" ||
                  (!answer.status && answer.handoff)
                ? `${handoffWords(answer.reason)}${answer.earlier ? " Tap again to ask once more." : ""}`
                : answer.words || HANDOFF_WORDS.failed,
          tone: "warn",
        });
      }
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
      {asks ? (
        <button
          data-sx-feature="chats_ai_chip_ask"
          type="button"
          className={styles.aiChip}
          aria-busy={busy || undefined}
          disabled={busy}
          onClick={() => void ask()}
        >
          <Sparkles size={14} aria-hidden="true" />
          {busy ? (
            "Writing a draft…"
          ) : (
            <span>
              Suggest<span className={reply.spare}> a reply</span>
            </span>
          )}
        </button>
      ) : null}
      {line ? (
        <span className={styles.aiNote} data-tone={line.tone} role="status">
          {line.words}
        </span>
      ) : null}
    </div>
  );
}
