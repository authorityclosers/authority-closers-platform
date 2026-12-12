"use client";
import { ArrowUpRight, History } from "lucide-react";
import { AskDipakMark } from "./dipak-mark";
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
  return (
    <div className={css.welcome}>
      <div className={css.hero}>
        <span className={css.heroMark}>
          <AskDipakMark size={60} animated />
        </span>
        <p className={css.heroHello}>Hey! Dipak this side.</p>
        <h2>What can I help you sell today?</h2>
      </div>
      <div className={css.starters} aria-label="Start a conversation">
        {history[0] && (
          <button
            type="button"
            className={css.starterContinue}
            disabled={busy}
            onClick={() => onResume(history[0].id)}
          >
            <strong>
              <History size={14} aria-hidden="true" /> Continue
            </strong>
            <span>{history[0].title}</span>
          </button>
        )}
        {STARTERS.map(({ label, text }) => (
          <button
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
          <a href={`/analysis/calls/${encodeURIComponent(report)}`}>
            <strong>
              My last call <ArrowUpRight size={14} aria-hidden="true" />
            </strong>
            <span>What should I improve from it?</span>
          </a>
        )}
      </div>
      <p className={css.welcomeNote}>
        Answers come from Dipak’s approved material.
      </p>
    </div>
  );
}
