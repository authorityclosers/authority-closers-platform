"use client";

/**
 * Whose turn it is, in one thin line above the reply box, always in the same
 * place and as tall in every state, with the one thing to change about it:
 * "AI is answering [Take over]", "You are answering [Give back to AI]",
 * "AI comes back at 4:12 pm [Keep it with me]", "Waiting for you: price
 * [No reply needed]". The server decides whose turn it is (ai_replies/brain.py);
 * this says it. Every tap names the message it was shown for, so a late one never
 * answers something new.
 */

import { Sparkles, UserRound, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  answerChat,
  setAiTurn,
  type AiChannel,
  type AiLeadState,
  type AiTurnState,
} from "../leads/ai-replies-client";
import { LeadsError, setFollowUp } from "../leads/leads-client";
import { notify } from "../notice-center";
import { SlideText } from "../report-library/call-parts";
import { clockTime, waitedFor } from "./chats-client";
import { notSet } from "./follow-up-chip";
import styles from "./ai-turn.module.css";
import { SetTheCall } from "./set-the-call";
import { aiWorks, type ChatAi } from "./use-chat-ai";

/** What they wait for, after "Waiting for you:"; nothing where it says nothing. */
export const WAITS_FOR: Record<string, string> = {
  price: "price",
  discount: "a better price",
  human: "they want a person",
  complaint: "a complaint",
  payment: "a payment",
  unsure: "AI doesn't know this",
  off_topic: "not about your business",
  not_text: "a photo, voice note or file",
  time: "agree on a time",
  promise: "do what AI promised",
  close: "ready to close",
  contract: "a contract",
  guarantee: "they want a promise",
  child: "a child writes",
  private: "a private matter",
  papers: "ID papers",
  no_number: "their number is hidden",
  order: "an order",
  form: "their form's answers",
  changed: "they changed a message",
  tapped: "what they tapped",
  opt_out: "they said stop",
  not_interested: "they said no",
  window: "more than 24 hours",
  blocked_reply: "read AI's draft",
  chat_cap: "AI wrote enough today",
};

type Change = "take" | "give" | "keep" | "done";
export type Line = {
  /** What the colour says: whose move it is. */
  tone: "ai" | "person" | "waiting";
  words: string;
  /** Since when they wait. */
  since?: string;
  /** The words name what they wait for. */
  why?: boolean;
  change?: { what: Change; label: string };
};

const LABEL: Record<Change, string> = {
  take: "Take over",
  give: "Give back to AI",
  keep: "Keep it with me",
  done: "No reply needed",
};
const ICON: Record<Line["tone"], LucideIcon> = {
  ai: Sparkles,
  person: UserRound,
  waiting: UserRound,
};
const can = (what: Change) => ({ what, label: LABEL[what] });

/** The line for a turn; null: this server says nothing about it. */
export function lineOf(
  ai: ChatAi,
  channel: AiChannel,
): (Line & { turn: AiTurnState }) | null {
  const turn = ai?.turns?.[channel];
  if (!turn) return null;
  const auto = aiWorks(ai, channel) && ai.mode === "auto";
  // An older server knows only who has it.
  const state = turn.state ?? (turn.who === "ai" ? "ai" : "quiet");
  const { name } = turn;
  if (turn.writing)
    return { turn, tone: "person", words: `${turn.writing} is writing` };
  if (state === "waiting_for_person") {
    const why = turn.why && WAITS_FOR[turn.why];
    return {
      turn,
      tone: "waiting",
      words: `Waiting for ${name || "you"}${why ? `: ${why}` : ""}`,
      since: turn.waitingSince ?? undefined,
      why: !!why,
      change: can("done"),
    };
  }
  if (state === "person" && turn.backAt && auto)
    return {
      turn,
      tone: "person",
      words: `AI comes back at ${clockTime(turn.backAt)}`,
      change: can("keep"),
    };
  if (auto && turn.who === "ai")
    return { turn, tone: "ai", words: "AI is answering", change: can("take") };
  return {
    turn,
    tone: state === "person" && turn.newestId ? "waiting" : "person",
    words: `${name || "You"} ${name ? "is" : "are"} answering`,
    change: auto ? can("give") : undefined,
  };
}

const ahead = (iso: string) => Date.parse(iso) > Date.now();

/** The line with the words marked that go first where the text is large, so that
 *  the time or the reason is read at once: "AI back 4:12 pm", "Waiting: price". */
const withSpare = (words: string) =>
  words
    .split(
      words.startsWith("AI comes")
        ? /(comes |at )/
        : /( for you(?=:)|back (?=to AI))/,
    )
    .map((part, index) =>
      index % 2 ? (
        <span key={index} className={styles.spare}>
          {part}
        </span>
      ) : (
        part
      ),
    );

/** "12 min": beside the words where there is room for it. */
function Waited({ since }: { since: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const words = waitedFor(since, now);
  return words === "now" ? null : <span className={styles.since}>{words}</span>;
}

export function AiTurn({
  ai,
  leadId,
  channel,
  onAi,
  onStale,
}: {
  ai: ChatAi;
  leadId: string;
  channel: AiChannel;
  /** The state after a tap, from the server. */
  onAi: (next: AiLeadState) => void;
  /** The tap came too late: what stands here is old. */
  onStale?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  // The call they asked for, as it stood when the chat was to be done.
  const [call, setCall] = useState<{
    at: string;
    revision: number;
    id: string;
    open: boolean;
  } | null>(null);
  // Its place is kept while it is read, so nothing above the box jumps.
  if (ai === undefined)
    return <div className={styles.line} aria-hidden="true" />;
  const line = lineOf(ai, channel);
  if (!line) return null;
  const { turn, change } = line;
  const Icon = ICON[line.tone];

  const act = async (what: Change, callFirst = false) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      if (callFirst && call)
        try {
          await setFollowUp(
            { lead_id: leadId, revision: call.revision },
            new Date(call.at),
            call.id,
          );
        } catch (reason) {
          // Not set: the chat isn't done either, and what stands here is read again.
          notSet(reason);
          onStale?.();
          setCall(null);
          return;
        }
      if (call) setCall({ ...call, open: false });
      onAi(
        what === "take"
          ? await setAiTurn(leadId, channel, "person")
          : what === "give"
            ? await setAiTurn(leadId, channel, "ai")
            : await answerChat(leadId, channel, what, turn.newestId),
      );
    } catch (reason) {
      const late = reason instanceof LeadsError && reason.status === 409;
      notify({
        id: "chats-ai-turn",
        tone: late ? "info" : "error",
        title: late ? reason.message : "Not changed",
        message: late ? undefined : "That didn't work. Try again.",
      });
      if (late) onStale?.();
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  /** Done, with a call they asked for still open: that one first, once. */
  const tapped = (what: Change) => {
    const wish = ai?.followUp?.[channel];
    if (
      what === "done" &&
      wish &&
      wish.why !== "promised" &&
      wish.at !== call?.at &&
      ahead(wish.at)
    )
      setCall({
        at: wish.at,
        revision: wish.revision,
        id: crypto.randomUUID(),
        open: true,
      });
    else void act(what);
  };
  return (
    <div className={styles.line} data-who={turn.who} data-tone={line.tone}>
      <span
        className={styles.words}
        data-why={line.why ? "" : undefined}
        role="status"
        key={line.words}
      >
        <Icon size={16} strokeWidth={2} aria-hidden="true" />
        <SlideText>{withSpare(line.words)}</SlideText>
        {line.since ? <Waited since={line.since} /> : null}
      </span>
      {change ? (
        <button
          data-sx-feature="chats_ai_turn"
          data-sx-kind="change"
          data-sx-value={
            change.what === "take"
              ? "you"
              : change.what === "give"
                ? "ai_replies"
                : change.what === "keep"
                  ? "hold"
                  : "no_reply"
          }
          type="button"
          className={styles.change}
          aria-busy={busy}
          onClick={() => tapped(change.what)}
        >
          {withSpare(change.label)}
        </button>
      ) : null}
      {call ? (
        <SetTheCall
          at={call.at}
          open={call.open}
          busy={busy}
          onSet={() => void act("done", true)}
          onNo={() => void act("done")}
          onClose={() => setCall(null)}
        />
      ) : null}
    </div>
  );
}
