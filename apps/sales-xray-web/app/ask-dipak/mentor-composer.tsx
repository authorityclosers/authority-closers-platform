"use client";

import { Mic, Send, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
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
};
type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

export function MentorComposer({
  onSend,
  busy = false,
}: {
  onSend: (text: string) => void;
  busy?: boolean;
}) {
  const [draft, setDraft] = useState("");
  const [language, setLanguage] = useState("hi-IN");
  const [listening, setListening] = useState(false);
  const recognition = useRef<Recognition | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const stop = () => {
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
  };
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

  const speak = () => {
    if (recognition.current) {
      stop();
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
      active.lang = language;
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
        onSubmit={(event) => {
          event.preventDefault();
          const text = draft.trim();
          if (!text || busy) return;
          stop();
          onSend(text);
          setDraft("");
        }}
      >
        <label className={css.language}>
          Voice language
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
        <label className={css.draft}>
          Your sales question
          <textarea
            ref={field}
            rows={2}
            value={draft}
            maxLength={2000}
            placeholder="आज किस चीज़ में मदद चाहिए?"
            onChange={(event) => setDraft(event.target.value)}
          />
        </label>
        <div className={css.actions}>
          <Button
            type="button"
            aria-label={listening ? "Stop microphone" : "Speak question"}
            aria-pressed={listening}
            icon={listening ? <Square size={18} /> : <Mic size={18} />}
            onClick={speak}
            disabled={busy}
          >
            {listening ? "Stop" : "Speak"}
          </Button>
          <Button
            type="submit"
            variant="primary"
            icon={<Send size={18} />}
            disabled={busy || !draft.trim()}
          >
            Send question
          </Button>
        </div>
        <p className={css.hint} role="status">
          {listening
            ? "Listening… tap Stop when finished."
            : "Review or edit the words, then Send. Voice uses your browser’s speech service when available."}
        </p>
      </form>
    </DsScope>
  );
}
