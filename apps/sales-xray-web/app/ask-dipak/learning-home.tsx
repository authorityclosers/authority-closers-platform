"use client";

import {
  BookOpen,
  Bookmark,
  ChartNoAxesColumn,
  ChevronRight,
  History,
  MessageCircle,
  Target,
  Zap,
} from "lucide-react";
import { useState } from "react";
import { Sheet } from "../ui/sheet";
import { DsScope } from "../ds/scope";
import { go } from "./nav";
import { TopicArt } from "./art";
import { CATEGORIES, CATEGORY_LABELS, QUESTIONS } from "./library";
import { toneOfCategory } from "./tones";
import ad from "./ask-dipak.module.css";
import css from "./chat.module.css";

export function LearningHome({
  busy,
  missions,
  report,
  recent,
  onResume,
  onAsk,
  challenge,
  onDismissChallenge,
  onSaved,
  onAbout,
}: {
  busy: boolean;
  missions: number | null;
  report: string | null;
  recent?: { id: string; title: string };
  onResume: (id: string) => void;
  onAsk: (text: string) => void;
  challenge: boolean;
  onDismissChallenge: () => void;
  onSaved: () => void;
  onAbout: () => void;
}) {
  const [learning, setLearning] = useState(false);
  const [formats, setFormats] = useState(false);
  const select = (action: () => void) => {
    setLearning(false);
    action();
  };
  return (
    <div className={css.welcome}>
      <button
        className={css.missionPill}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={learning}
        onClick={() => setLearning(true)}
      >
        <Target size={18} aria-hidden="true" />
        <span>More ways to learn</span>
        <ChevronRight size={16} aria-hidden="true" />
      </button>
      <div className={css.hero}>
        <h2>Hey! Dipak this side.</h2>
        <p lang="hi">आज किस चीज़ में मदद चाहिए?</p>
        <p className={css.hint}>AI mentor based on Dipak’s approved material</p>
        <button type="button" className={css.readMore} onClick={onAbout}>
          Read more
        </button>
      </div>
      {/* Dipak's ten categories, open on Mentor's first screen, not behind
          More ways to learn (Dipak, call of 12 Dec 2026: keep the ten
          categories as they were; half of what a salesperson needs they'd
          never think to ask until they see it). */}
      <section className={css.mentorTopics} aria-label="Dipak’s 10 topics">
        <p className={css.mentorTopicsHead}>
          Dipak’s 10 topics
          <span>{QUESTIONS.length} lessons</span>
        </p>
        <div className={css.mentorTopicGrid}>
          {CATEGORIES.map((category) => (
            <button
              key={category.id}
              type="button"
              className={`${css.mentorTopic} ${ad[toneOfCategory(category.id)]}`}
              onClick={() => go({ kind: "category", id: category.id })}
            >
              <span className={css.mentorTopicArt} aria-hidden="true">
                <TopicArt category={category.id} size={30} />
              </span>
              <span className={css.mentorTopicWords}>
                <strong>{category.name}</strong>
                <span lang="hi">{CATEGORY_LABELS[category.id]}</span>
              </span>
            </button>
          ))}
        </div>
      </section>
      <div className={css.starters} aria-label="Start a conversation">
        <button
          type="button"
          disabled={busy}
          onClick={() => onAsk("Customer says price is high")}
        >
          <strong>Price objection</strong>
          <span lang="hi">ग्राहक कह रहा है कीमत ज़्यादा है</span>
        </button>
        {/* A starter answers here, in the chat; it never leaves for Calls
            (owner, 12 Dec 2026: "it redirects to calls"). */}
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            onAsk(
              report
                ? "What can I do better in my last call?"
                : "How can I ask better discovery questions?",
            )
          }
        >
          {report ? (
            <>
              <strong>Improve my last call</strong>
              <span lang="hi">पिछली कॉल में क्या बेहतर कर सकता हूँ?</span>
            </>
          ) : (
            <>
              <strong>Ask better questions</strong>
              <span lang="hi">ग्राहक की ज़रूरत कैसे समझूँ?</span>
            </>
          )}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onAsk("Practise closing with me")}
        >
          <strong>Practise closing</strong>
          <span lang="hi">बात को डील तक कैसे ले जाऊँ?</span>
        </button>
      </div>
      <Sheet
        open={learning}
        onClose={() => setLearning(false)}
        title="More ways to learn"
        wide="center"
      >
        <DsScope>
          <nav className={css.drawerNav} aria-label="Learning options">
            <p className={css.suggestionLabel}>Build your skills</p>
            <button
              type="button"
              onClick={() => select(() => go({ kind: "lesson", id: "PG01" }))}
            >
              <BookOpen size={20} aria-hidden="true" />
              Start training
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                select(() =>
                  onAsk(
                    "Practise a price objection with me as a fictional buyer",
                  ),
                )
              }
            >
              <MessageCircle size={20} aria-hidden="true" />
              Start roleplay
            </button>
            <button
              type="button"
              onClick={() => select(() => go({ kind: "missions" }))}
            >
              <Target size={20} aria-hidden="true" />
              My Next-Call Missions
              {missions !== null && <span>{missions} active</span>}
            </button>
            {recent && (
              <button
                type="button"
                disabled={busy}
                onClick={() => select(() => onResume(recent.id))}
              >
                <History size={20} aria-hidden="true" />
                Continue learning
              </button>
            )}
            {challenge && (
              <button
                type="button"
                onClick={() => select(() => go({ kind: "lesson", id: "PB03" }))}
              >
                <Zap size={20} aria-hidden="true" />
                Daily 2-minute challenge
              </button>
            )}
            {challenge && (
              <button type="button" onClick={onDismissChallenge}>
                Dismiss daily challenge
              </button>
            )}
            <button
              type="button"
              onClick={() => select(() => go({ kind: "topics" }))}
            >
              <BookOpen size={20} aria-hidden="true" />
              Explore topics
            </button>
            <button
              type="button"
              onClick={() => select(() => go({ kind: "saved" }))}
            >
              <Bookmark size={20} aria-hidden="true" />
              Saved lessons
            </button>
            <button type="button" onClick={() => select(onSaved)}>
              <Bookmark size={20} aria-hidden="true" />
              Saved answers
            </button>
            <a href="/growth">
              <ChartNoAxesColumn size={20} aria-hidden="true" />
              My growth
            </a>
            <button
              type="button"
              onClick={() => select(() => go({ kind: "search" }))}
            >
              <BookOpen size={20} aria-hidden="true" />
              Search all lessons
            </button>
            <button
              type="button"
              aria-expanded={formats}
              onClick={() => setFormats(!formats)}
            >
              <MessageCircle size={20} aria-hidden="true" />
              All practice formats
              <ChevronRight size={18} aria-hidden="true" />
            </button>
            {formats && (
              <div
                className={css.practiceFormats}
                aria-label="Practice formats"
              >
                {[
                  [
                    "Problem diagnosis",
                    "Help me find the real reason for a price objection",
                  ],
                  [
                    "Predict the response",
                    "Help me practise predicting a buyer response without assuming their motive",
                  ],
                  [
                    "Find the mistake",
                    "Show me a fictional sales dialogue and ask what was missed",
                  ],
                  [
                    "Complete the conversation",
                    "Give me one fictional customer line so I can practise my reply",
                  ],
                  [
                    "Customer roleplay",
                    "Practise a price objection with me as a fictional buyer",
                  ],
                  [
                    "Choose the better question",
                    "Help me compare discovery questions in a fictional sales situation",
                  ],
                  [
                    "Confidence check",
                    "Help me decide what to practise before my next sales call",
                  ],
                  [
                    "Challenge your thinking",
                    "Help me reflect on old thinking versus better thinking about price objections",
                  ],
                  [
                    "Personal experience",
                    "Help me think through a sales experience I want to share",
                  ],
                  [
                    "Compare two salespeople",
                    "Compare two fictional replies to a price objection and ask me which helps more",
                  ],
                  [
                    "Situation twist",
                    "Help me practise a price objection where the buyer also needs a partner approval",
                  ],
                  [
                    "Teach it back",
                    "Help me explain price objections in my own words",
                  ],
                ].map(([label, question]) => (
                  <button
                    key={label}
                    type="button"
                    disabled={busy}
                    onClick={() => select(() => onAsk(question))}
                  >
                    {label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    select(() => go({ kind: "lesson", id: "PB03" }))
                  }
                >
                  Listen and identify · lesson text
                </button>
                <button
                  type="button"
                  onClick={() =>
                    select(() => go({ kind: "lesson", id: "PB03" }))
                  }
                >
                  Scenario and three choices
                </button>
                <button
                  type="button"
                  onClick={() => select(() => go({ kind: "missions" }))}
                >
                  Real-call challenge
                </button>
              </div>
            )}
            <details className={css.sampleCall}>
              <summary>Suggested from sample call</summary>
              <p>
                Fictional example: a buyer says the price is high. Try asking
                what they are comparing before discussing a discount.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  select(() =>
                    onAsk(
                      "Practise a price objection with me as a fictional buyer",
                    ),
                  )
                }
              >
                Practise
              </button>
            </details>
            {report && (
              <a href={`/analysis/calls/${encodeURIComponent(report)}`}>
                <MessageCircle size={20} aria-hidden="true" />
                Suggested from your last call
                <ChevronRight size={18} aria-hidden="true" />
              </a>
            )}
          </nav>
        </DsScope>
      </Sheet>
    </div>
  );
}
