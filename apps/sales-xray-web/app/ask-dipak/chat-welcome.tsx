"use client";
import { ArrowRight, History } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { SlideText } from "../report-library/call-parts";
import { AskDipakMark } from "./dipak-mark";
import { playMarkSound } from "./mark-sound";
import css from "./chat.module.css";
import styles from "./places.module.css";

/**
 * Where Chat starts: his hello and one big question, the ask box with one big
 * button under it, and three things to ask. The chat you left stands in one
 * line, the rest behind it (owner, 25 Dec 2026: "clutter free ... smooth").
 * It leaves as soon as a conversation starts.
 */
export const STARTERS: readonly {
  /** The line to tap. */
  label: string;
  /** What is asked. */
  text: string;
}[] = [
  // The two objections every seller hears first: answered at once, in the
  // lesson's own words (server: ask_dipak/objections.py).
  {
    label: "“I will get back to you”",
    text: "The buyer says “I will get back to you”. What do I say?",
  },
  {
    label: "“Your price is too high”",
    text: "The buyer says “Your price is too high”. What do I say?",
  },
  {
    label: "Win trust in two minutes",
    text: "How do I win trust in the first two minutes of a call?",
  },
  {
    label: "They stopped replying",
    text: "A lead stopped replying after my proposal. What now?",
  },
];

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
    <h2 className={styles.question}>
      <span className={css.srOnly}>{HELLO_QUESTIONS[0]}</span>
      {/* All of them hold the place, one shows: the box is always as tall as
          the tallest, so what stands below never moves. */}
      {HELLO_QUESTIONS.map((question, index) => (
        <span
          key={question}
          className={index === at ? css.heroRollLine : styles.waits}
          data-shown={index === at || undefined}
          aria-hidden="true"
        >
          {question}
        </span>
      ))}
    </h2>
  );
}

type Thread = Readonly<{ id: string; title: string; updated_at?: string }>;

export function ChatWelcome({
  busy,
  report,
  history,
  onResume,
  onAsk,
  onAll,
  children,
}: {
  busy: boolean;
  missions?: number | null;
  report: string | null;
  history: readonly Thread[];
  onResume: (id: string) => void;
  onAsk: (text: string) => void;
  /** Opens every chat, with search and what can be done with each. */
  onAll?: () => void;
  /** The ask box. */
  children?: ReactNode;
}) {
  // The mark's sound, once, as it draws (only after a tap, e.g. Lessons → Chat).
  useEffect(() => playMarkSound(), []);
  const last = history[0];
  return (
    <div className={`${css.welcome} ${styles.chat}`}>
      <div className={styles.stage}>
        <span className={css.heroMark}>
          <AskDipakMark size={48} animated />
        </span>
        <p className={css.heroHello}>Hey! Dipak this side.</p>
        <RollingQuestion />
        {children}
      </div>
      <ul className={styles.asks} aria-label="Start a conversation">
        {STARTERS.slice(0, report ? 2 : 3).map(({ label, text }) => (
          <li key={label}>
            <button
              data-sx-feature="askdipak_chat_welcome_ask"
              type="button"
              disabled={busy}
              onClick={() => onAsk(text)}
            >
              <strong>{label}</strong>
              <ArrowRight size={18} aria-hidden="true" />
            </button>
          </li>
        ))}
        {report && (
          <li>
            <Link
              data-sx-feature="askdipak_chat_welcome_what_should_i_improve"
              href={`/analysis/calls/${encodeURIComponent(report)}`}
            >
              <strong>Improve my last call</strong>
              <ArrowRight size={18} aria-hidden="true" />
            </Link>
          </li>
        )}
      </ul>
      {last ? (
        <div className={styles.back}>
          <button
            data-sx-feature="askdipak_chat_welcome_continue"
            type="button"
            disabled={busy}
            onClick={() => onResume(last.id)}
          >
            <small>Carry on</small>
            <SlideText>{last.title}</SlideText>
          </button>
          {onAll && history.length > 1 ? (
            <button
              data-sx-feature="askdipak_chat_welcome_all_chats"
              type="button"
              className={styles.all}
              aria-label="All chats"
              onClick={onAll}
            >
              <History size={20} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
