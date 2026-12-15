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
  // As on ChatGPT's phone app (owner, live bench, 16 Dec 2026): one line
  // sits beside Send; once the question wraps, the words take the whole
  // width and grow upward, up to six lines, with Send below them. It stays
  // tall until the question is cut back, so it never flickers between the
  // two shapes.
  // The shape is set on the form itself (data-tall), not in React state, so
  // the box is measured again at its new width in the same frame.
  const shell = useRef<HTMLFormElement>(null);
  const tall = useRef(false);
  const tallFrom = useRef(0);
  useLayoutEffect(() => {
    const box = field.current;
    const form = shell.current;
    if (!compact || !box || !form) return;
    const fit = () => {
      box.style.height = "auto";
      const height = Math.min(box.scrollHeight, 156);
      box.style.height = `${height}px`;
      return height;
    };
    const height = fit();
    let next = tall.current;
    if (!draft.trim()) next = false;
    else if (!next && height > 52) {
      tallFrom.current = draft.length;
      next = true;
    } else if (next && draft.length < tallFrom.current - 6) next = false;
    if (next === tall.current) return;
    tall.current = next;
    if (next) form.dataset.tall = "";
    else delete form.dataset.tall;
    fit();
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
        ref={shell}
        className={css.composer}
        data-compact={compact || undefined}
        data-listening={listening || undefined}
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
              data-sx-feature="askdipak_composer_language"
              value={language}
              onChange={(event) => {
                stop();
                setLanguage(event.target.value);
              }}
            >
              <option value="hi-IN" data-sx-value="hindi">
                Hindi / Hinglish
              </option>
              <option value="en-IN" data-sx-value="english">
                English
              </option>
              <option value="mr-IN" data-sx-value="marathi">
                Marathi
              </option>
            </select>
          </label>
        )}
        <label className={css.draft}>
          <span className={compact ? css.srOnly : undefined}>
            Your sales question
          </span>
          <textarea
            data-sx-feature="askdipak_mentor_composer_draft"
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
          {/* Typing hides the mic; only Send remains (owner, 16 Dec 2026). */}
          {(!compact || supported || home) &&
            !(compact && !listening && (sent || draft.trim())) && (
              <Button
                data-sx-feature="askdipak_mentor_composer_speak"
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
              data-sx-feature="askdipak_mentor_composer_cancel"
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
              data-sx-feature="askdipak_send"
              data-sx-kind="submit"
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
