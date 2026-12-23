"use client";
import { ArrowUpRight, History } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { historyGroup } from "./chat-history";
import { AskDipakMark } from "./dipak-mark";
import { playMarkSound } from "./mark-sound";
import css from "./chat.module.css";
import styles from "./places.module.css";

/**
 * Where Chat starts: his hello and one question, the ask box with one big
 * button under it, then every chat so far, today's first (Dipak, Dec 2026: the
 * live chats in one place, the ready lessons in the other). It leaves as soon
 * as a conversation starts.
 */
export const STARTERS: readonly {
  label: string;
  /** What is asked. */
  text: string;
  /** What the card says, where the label holds the rest already. */
  shown?: string;
}[] = [
  // The two objections every seller hears first: answered at once, in the
  // lesson's own words (server: ask_dipak/objections.py).
  {
    label: "“I will get back to you”",
    text: "The buyer says “I will get back to you”. What do I say?",
    shown: "What do I say when a buyer tells me this?",
  },
  {
    label: "“Your price is too high”",
    text: "The buyer says “Your price is too high”. What do I say?",
    shown: "What do I say when a buyer tells me this?",
  },
  {
    label: "First call",
    text: "How do I win trust in the first two minutes of a call?",
  },
  {
    label: "Follow-up",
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

/** How many chats stand on the page; the rest are one tap away. */
const SHOWN = 8;

/** The hour of a chat of today or yesterday, else its day. */
function when(date: string, group: string) {
  const at = new Date(date);
  if (Number.isNaN(at.getTime())) return "";
  return group === "Today" || group === "Yesterday"
    ? at.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })
    : at.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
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
  const groups: { name: string; items: Thread[] }[] = [];
  for (const item of history.slice(0, SHOWN)) {
    const name = historyGroup(item.updated_at ?? "");
    const last = groups.at(-1);
    if (last?.name === name) last.items.push(item);
    else groups.push({ name, items: [item] });
  }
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
      {/* Questions to start with drift past slowly in a loop that stops under
          a finger or the pointer (owner, live bench 13 Dec 2026: "a nice auto
          scrolling infinite type design"). */}
      <div
        className={`${css.starters} ${styles.starters}`}
        aria-label="Start a conversation"
      >
        <div className={css.starterTrack}>
          {[false, true].map((copy) => (
            <div
              key={copy ? "copy" : "cards"}
              className={css.starterGroup}
              aria-hidden={copy || undefined}
              inert={copy || undefined}
            >
              {STARTERS.map(({ label, text, shown }) => (
                <button
                  data-sx-feature="askdipak_chat_welcome_ask"
                  key={label}
                  type="button"
                  disabled={busy}
                  onClick={() => onAsk(text)}
                >
                  <strong>{label}</strong>
                  <span>{shown ?? text}</span>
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
      {groups.length ? (
        <section className={styles.threads} aria-label="Your chats">
          {groups.map(({ name, items }) => (
            <div key={name} style={{ display: "contents" }}>
              <h3>{name}</h3>
              <ul>
                {items.map((item) => (
                  <li key={item.id}>
                    <button
                      data-sx-feature="askdipak_chat_welcome_continue"
                      type="button"
                      disabled={busy}
                      onClick={() => onResume(item.id)}
                    >
                      <span>{item.title}</span>
                      <span className={styles.when}>
                        {when(item.updated_at ?? "", name)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {onAll && history.length > SHOWN ? (
            <button
              data-sx-feature="askdipak_chat_welcome_all_chats"
              type="button"
              className={styles.all}
              onClick={onAll}
            >
              <History size={16} aria-hidden="true" />
              All chats
            </button>
          ) : null}
        </section>
      ) : null}
      <p className={css.welcomeNote}>
        Answers come from Dipak’s approved material.
      </p>
    </div>
  );
}
