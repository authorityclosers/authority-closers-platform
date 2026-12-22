"use client";
import { ArrowUpRight, History } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { AskDipakMark } from "./dipak-mark";
import { playMarkSound } from "./mark-sound";
import css from "./chat.module.css";

/**
 * Ask Dipak's empty chat, the way ChatGPT and Claude open one (owner, 12 Dec
 * 2026: "check ChatGPT and Claude", "English only", "great animation"): the
 * mark and one question in the middle, a row of starters above the box. It
 * leaves as soon as a conversation starts. Missions live in the menu.
 */
export const STARTERS = [
  {
    label: "Price objection",
    text: "The buyer says my price is too high. What do I say?",
  },
  {
    label: "First call",
    text: "How do I win trust in the first two minutes of a call?",
  },
  {
    label: "Follow-up",
    text: "A lead stopped replying after my proposal. What now?",
  },
  {
    label: "Closing",
    text: "The buyer says “let me think about it”. How do I close?",
  },
] as const;

/** The question under his hello, a new one every few seconds (owner, live
    bench, 12 Dec 2026: "changing questions ... naye naye questions ek achhe
    animation ke saath"). The first is the one screen readers hear. */
export const HELLO_QUESTIONS = [
  "What can I help you sell today?",
  "Which objection is stuck today?",
  "Who are you calling next?",
  "Want to practise your close?",
  "Which lead went quiet on you?",
  "How do you open your next call?",
] as const;

function RollingQuestion() {
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(
      () => setAt((value) => (value + 1) % HELLO_QUESTIONS.length),
      3400,
    );
    return () => window.clearInterval(timer);
  }, []);
  return (
    <h2 className={css.heroRoll}>
      <span className={css.srOnly}>{HELLO_QUESTIONS[0]}</span>
      <span key={at} className={css.heroRollLine} aria-hidden="true">
        {HELLO_QUESTIONS[at]}
      </span>
    </h2>
  );
}

export function ChatWelcome({
  busy,
  report,
  history,
  onResume,
  onAsk,
}: {
  busy: boolean;
  missions?: number | null;
  report: string | null;
  history: readonly { id: string; title: string }[];
  onResume: (id: string) => void;
  onAsk: (text: string) => void;
}) {
  // The mark's sound, once, as it draws (only after a tap, e.g. Mentor → Chat).
  useEffect(() => playMarkSound(), []);
  return (
    <div className={css.welcome}>
      <div className={css.hero}>
        <span className={css.heroMark}>
          <AskDipakMark size={60} animated />
        </span>
        <p className={css.heroHello}>Hey! Dipak this side.</p>
        <RollingQuestion />
      </div>
      {/* Where you left off stays still, on its own row; the questions to
          start with drift past slowly in a loop that stops under a finger or
          the pointer (owner, live bench 13 Dec 2026: "a nice auto scrolling
          infinite type design"). */}
      {history[0] && (
        <button
          data-sx-feature="askdipak_chat_welcome_continue"
          type="button"
          className={css.starterResume}
          disabled={busy}
          onClick={() => onResume(history[0].id)}
        >
          <History size={16} aria-hidden="true" />
          <strong>Continue</strong>
          <span>{history[0].title}</span>
        </button>
      )}
      <div className={css.starters} aria-label="Start a conversation">
        <div className={css.starterTrack}>
          {[false, true].map((copy) => (
            <div
              key={copy ? "copy" : "cards"}
              className={css.starterGroup}
              aria-hidden={copy || undefined}
              inert={copy || undefined}
            >
              {STARTERS.map(({ label, text }) => (
                <button
                  data-sx-feature="askdipak_chat_welcome_ask"
                  key={label}
                  type="button"
                  disabled={busy}
                  onClick={() => onAsk(text)}
                >
                  <strong>{label}</strong>
                  <span>{text}</span>
                </button>
              ))}
              {report && (
                <Link
                  data-sx-feature="askdipak_chat_welcome_what_should_i_improve"
                  href={`/analysis/calls/${encodeURIComponent(report)}`}
                >
                  <strong>
                    My last call <ArrowUpRight size={14} aria-hidden="true" />
                  </strong>
                  <span>What should I improve from it?</span>
                </Link>
              )}
            </div>
          ))}
        </div>
      </div>
      <p className={css.welcomeNote}>
        Answers come from Dipak’s approved material.
      </p>
    </div>
  );
}
