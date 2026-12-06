"use client";

import {
  BookOpen,
  Bookmark,
  ChartNoAxesColumn,
  ChevronRight,
  History,
  MessageCircle,
  Sparkles,
  Target,
  X,
  Zap,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { COPY } from "./copy";
import { go } from "./nav";
import css from "./chat.module.css";

export function LearningHome({
  composer,
  busy,
  missions,
  report,
  recent,
  onResume,
  onAsk,
  challenge,
  onDismissChallenge,
  onSaved,
}: {
  composer: ReactNode;
  busy: boolean;
  missions: number | null;
  report: string | null;
  recent?: { id: string; title: string };
  onResume: (id: string) => void;
  onAsk: (text: string) => void;
  challenge: boolean;
  onDismissChallenge: () => void;
  onSaved: () => void;
}) {
  const [about, setAbout] = useState(false);
  return (
    <div className={css.welcome}>
      <div className={css.hero}>
        <span className={css.mentorMark}>
          <Sparkles size={28} aria-hidden="true" />
        </span>
        <div>
          <p className={css.eyebrow}>Your AI sales mentor</p>
          <h2>Hey! Dipak this side.</h2>
          <p lang="hi">आज किस चीज़ में मदद चाहिए?</p>
        </div>
      </div>
      <p className={css.homeIntro}>
        Ask about a real sales situation. Get a practical answer, then practise
        if you want.{" "}
        <button
          type="button"
          aria-expanded={about}
          onClick={() => setAbout(!about)}
        >
          {about ? "Read less" : "Read more"}
        </button>
      </p>
      {about && (
        <div className={css.about}>
          <p>
            AI guidance based on Dipak’s approved lessons. Generated answers are
            sample guidance.
          </p>
          {COPY.intro.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}
      <section className={css.starters} aria-label="Start a conversation">
        <h3>Start a conversation</h3>
        <button
          type="button"
          disabled={busy}
          onClick={() => onAsk("Customer says price is high")}
        >
          <span className={css.letter}>A</span>
          <span>Customer says price is high</span>
          <ChevronRight size={19} aria-hidden="true" />
        </button>
        {report ? (
          <a href={`/analysis/calls/${encodeURIComponent(report)}`}>
            <span className={css.letter}>B</span>
            <span>What should I improve from my last call?</span>
            <ChevronRight size={19} aria-hidden="true" />
          </a>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => onAsk("How can I ask better discovery questions?")}
          >
            <span className={css.letter}>B</span>
            <span>How can I ask better discovery questions?</span>
            <ChevronRight size={19} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => onAsk("Practise closing with me")}
        >
          <span className={css.letter}>C</span>
          <span>Practise closing with me</span>
          <ChevronRight size={19} aria-hidden="true" />
        </button>
        {composer}
      </section>
      <details className={css.learning}>
        <summary>
          More ways to learn <ChevronRight size={18} aria-hidden="true" />
        </summary>
        <div className={css.learningBody}>
          <h3>Build your skills</h3>
          <div className={css.learningGrid}>
            <button
              type="button"
              onClick={() => go({ kind: "lesson", id: "PG01" })}
            >
              <BookOpen size={20} aria-hidden="true" />
              Start training
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                onAsk("Practise a price objection with me as a fictional buyer")
              }
            >
              <MessageCircle size={20} aria-hidden="true" />
              Start roleplay
            </button>
          </div>
          <button type="button" onClick={() => go({ kind: "missions" })}>
            <Target size={22} aria-hidden="true" />
            <span>
              <strong>My Next-Call Missions</strong>
              <small>One practical action at a time</small>
            </span>
            {missions !== null && (
              <span className={css.missionCount}>{missions} active</span>
            )}
          </button>
          {recent && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onResume(recent.id)}
            >
              <History size={22} aria-hidden="true" />
              <span>
                <strong>Continue learning</strong>
                <small>{recent.title}</small>
              </span>
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          )}
          {challenge && (
            <div className={css.dailyChallenge}>
              <button
                type="button"
                onClick={() => go({ kind: "lesson", id: "PB03" })}
              >
                <Zap size={22} aria-hidden="true" />
                <span>
                  <strong>Daily 2-minute challenge</strong>
                  <small>One situation. One useful takeaway.</small>
                </span>
              </button>
              <button
                type="button"
                aria-label="Dismiss daily challenge"
                onClick={onDismissChallenge}
              >
                <X size={20} aria-hidden="true" />
              </button>
            </div>
          )}
          <div className={css.learningGrid}>
            <button type="button" onClick={() => go({ kind: "topics" })}>
              <BookOpen size={20} aria-hidden="true" />
              Explore topics
            </button>
            <button type="button" onClick={() => go({ kind: "saved" })}>
              <Bookmark size={20} aria-hidden="true" />
              Saved lessons
            </button>
            <button type="button" onClick={onSaved}>
              <Bookmark size={20} aria-hidden="true" />
              Saved answers
            </button>
            <a href="/growth">
              <ChartNoAxesColumn size={20} aria-hidden="true" />
              My growth
            </a>
          </div>
          <button type="button" onClick={() => go({ kind: "search" })}>
            <BookOpen size={20} aria-hidden="true" />
            Search all lessons
          </button>
          {report && (
            <div className={css.callSuggestion}>
              <h3>From your last call</h3>
              <p>Open your report to see its learning tips.</p>
              <a href={`/analysis/calls/${encodeURIComponent(report)}`}>
                Show the call <ChevronRight size={18} aria-hidden="true" />
              </a>
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
