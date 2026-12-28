"use client";

/**
 * Who answers this chat, in the upper part of the reply box, always in the same
 * place and as tall in every state. The light in the glass says it first (blue
 * and violet: AI; amber: somebody has to; none: a person has it), then two words,
 * then a switch with two seats: AI and you. One tap takes the chat over, one
 * gives it back. Where a person has to answer, the one thing to change is that no
 * reply is needed. The server decides whose turn it is (ai_replies/brain.py);
 * this says it. Every tap names the message it was shown for, so a late one never
 * answers something new.
 */

import { Sparkles, UserRound } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import {
  answerChat,
  setAiTurn,
  type AiChannel,
  type AiLeadState,
  type AiTurnState,
} from "../leads/ai-replies-client";
import { LeadsError, setFollowUp } from "../leads/leads-client";
import { notify } from "../notice-center";
import { initials, SlideText } from "../report-library/call-parts";
import { clockTime, waitedFor } from "./chats-client";
import { notSet } from "./follow-up-chip";
import styles from "./ai-turn.module.css";
import { SetTheCall } from "./set-the-call";
import { aiWorks, type ChatAi } from "./use-chat-ai";

/** What they wait for, under "Needs you"; nothing where it says nothing. */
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
  may_stop: "may want no more messages",
  call_only: "they want a call, not messages",
  not_interested: "they said no",
  window: "more than 24 hours",
  blocked_reply: "read AI's draft",
  chat_cap: "AI wrote enough today",
};

/** What a wish for no more messages holds, and what ends it. Firm: they wrote it
 *  inside a longer message. */
const heldBack = ({ why, firm, answered }: AiTurnState) => {
  const ends = firm
    ? "until they say yes or you tap “Not a stop”"
    : answered
      ? "until the answer has reached them"
      : "until you answer";
  if (why === "call_only")
    return `${capital(WAITS_FOR.call_only)}. Automatic ones wait ${ends}.`;
  return firm
    ? `No automatic messages ${ends}. You can still answer.`
    : `${capital(WAITS_FOR.may_stop)}. Automatic ones wait ${ends}.`;
};

type Change = "take" | "give" | "keep" | "done" | "go_on";
export type Line = {
  /** What the light says: whose move it is. */
  tone: "ai" | "person" | "waiting";
  words: string;
  /** The small line under it: what they wait for, or when AI is back. */
  note?: string;
  /** Since when they wait. */
  since?: string;
  /** AI comes back by itself: one tap keeps the chat. */
  keep?: boolean;
  /** They may want no more messages, so nothing automatic goes (`heldBack`): one
   *  tap says that this was no stop. */
  rests?: boolean;
  /** What stands at the right: the two seats, or "No reply needed". */
  change?: "seats" | "done";
};

const capital = (words: string) =>
  words.charAt(0).toUpperCase() + words.slice(1);
const has = (name?: string | null) => (name ? `${name} answers` : "You answer");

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
  const rests = turn.rests || undefined;
  if (state === "waiting_for_person") {
    const why = turn.why && WAITS_FOR[turn.why];
    return {
      turn,
      tone: "waiting",
      words: `Needs ${name || "you"}`,
      note: rests
        ? heldBack(turn)
        : why
          ? capital(why)
          : undefined,
      since: turn.waitingSince ?? undefined,
      rests,
      change: "done",
    };
  }
  if (rests && (turn.firm || state !== "ai"))
    return {
      turn,
      tone: "person",
      words: has(name),
      note: heldBack(turn),
      rests,
    };
  if (state === "person" && turn.backAt && auto)
    return {
      turn,
      tone: "person",
      words: has(name),
      note: `AI is back at ${clockTime(turn.backAt)}`,
      keep: true,
      change: "seats",
    };
  if (auto && turn.who === "ai")
    return { turn, tone: "ai", words: "AI answers", change: "seats" };
  return {
    turn,
    tone: "person",
    words: has(name),
    change: auto ? "seats" : undefined,
  };
}

const ahead = (iso: string) => Date.parse(iso) > Date.now();

/** Words with the small ones marked that go first where the room is short: "AI
 *  back 4:12 pm", "No reply". */
const withSpare = (words: string, spare: RegExp) =>
  words.split(spare).map((part, index) =>
    index % 2 ? (
      <span key={index} className={styles.spare}>
        {part}
      </span>
    ) : (
      part
    ),
  );

/** "12 min": after the reason where there is room for it, and as a sentence of its
 *  own after whole ones. */
function Waited({
  since,
  after,
}: {
  since: string;
  after?: "reason" | "sentence";
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const words = waitedFor(since, now);
  return words === "now" ? null : (
    <span className={styles.since}>
      {after === "sentence"
        ? ` Waiting ${words}.`
        : after
          ? `, ${words}`
          : words}
    </span>
  );
}

type Who = AiTurnState["who"];
const SEATS: Who[] = ["ai", "person"];

/** The two seats: the lit one has the chat. The arrow keys move between them. */
function Seats({
  who,
  me,
  person,
  busy,
  onTake,
}: {
  who: Who;
  /** Whose letters stand on a person's seat. */
  me?: string | null;
  person: string;
  busy: boolean;
  onTake: (who: Who) => void;
}) {
  const seats = useRef<Partial<Record<Who, HTMLButtonElement | null>>>({});
  const letters = initials(me ?? null);
  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.key.startsWith("Arrow")) return;
    event.preventDefault();
    const other = who === "ai" ? "person" : "ai";
    seats.current[other]?.focus();
    onTake(other);
  };
  return (
    <div
      className={styles.seats}
      role="radiogroup"
      aria-label="Who answers"
      aria-busy={busy || undefined}
      data-who={who}
      onKeyDown={onKeyDown}
    >
      <i className={styles.lit} aria-hidden="true" />
      {SEATS.map((seat) => (
        <button
          key={seat}
          ref={(node) => {
            seats.current[seat] = node;
          }}
          data-sx-feature="chats_ai_turn"
          data-sx-kind="change"
          data-sx-value={seat === "ai" ? "ai_replies" : "you"}
          type="button"
          role="radio"
          aria-checked={who === seat}
          aria-label={seat === "ai" ? "AI answers" : person}
          title={seat === "ai" ? "AI answers" : person}
          tabIndex={who === seat ? 0 : -1}
          onClick={() => {
            if (who !== seat) onTake(seat);
          }}
        >
          {seat === "ai" ? (
            <Sparkles size={20} strokeWidth={2} aria-hidden="true" />
          ) : letters ? (
            <span aria-hidden="true">{letters}</span>
          ) : (
            <UserRound size={20} strokeWidth={2} aria-hidden="true" />
          )}
        </button>
      ))}
    </div>
  );
}

export function AiTurn({
  ai,
  leadId,
  channel,
  me,
  writes = false,
  news,
  beside,
  shows,
  onAi,
  onStale,
}: {
  ai: ChatAi;
  leadId: string;
  channel: AiChannel;
  /** This person's name, for their seat. */
  me?: string | null;
  /** AI writes its answer now: the light says it, the chat's bubble tells it. */
  writes?: boolean;
  /** What AI did meanwhile, where the line has nothing else to add. */
  news?: string | null;
  /** The one helper that fits next to the words. */
  beside?: ReactNode;
  /** Whether this message stands in the chat above: a turn is read by itself, and
   *  on Messenger and Instagram it can be about another conversation of theirs. */
  shows?: (messageId: string) => boolean;
  /** The state after a tap, from the server. */
  onAi: (next: AiLeadState) => void;
  /** The tap came too late: what stands here is old. */
  onStale?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  // The seat moves with the finger, and back when the server says no.
  const [aims, setAims] = useState<Who | null>(null);
  // The call they asked for, as it stood when the chat was to be done.
  const [call, setCall] = useState<{
    at: string;
    revision: number;
    id: string;
    open: boolean;
  } | null>(null);
  // Its place is kept while it is read, so nothing above the box jumps.
  if (ai === undefined)
    return (
      <>
        <i className={styles.light} data-turn="none" aria-hidden="true" />
        <div className={styles.line}>
          <span className={styles.words} aria-hidden="true" />
          {beside}
        </div>
      </>
    );
  const now = lineOf(ai, channel);
  if (!now) return null;
  const { turn } = now;
  const line: Line =
    aims === null
      ? now
      : {
          tone: aims,
          words: aims === "ai" ? "AI answers" : "You answer",
          change: "seats",
        };
  const note = line.note ?? (line.tone === "waiting" ? null : news);

  const unseen = Boolean(turn.newestId && shows && !shows(turn.newestId));
  const act = async (what: Change, callFirst = false) => {
    if (working.current) return;
    if (what === "go_on" && unseen) {
      notify({
        id: "chats-ai-turn",
        tone: "info",
        title: "They wrote again. Read it first.",
      });
      onStale?.();
      return;
    }
    working.current = true;
    setBusy(true);
    if (what === "take") setAims("person");
    if (what === "give") setAims("ai");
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
      const next =
        what === "take"
          ? await setAiTurn(leadId, channel, "person")
          : what === "give"
            ? await setAiTurn(
                leadId,
                channel,
                "ai",
                unseen ? null : turn.newestId,
              )
            : what === "go_on"
              ? await answerChat(
                  leadId,
                  channel,
                  what,
                  turn.newestId,
                  undefined,
                  turn.held,
                )
              : await answerChat(leadId, channel, what, turn.newestId);
      onAi(next);
      if (what === "go_on" && next.turns?.[channel]?.rests)
        notify({
          id: "chats-ai-turn",
          tone: "info",
          title: "Automatic messages still wait",
          message: "They wrote in another chat too. Read it there first.",
        });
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
      setAims(null);
    }
  };
  /** Done, with a call they asked for still open: that one first, once. */
  const done = () => {
    const wish = ai?.followUp?.[channel];
    if (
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
    else void act("done");
  };
  return (
    <>
      <i
        className={styles.light}
        data-turn={
          line.tone === "waiting" ? "needs" : line.tone === "ai" ? "ai" : "you"
        }
        data-writes={writes && line.tone === "ai" ? "" : undefined}
        aria-hidden="true"
      />
      <div
        className={styles.line}
        data-tone={line.tone}
        data-rests={line.rests ? "" : undefined}
      >
        <div className={styles.words}>
          <span role="status">
            <strong key={line.words}>
              <SlideText>{line.words}</SlideText>
            </strong>
            {note || line.since ? (
              <small
                key={note ?? "since"}
                data-why={note && line.since && !line.rests ? "" : undefined}
                data-whole={line.rests ? "" : undefined}
              >
                {line.rests ? (
                  note
                ) : note ? (
                  <SlideText>
                    {line.keep ? withSpare(note, /(is |at )/) : note}
                  </SlideText>
                ) : null}
                {line.since ? (
                  <Waited
                    since={line.since}
                    after={
                      line.rests ? "sentence" : note ? "reason" : undefined
                    }
                  />
                ) : null}
              </small>
            ) : null}
          </span>
          {line.rests ? (
            <button
              data-sx-feature="chats_ai_turn"
              data-sx-kind="change"
              data-sx-value="okay"
              type="button"
              className={styles.keep}
              aria-label="Not a stop: automatic messages may go again"
              title="Automatic messages may go again"
              aria-busy={busy}
              onClick={() => void act("go_on")}
            >
              Not a stop
            </button>
          ) : line.keep ? (
            <button
              data-sx-feature="chats_ai_turn"
              data-sx-kind="change"
              data-sx-value="hold"
              type="button"
              className={styles.keep}
              aria-label="Keep it with me"
              aria-busy={busy}
              onClick={() => void act("keep")}
            >
              Keep it
            </button>
          ) : null}
        </div>
        {beside}
        {line.change === "seats" ? (
          <Seats
            who={line.tone === "ai" ? "ai" : "person"}
            me={turn.name ?? me}
            person={aims === null ? has(turn.name) : "You answer"}
            busy={busy}
            onTake={(who) => void act(who === "ai" ? "give" : "take")}
          />
        ) : line.change === "done" ? (
          <button
            data-sx-feature="chats_ai_turn"
            data-sx-kind="change"
            data-sx-value="no_reply"
            type="button"
            className={styles.done}
            aria-label="No reply needed"
            aria-busy={busy}
            onClick={done}
          >
            {withSpare("No reply needed", /( needed)/)}
          </button>
        ) : null}
      </div>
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
    </>
  );
}
