"use client";

import {
  BookOpen,
  Bookmark,
  Brain,
  ChartNoAxesColumn,
  ChevronRight,
  Ear,
  Gem,
  Handshake,
  HeartHandshake,
  History,
  ListFilter,
  MessageCircle,
  Presentation,
  ScanSearch,
  Search,
  ShieldCheck,
  Target,
  TrendingUp,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { go } from "./nav";
import { CATEGORIES, CATEGORY_LABELS } from "./library";
import { toneOfCategory } from "./tones";
import ad from "./ask-dipak.module.css";
import css from "./chat.module.css";

/** One clean drawn mark per topic, by its meaning (owner, live bench, 12 Dec
    2026: the old drawings were "third class"). */
const TOPIC_ICONS: Readonly<Record<string, LucideIcon>> = {
  "01": Brain,
  "02": HeartHandshake,
  "03": Ear,
  "04": ScanSearch,
  "05": Gem,
  "06": ListFilter,
  "07": Presentation,
  "08": ShieldCheck,
  "09": Handshake,
  "10": TrendingUp,
};

const PRACTICE_FORMATS = [
  ["Problem diagnosis", "Help me find the real reason for a price objection"],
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
  ["Teach it back", "Help me explain price objections in my own words"],
] as const;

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
  const [formats, setFormats] = useState(false);
  return (
    <div className={css.welcome}>
      <div className={css.hero}>
        <h2>Hey! Dipak this side.</h2>
        <p lang="hi">आज किस चीज़ में मदद चाहिए?</p>
        <p className={css.hint}>AI mentor based on Dipak’s approved material</p>
        <button type="button" className={css.readMore} onClick={onAbout}>
          Read more
        </button>
      </div>
      {/* Dipak's ten categories, open on Mentor's first screen (Dipak, call
          of 12 Dec 2026: half of what a salesperson needs they'd never think
          to ask until they see it). */}
      <section className={css.mentorTopics} aria-label="Dipak’s 10 topics">
        <p className={css.mentorHead}>
          Dipak’s 10 topics
          <span>150+ lessons</span>
        </p>
        <div className={css.mentorTopicGrid}>
          {CATEGORIES.map((category) => {
            const Icon = TOPIC_ICONS[category.id] ?? BookOpen;
            return (
              <button
                key={category.id}
                type="button"
                className={`${css.mentorTopic} ${ad[toneOfCategory(category.id)]}`}
                onClick={() => go({ kind: "category", id: category.id })}
              >
                <span className={css.mentorTopicMark} aria-hidden="true">
                  <Icon size={22} strokeWidth={1.9} />
                </span>
                <span className={css.mentorTopicWords}>
                  <strong>{category.name}</strong>
                  <span lang="hi">{CATEGORY_LABELS[category.id]}</span>
                </span>
              </button>
            );
          })}
        </div>
      </section>
      {/* What sat behind More ways to learn is part of Mentor now, on the
          page (owner, live bench, 12 Dec 2026: "mentor ca ha part houun
          jaato"); Explore topics went, the topics are above. */}
      <section className={css.mentorTopics} aria-label="Learning options">
        <p className={css.mentorHead}>Practise with Dipak</p>
        {challenge && (
          <div className={css.mentorChallenge}>
            <button
              type="button"
              onClick={() => go({ kind: "lesson", id: "PB03" })}
            >
              <span className={css.mentorActionMark} aria-hidden="true">
                <Zap size={20} />
              </span>
              <span className={css.mentorTopicWords}>
                <strong>Daily 2-minute challenge</strong>
                <span>One situation, three choices</span>
              </span>
            </button>
            <button
              type="button"
              className={css.mentorDismiss}
              aria-label="Dismiss daily challenge"
              onClick={onDismissChallenge}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        )}
        <div className={css.mentorActions}>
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
          <button type="button" onClick={() => go({ kind: "missions" })}>
            <Target size={20} aria-hidden="true" />
            <span className={css.mentorActionWords}>
              My missions
              {missions ? <small>{missions} active</small> : null}
            </span>
          </button>
          {recent && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onResume(recent.id)}
            >
              <History size={20} aria-hidden="true" />
              Continue learning
            </button>
          )}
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
          <button type="button" onClick={() => go({ kind: "search" })}>
            <Search size={20} aria-hidden="true" />
            Search lessons
          </button>
          {report && (
            <a href={`/analysis/calls/${encodeURIComponent(report)}`}>
              <MessageCircle size={20} aria-hidden="true" />
              From your last call
            </a>
          )}
        </div>
        <button
          type="button"
          className={css.mentorMore}
          aria-expanded={formats}
          onClick={() => setFormats(!formats)}
        >
          All practice formats
          <ChevronRight size={18} aria-hidden="true" />
        </button>
        {formats && (
          <div className={css.practiceFormats} aria-label="Practice formats">
            {PRACTICE_FORMATS.map(([label, question]) => (
              <button
                key={label}
                type="button"
                disabled={busy}
                onClick={() => onAsk(question)}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => go({ kind: "lesson", id: "PB03" })}
            >
              Listen and identify · lesson text
            </button>
            <button
              type="button"
              onClick={() => go({ kind: "lesson", id: "PB03" })}
            >
              Scenario and three choices
            </button>
            <button type="button" onClick={() => go({ kind: "missions" })}>
              Real-call challenge
            </button>
          </div>
        )}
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
    </div>
  );
}
