"use client";

import { ArrowUp, Mic, Send, Square } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../ds";
import { DsScope } from "../ds/scope";
import { notify } from "../notice-center";
import css from "./mentor.module.css";

/** Browser speech is optional. No audio is sent by our code or retained here. */
export type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult:
    | ((event: {
        results: ArrayLike<ArrayLike<{ transcript: string }>>;
      }) => void)
    | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  abort: () => void;
  stop?: () => void;
};
type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

export function MentorComposer({
  onSend,
  busy = false,
  value,
  onChange,
  voiceLanguage,
  compact = false,
  home = false,
}: {
  onSend: (text: string) => void;
  busy?: boolean;
  value?: string;
  onChange?: (text: string) => void;
  voiceLanguage?: string;
  compact?: boolean;
  home?: boolean;
}) {
  const [localDraft, setLocalDraft] = useState("");
  const draft = value ?? localDraft;
  const draftRef = useRef(draft);
  useLayoutEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  const setDraft = (next: string | ((text: string) => string)) => {
    const text = typeof next === "function" ? next(draftRef.current) : next;
    draftRef.current = text;
    if (onChange) onChange(text);
    else setLocalDraft(text);
  };
  const supported = useSyncExternalStore(
    () => () => {},
    () =>
      Boolean(
        (window as SpeechWindow).SpeechRecognition ??
          (window as SpeechWindow).webkitSpeechRecognition,
      ),
    () => false,
  );
  const beforeSpeech = useRef("");
  useEffect(() => {
    const win = window as SpeechWindow;
    const available = Boolean(
      win.SpeechRecognition ?? win.webkitSpeechRecognition,
    );
    if (compact && !available) {
      try {
        if (!sessionStorage.getItem("ask-dipak-voice-unavailable")) {
          sessionStorage.setItem("ask-dipak-voice-unavailable", "1");
          notify({
            id: "ask-dipak-mic",
            tone: "info",
            title: "Voice input is unavailable on this browser",
            message: "You can type your question below.",
          });
        }
      } catch {
        /* Text input stays available if storage is blocked. */
      }
    }
  }, [compact]);
  const [language, setLanguage] = useState("hi-IN");
  const [listening, setListening] = useState(false);
  const [voiceReview, setVoiceReview] = useState(false);
  const recognition = useRef<Recognition | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  // The one-line box grows with the question, up to five lines, then
  // scrolls; it never hides the first words (owner, live bench, 16 Dec
  // 2026: "the text box is ugly").
  const [tall, setTall] = useState(false);
  useLayoutEffect(() => {
    const box = field.current;
    if (!compact || !box) return;
    box.style.height = "auto";
    const height = Math.min(box.scrollHeight, 132);
    box.style.height = `${height}px`;
    setTall(height > 52);
  }, [compact, draft]);
  // Sent: the arrow lifts away and the rim flashes once.
  const [sent, setSent] = useState(false);
  const sentTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(sentTimer.current), []);
  const stop = useCallback(() => {
    const active = recognition.current;
    recognition.current = null;
    if (active) {
      active.onresult = active.onerror = active.onend = null;
      try {
        active.abort();
      } catch {
        /* Some WebViews are already stopped. */
      }
    }
    setListening(false);
  }, []);
  useEffect(
    () => () => {
      const active = recognition.current;
      recognition.current = null;
      if (active) {
        active.onresult = active.onerror = active.onend = null;
        try {
          active.abort();
        } catch {
          /* Some WebViews are already stopped. */
        }
      }
    },
    [],
  );

  useEffect(() => {
    const active = recognition.current;
    if (active && voiceLanguage && active.lang !== voiceLanguage) stop();
    // Recognition belongs to the selected language, never to an old picker value.
  }, [voiceLanguage, stop]);

  const speak = () => {
    if (recognition.current) {
      const active = recognition.current;
      if (active.stop) active.stop();
      else stop();
      return;
    }
    const win = window as SpeechWindow;
    const Speech = win.SpeechRecognition ?? win.webkitSpeechRecognition;
    const unavailable = () =>
      notify({
        id: "ask-dipak-mic",
        tone: "info",
        title: "Please type your question",
        message:
          "Voice input is unavailable or microphone access was declined. Your draft is kept.",
      });
    if (!Speech) {
      unavailable();
      field.current?.focus();
      return;
    }
    try {
      const active = new Speech();
      recognition.current = active;
      beforeSpeech.current = draftRef.current;
      active.lang = voiceLanguage ?? language;
      active.continuous = false;
      active.interimResults = false;
      active.onresult = (event) => {
        if (recognition.current !== active) return;
        const transcript = Array.from(
          event.results,
          (result) => result[0]?.transcript ?? "",
        )
          .join(" ")
          .trim();
        if (transcript) setVoiceReview(true);
        if (transcript)
          setDraft((text) =>
            [text.trim(), transcript].filter(Boolean).join(" "),
          );
        field.current?.focus();
      };
      active.onerror = () => {
        if (recognition.current === active) {
          stop();
          unavailable();
        }
      };
      active.onend = () => {
        if (recognition.current === active) {
          recognition.current = null;
          setListening(false);
        }
      };
      active.start();
      setListening(true);
    } catch {
      stop();
      unavailable();
    }
  };
  return (
    <DsScope>
      <form
        className={css.composer}
        data-compact={compact || undefined}
        data-listening={listening || undefined}
        data-tall={tall || undefined}
        data-filled={draft.trim() ? "" : undefined}
        data-sent={sent || undefined}
        onSubmit={(event) => {
          event.preventDefault();
          const text = draft.trim();
          if (!text || busy) return;
          stop();
          setVoiceReview(false);
          setSent(true);
          window.clearTimeout(sentTimer.current);
          sentTimer.current = window.setTimeout(() => setSent(false), 520);
          onSend(text);
          if (value === undefined) setDraft("");
        }}
      >
        {!compact && (
          <label className={css.language}>
            <span className={css.srOnly}>Voice language</span>
            <select
              value={language}
              onChange={(event) => {
                stop();
                setLanguage(event.target.value);
              }}
            >
              <option value="hi-IN">Hindi / Hinglish</option>
              <option value="en-IN">English</option>
              <option value="mr-IN">Marathi</option>
            </select>
          </label>
        )}
        <label className={css.draft}>
          <span className={compact ? css.srOnly : undefined}>
            Your sales question
          </span>
          <textarea
            ref={field}
            rows={compact ? 1 : 2}
            value={draft}
            maxLength={2000}
            placeholder={
              home
                ? "Type your own…"
                : compact
                  ? "Ask Dipak anything"
                  : "What do you want to practise?"
            }
            onChange={(event) => setDraft(event.target.value)}
          />
        </label>
        <div className={css.actions}>
          {(!compact || supported || home) && !(compact && sent) && (
            <Button
              type="button"
              aria-label={listening ? "Stop microphone" : "Speak question"}
              aria-pressed={listening}
              variant={
                compact && (!draft.trim() || listening)
                  ? "primary"
                  : "secondary"
              }
              icon={listening ? <Square size={18} /> : <Mic size={18} />}
              onClick={speak}
              disabled={busy}
            >
              {listening ? "Stop" : null}
            </Button>
          )}
          {listening && compact && (
            <Button
              type="button"
              onClick={() => {
                stop();
                setDraft(beforeSpeech.current);
              }}
            >
              Cancel
            </Button>
          )}
          {(!compact || draft.trim() || sent) && (
            <Button
              type="submit"
              variant="primary"
              aria-label={compact ? "Send" : undefined}
              icon={compact ? <ArrowUp size={20} /> : <Send size={18} />}
              disabled={busy || !draft.trim()}
            >
              {compact ? (
                <span className={css.srOnly}>Send</span>
              ) : (
                "Send question"
              )}
            </Button>
          )}
        </div>
        <p
          className={
            compact && !listening && !voiceReview ? css.srOnly : css.hint
          }
          role="status"
        >
          {listening
            ? "Listening… tap Stop when finished."
            : compact && !supported
              ? "Review your question, then Send."
              : "Browser speech. Review your words, then Send."}
        </p>
      </form>
    </DsScope>
  );
}
