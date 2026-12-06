"use client";
import { ChevronRight, Target } from "lucide-react";
import { go } from "./nav";
import css from "./chat.module.css";

/** The v1.102 home, kept separate from Mentor learning options. */
export function ChatWelcome({
  busy,
  missions,
  report,
  history,
  onResume,
  onAsk,
}: {
  busy: boolean;
  missions: number | null;
  report: string | null;
  history: readonly { id: string; title: string }[];
  onResume: (id: string) => void;
  onAsk: (text: string) => void;
}) {
  return (
    <div className={css.welcome}>
      <button
        className={css.missionPill}
        type="button"
        onClick={() => go({ kind: "missions" })}
      >
        <Target size={18} aria-hidden="true" />
        <span>My missions</span>
        <span className={css.missionCount}>
          {missions === null ? "" : `· ${missions} active`}
        </span>
        <ChevronRight size={16} aria-hidden="true" />
      </button>
      <div className={css.hero}>
        <h2>Hey! Dipak this side.</h2>
        <p lang="hi">आज किस चीज़ में मदद चाहिए?</p>
        <p className={css.hint}>AI mentor based on Dipak’s approved material</p>
        {history[0] && (
          <button
            className={css.continue}
            type="button"
            disabled={busy}
            onClick={() => onResume(history[0].id)}
          >
            Continue · {history[0].title}
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className={css.starters} aria-label="Start a conversation">
        {[
          ["Price objection", "ग्राहक कह रहा है कीमत ज़्यादा है", "hi"],
          ["First call", "पहिल्या कॉलमध्ये विश्वास कसा जिंकायचा?", "mr"],
          ["Follow-up", "Reply nahi aa raha, ab kya karun?", "hi-Latn"],
        ]
          .slice(0, report ? 2 : 3)
          .map(([label, text, lang]) => (
            <button
              key={label}
              type="button"
              disabled={busy}
              onClick={() => onAsk(text)}
            >
              <strong>{label}</strong>
              <span lang={lang}>{text}</span>
            </button>
          ))}
        {report && (
          <a href={`/analysis/calls/${encodeURIComponent(report)}`}>
            What should I improve from my last call?
          </a>
        )}
      </div>
    </div>
  );
}
