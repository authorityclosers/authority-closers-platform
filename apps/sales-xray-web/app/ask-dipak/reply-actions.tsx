"use client";

import {
  BookOpen,
  Bookmark,
  Check,
  Copy,
  ChevronRight,
  MessageCircle,
  MoreHorizontal,
  Pin,
  UserRound,
  Volume2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../ds";
import { DsScope } from "../ds/scope";
import { Sheet } from "../ui/sheet";
import { notify } from "../notice-center";
import { readGrowth, setActive, type Growth } from "./coaching-client";
import { setItem } from "./progress";
import type { ChatMessage } from "./chat-state";
import { go } from "./nav";
import { PRACTISE } from "./practise";
import { plainAnswer } from "./answer-blocks";
import css from "./chat.module.css";

/** Listen stays off until Dipak's own cloned voice is in: the browser voice
 *  sounded bad (owner, 12 Dec 2026: "Listen cha feature band kar"). */
export const LISTEN_ON = false;

export const REPLY_ACTIONS = [
  ["Explain simply", "Use a simpler explanation", MessageCircle],
  ["More detail", "Go deeper into the lesson", BookOpen],
  ["Give me a dialogue", "A line to try on your next call", MessageCircle],
  ["Test me", "Try the lesson’s three choices", Check],
  ["Practise with me", "Try a fictional buyer situation", UserRound],
  ["Open related sample lesson", "Read the full approved lesson", BookOpen],
  ["End for now", "Keep this chat and return home", X],
] as const;

let stopVoice: (() => void) | null = null;

export function ReplyActions({
  message,
  active,
  busy,
  onAsk,
  onEnd,
  onSave,
  activeLessons,
  onGrowthChange,
}: {
  message: ChatMessage;
  active: boolean;
  busy: boolean;
  onAsk?: (text: string) => void;
  onEnd?: () => void;
  onSave?: (saved: boolean) => Promise<void>;
  activeLessons?: readonly string[];
  onGrowthChange?: (growth: Growth) => void;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pinning, setPinning] = useState(false);
  const [pinnedLesson, setPinnedLesson] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const speech = useRef<SpeechSynthesisUtterance | null>(null);
  const mounted = useRef(true);
  const lock = useRef(false);
  const saveLock = useRef(false);
  const lesson = message.lesson_id ?? message.related_lesson_id;
  const pinned = Boolean(
    lesson &&
      (activeLessons
        ? activeLessons.includes(lesson)
        : pinnedLesson === lesson),
  );
  const stopSpeaking = useCallback(function stopCurrentVoice() {
    const active = speech.current;
    if (!active) return;
    speech.current = null;
    active.onend = active.onerror = null;
    window.speechSynthesis?.cancel();
    if (mounted.current) setSpeaking(false);
    if (stopVoice === stopCurrentVoice) stopVoice = null;
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stopSpeaking();
    };
  }, [stopSpeaking]);
  const failed = (title: string, message: string) =>
    notify({ id: "ask-dipak-action", tone: "error", title, message });
  const pin = async () => {
    if (!lesson || lock.current) return;
    lock.current = true;
    setPinning(true);
    try {
      const growth = await readGrowth();
      onGrowthChange?.(growth);
      if (growth.active.includes(lesson)) {
        if (mounted.current) setPinnedLesson(lesson);
        return;
      }
      // Await the saved mission before focus; the server enforces its active cap.
      if (!(await setItem(lesson, "mission", true)))
        throw new Error("Couldn’t save this skill. Try again.");
      const updated = await setActive(lesson, true);
      onGrowthChange?.(updated);
      if (mounted.current) setPinnedLesson(lesson);
      notify({
        id: "ask-dipak-pin",
        tone: "info",
        title: "Skill pinned",
        message:
          "Dipak asks about it after your calls. It is in Pinned skills.",
      });
    } catch (error) {
      failed(
        "Couldn’t pin this skill",
        error instanceof Error
          ? error.message
          : "Try again from Pinned skills.",
      );
    } finally {
      lock.current = false;
      if (mounted.current) setPinning(false);
    }
  };
  const listen = () => {
    if (speech.current) {
      stopSpeaking();
      return;
    }
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      notify({
        id: "ask-dipak-listen",
        tone: "info",
        title: "Audio is unavailable here",
        message: "You can read the full answer above.",
      });
      return;
    }
    stopVoice?.();
    const utterance = new SpeechSynthesisUtterance(plainAnswer(message.text));
    utterance.lang = {
      en: "en-IN",
      hi: "hi-IN",
      mr: "mr-IN",
      hinglish: "hi-IN",
    }[message.language ?? "en"];
    utterance.onend = utterance.onerror = () => {
      speech.current = null;
      if (stopVoice === stopSpeaking) stopVoice = null;
      if (mounted.current) setSpeaking(false);
    };
    speech.current = utterance;
    stopVoice = stopSpeaking;
    setSpeaking(true);
    window.speechSynthesis.speak(utterance);
  };
  const select = (index: number) => {
    setOpen(false);
    if (index === 6) {
      onEnd?.();
      return;
    }
    if (index === 1 || index === 3 || index === 5) {
      if (lesson) go({ kind: "lesson", id: lesson });
      return;
    }
    onAsk?.(index === 4 ? PRACTISE : REPLY_ACTIONS[index][0]);
  };
  return (
    <>
      <div className={css.replyActions} aria-label="Answer actions">
        {LISTEN_ON ? (
          <button
            data-sx-feature="askdipak_reply_actions_listen"
            type="button"
            onClick={listen}
            aria-pressed={speaking}
          >
            <Volume2 size={17} aria-hidden="true" />
            {speaking ? "Stop" : "Listen"}
          </button>
        ) : null}
        <button
          data-sx-feature="askdipak_reply_save"
          type="button"
          disabled={saving || !onSave}
          aria-pressed={Boolean(message.saved)}
          onClick={async () => {
            if (saveLock.current || !onSave) return;
            saveLock.current = true;
            setSaving(true);
            try {
              await onSave(!message.saved);
            } catch {
              failed(
                "Couldn’t save this answer",
                "Try Save again. Your chat is kept in History.",
              );
            } finally {
              saveLock.current = false;
              if (mounted.current) setSaving(false);
            }
          }}
        >
          <Bookmark size={17} aria-hidden="true" />
          {message.saved ? "Saved" : "Save"}
        </button>
        <button
          data-sx-feature="askdipak_reply_actions_pin"
          type="button"
          disabled={!lesson || pinning || pinned}
          onClick={() => void pin()}
          title={
            lesson
              ? "Pin this lesson’s skill"
              : "Open an approved lesson to pin a skill"
          }
        >
          <Pin size={17} aria-hidden="true" />
          {pinned ? "Pinned" : "Pin skill"}
        </button>
        <button
          data-sx-feature="askdipak_reply_actions_more_answer_actions"
          type="button"
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label="More answer actions"
        >
          <MoreHorizontal size={17} aria-hidden="true" />
          More
        </button>
      </div>
      {speaking && (
        <p className={css.hint} role="status">
          Browser voice · not Dipak’s voice
        </p>
      )}
      <Sheet
        data-sx-feature="askdipak_reply_reply_actions_sheet"
        open={open}
        onClose={() => setOpen(false)}
        title="Reply actions"
        wide="center"
        footer={
          <Button
            data-sx-feature="askdipak_reply_actions_copied"
            type="button"
            variant="secondary"
            aria-label={copied ? "Copied reply" : "Copy reply"}
            onClick={() => {
              void navigator.clipboard
                ?.writeText(plainAnswer(message.text))
                .then(() => setCopied(true))
                .catch(() =>
                  failed(
                    "Couldn’t copy this answer",
                    "Select the answer text to copy it.",
                  ),
                );
            }}
          >
            <Copy size={18} aria-hidden="true" />
            {copied ? "Copied" : "Copy reply"}
          </Button>
        }
      >
        <DsScope>
          <div className={css.drawerNav} aria-label="Reply actions">
            {REPLY_ACTIONS.map(([label, , Icon], index) => (
              <button
                data-sx-feature="askdipak_reply_action"
                key={label}
                type="button"
                disabled={
                  index === 6
                    ? !onEnd
                    : index === 1 || index === 3 || index === 5
                      ? !lesson
                      : !active || busy || !onAsk
                }
                onClick={() => select(index)}
              >
                <Icon size={20} aria-hidden="true" />
                {label}
                <ChevronRight size={18} aria-hidden="true" />
              </button>
            ))}
          </div>
        </DsScope>
      </Sheet>
    </>
  );
}
