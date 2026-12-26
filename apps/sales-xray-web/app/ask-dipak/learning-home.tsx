"use client";

import {
  BookOpen,
  Bookmark,
  ChartNoAxesColumn,
  ChevronRight,
  Handshake,
  History,
  IndianRupee,
  Info,
  LibraryBig,
  Lightbulb,
  MessageCircle,
  MessageSquareQuote,
  Phone,
  Search,
  X,
  Zap,
  Pin,
  Target,
  UsersRound,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useOnPhone } from "../ui/desk";
import { Skeleton } from "../ui/kit";
import { look, PlateRow } from "../ui/one/one";
import type { Mission } from "./coaching-client";
import { yesLine } from "./copy";
import { go } from "./nav";
import { useTrainingRights } from "./practice/practice";
import { TopicIcon } from "./topic-icons";
import { CATEGORIES, CATEGORY_LABELS, QUESTIONS } from "./library";
import { toneOfCategory } from "./tones";
import ad from "./ask-dipak.module.css";
import css from "./chat.module.css";
import styles from "./places.module.css";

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
  pinned,
  maxPinned,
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
  /** The seller's pinned skills (active missions), undefined until they are
   *  known, and how many may be pinned. */
  pinned?: readonly Mission[];
  maxPinned?: number;
  report: string | null;
  recent?: { id: string; title: string };
  onResume: (id: string) => void;
  onAsk: (text: string) => void;
  /** The lesson of today's challenge; null once it is put away. */
  challenge: string | null;
  onDismissChallenge: () => void;
  onSaved: () => void;
  onAbout: () => void;
}) {
  const [formats, setFormats] = useState(false);
  const phone = useOnPhone();
  const rights = useTrainingRights();
  return (
    <div className={`${css.welcome} ${styles.lessons}`}>
      {/* A library opens with its search. */}
      <button
        data-sx-feature="askdipak_learning_home_search_lessons"
        type="button"
        className={styles.search}
        onClick={() => go({ kind: "search" })}
      >
        <Search size={20} aria-hidden="true" />
        Search {QUESTIONS.length} lessons
      </button>
      {/* One clear next step: where the seller left off, then today's two
          minutes; everything else waits below. */}
      {recent || challenge || rights.sells || rights.team ? (
        <section className={css.mentorNext} aria-label="Next step">
          {recent ? (
            <button
              data-sx-feature="askdipak_learning_home_continue_learning"
              type="button"
              className={css.mentorContinue}
              disabled={busy}
              onClick={() => onResume(recent.id)}
            >
              <span className={css.mentorContinueMark} aria-hidden="true">
                <History size={20} />
              </span>
              <span className={css.mentorTopicWords}>
                <strong>Continue learning</strong>
                <span>{recent.title}</span>
              </span>
              <ChevronRight size={20} aria-hidden="true" />
            </button>
          ) : null}
          {/* Does the skill reach the calls: this week's practice, and for who
              sees the team, whom to help first (practice/). */}
          {rights.sells ? (
            <button
              data-sx-feature="askdipak_learning_home_practice"
              type="button"
              className={css.mentorContinue}
              onClick={() => go({ kind: "practice", screen: "today" })}
            >
              <span className={css.mentorContinueMark} aria-hidden="true">
                <Target size={20} />
              </span>
              <span className={css.mentorTopicWords}>
                <strong>This week’s practice</strong>
                <span>A short test, then your real calls</span>
              </span>
              <ChevronRight size={20} aria-hidden="true" />
            </button>
          ) : null}
          {rights.team ? (
            <button
              data-sx-feature="askdipak_learning_home_team_training"
              type="button"
              className={css.mentorContinue}
              onClick={() => go({ kind: "practice", screen: "team" })}
            >
              <span className={css.mentorContinueMark} aria-hidden="true">
                <UsersRound size={20} />
              </span>
              <span className={css.mentorTopicWords}>
                <strong>Team training</strong>
                <span>Who to help first</span>
              </span>
              <ChevronRight size={20} aria-hidden="true" />
            </button>
          ) : null}
          {challenge ? (
            <div className={css.mentorChallenge}>
              <button
                data-sx-feature="askdipak_learning_home_daily_2_minute_challenge"
                type="button"
                onClick={() => go({ kind: "lesson", id: challenge })}
              >
                <span className={css.mentorActionMark} aria-hidden="true">
                  <Zap size={20} />
                </span>
                <span className={css.mentorTopicWords}>
                  <strong>
                    Daily <span className={css.whole}>2-minute</span> challenge
                  </strong>
                  <span>One situation, three choices</span>
                </span>
              </button>
              <button
                data-sx-feature="askdipak_learning_home_dismiss_daily_challenge"
                type="button"
                className={css.mentorDismiss}
                aria-label="Dismiss daily challenge"
                onClick={onDismissChallenge}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </section>
      ) : null}
      {/* The seller's pinned skills, the few Dipak asks about after each call
          (Dipak's call of 12 Dec 2026: pin 3-5 of the 150, unpin once
          confident). */}
      {phone && pinned?.length === 0 ? (
        // Nothing pinned: one row that opens where a skill is pinned.
        <section
          className={`${look.plate} ${css.mentorPinRow}`}
          aria-label="Pinned skills"
        >
          <PlateRow
            data-sx-feature="askdipak_learning_home_pin_first"
            icon={<Pin size={20} strokeWidth={1.75} />}
            name="Pin a skill from any lesson"
            label="Pin a skill from any lesson. Dipak asks about it after your calls."
            onClick={() => go({ kind: "topics" })}
          />
        </section>
      ) : (
        <section className={css.mentorPinned} aria-label="Pinned skills">
          <div className={css.mentorHead}>
            Pinned skills
            <button
              data-sx-feature="askdipak_learning_home_missions_open"
              type="button"
              aria-label="All pinned skills"
              onClick={() => go({ kind: "missions" })}
            >
              {pinned?.length && maxPinned
                ? `${pinned.length} of ${maxPinned}`
                : "All"}
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>
          {!pinned ? (
            <div className={css.mentorPinWait} aria-hidden="true">
              <Skeleton width="92%" height={10} radius="pill" />
              <Skeleton width="48%" height={10} radius="pill" />
            </div>
          ) : pinned.length ? (
            <ul className={css.mentorPinList}>
              {pinned.map((skill) => (
                <li key={skill.question_id}>
                  <button
                    data-sx-feature="askdipak_learning_home_lesson_open"
                    type="button"
                    onClick={() =>
                      go({ kind: "lesson", id: skill.question_id })
                    }
                  >
                    <Pin size={16} aria-hidden="true" />
                    <span className={css.mentorPinWords}>
                      <strong>{skill.title}</strong>
                      <span>
                        {yesLine(skill) ?? "Dipak asks after your next call"}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className={css.mentorPinEmpty}>
              Pin a skill from any lesson. Dipak asks about it after your calls.
            </p>
          )}
        </section>
      )}
      {/* Dipak's ten categories, open on Mentor's first screen (Dipak, call
          of 12 Dec 2026: half of what a salesperson needs they'd never think
          to ask until they see it). */}
      <section className={css.mentorTopics} aria-label="Dipak’s 10 topics">
        <div className={css.mentorHead}>Dipak’s 10 topics</div>
        <div className={css.mentorTopicGrid}>
          {CATEGORIES.map((category) => {
            return (
              <button
                data-sx-feature="askdipak_learning_home_category_open"
                key={category.id}
                type="button"
                className={`${css.mentorTopic} ${ad[toneOfCategory(category.id)]}`}
                // Its Hindi line stands on the topic's own page on a phone.
                aria-label={
                  phone
                    ? `${category.name}. ${CATEGORY_LABELS[category.id]}`
                    : undefined
                }
                onClick={() => go({ kind: "category", id: category.id })}
              >
                <span className={css.mentorTopicMark} aria-hidden="true">
                  <TopicIcon category={category.id} />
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
        <div className={css.mentorTools}>
          <button
            data-sx-feature="askdipak_learning_home_start_training"
            type="button"
            onClick={() => go({ kind: "lesson", id: "PG01" })}
          >
            <BookOpen size={20} aria-hidden="true" />
            Training
          </button>
          <button
            data-sx-feature="askdipak_learning_home_start_roleplay"
            type="button"
            disabled={busy}
            onClick={() =>
              rights.sells
                ? go({ kind: "practice", screen: "buyers" })
                : onAsk(
                    "Practise a price objection with me as a fictional buyer",
                  )
            }
          >
            <MessageCircle size={20} aria-hidden="true" />
            Roleplay
          </button>
          {report ? (
            <Link
              data-sx-feature="askdipak_learning_home_from_your_last_call"
              href={`/analysis/calls/${encodeURIComponent(report)}`}
            >
              <Phone size={20} aria-hidden="true" />
              Last call
            </Link>
          ) : (
            <button
              data-sx-feature="askdipak_learning_home_all_topics"
              type="button"
              onClick={() => go({ kind: "topics" })}
            >
              <LibraryBig size={20} aria-hidden="true" />
              All lessons
            </button>
          )}
          <button
            data-sx-feature="askdipak_learning_home_saved_lessons"
            type="button"
            onClick={() => go({ kind: "saved" })}
          >
            <Bookmark size={20} aria-hidden="true" />
            Saved lessons
          </button>
          <button
            data-sx-feature="askdipak_learning_home_saved_answers"
            type="button"
            onClick={onSaved}
          >
            <MessageSquareQuote size={20} aria-hidden="true" />
            Saved answers
          </button>
          <Link
            data-sx-feature="askdipak_learning_home_my_growth"
            href="/growth"
          >
            <ChartNoAxesColumn size={20} aria-hidden="true" />
            My growth
          </Link>
        </div>
        <button
          data-sx-feature="askdipak_learning_home_all_practice_formats"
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
                data-sx-feature="askdipak_learning_home_ask"
                key={label}
                type="button"
                disabled={busy}
                onClick={() => onAsk(question)}
              >
                {label}
              </button>
            ))}
            <button
              data-sx-feature="askdipak_learning_home_lesson_open"
              type="button"
              onClick={() => go({ kind: "lesson", id: "PB03" })}
            >
              Listen and identify · lesson text
            </button>
            <button
              data-sx-feature="askdipak_learning_home_scenario_and_three"
              type="button"
              onClick={() => go({ kind: "lesson", id: "PB03" })}
            >
              Scenario and three choices
            </button>
            <button
              data-sx-feature="askdipak_learning_home_real_call_challenge"
              type="button"
              onClick={() => go({ kind: "missions" })}
            >
              Real-call challenge
            </button>
          </div>
        )}
      </section>
      {/* Ask Dipak straight away: three full-width rows in the Pinned skills
          look, each one line of English and one of Hindi, never a sideways
          strip cut at the edge (owner, live bench 13 Dec 2026). A starter
          answers here, in the chat; it never leaves for Calls (owner, 12 Dec
          2026: "it redirects to calls"). */}
      <section className={css.mentorAsk} aria-label="Start a conversation">
        <p className={css.mentorHead}>Ask Dipak now</p>
        {(
          [
            {
              Icon: IndianRupee,
              title: "Price objection",
              hindi: "ग्राहक कह रहा है कीमत ज़्यादा है",
              ask: "Customer says price is high",
            },
            report
              ? {
                  Icon: Lightbulb,
                  title: "Improve my last call",
                  hindi: "पिछली कॉल में क्या बेहतर कर सकता हूँ?",
                  ask: "What can I do better in my last call?",
                }
              : {
                  Icon: Lightbulb,
                  title: "Ask better questions",
                  hindi: "ग्राहक की ज़रूरत कैसे समझूँ?",
                  ask: "How can I ask better discovery questions?",
                },
            {
              Icon: Handshake,
              title: "Practise closing",
              hindi: "बात को डील तक कैसे ले जाऊँ?",
              ask: "Practise closing with me",
            },
          ] as const
        ).map(({ Icon, title, hindi, ask }) => (
          <button
            data-sx-feature="askdipak_learning_home_ask"
            key={title}
            type="button"
            disabled={busy}
            onClick={() => onAsk(ask)}
          >
            <Icon size={18} aria-hidden="true" />
            <span className={css.mentorAskWords}>
              <strong>{title}</strong>
              <span lang="hi">{hindi}</span>
            </span>
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        ))}
      </section>
      <button
        data-sx-feature="askdipak_learning_home_read_more"
        type="button"
        className={styles.about}
        onClick={onAbout}
      >
        <Info size={14} aria-hidden="true" />
        AI mentor based on Dipak’s approved material
      </button>
    </div>
  );
}
