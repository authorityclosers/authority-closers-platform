"use client";

/**
 * The mic in Ask Dipak's question box and Founders Brain's answers: the
 * browser's (or the phone app's) own speech to text, one stretch of talking
 * per tap. The words come back as text to review; no audio is sent or kept by
 * our code, and nothing is sent or saved by itself.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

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

const speechOf = () => {
  const win = window as SpeechWindow;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition;
};

/** Whether this browser or app turns speech into text at all. */
export const speechAvailable = () => Boolean(speechOf());

function drop(active: Recognition) {
  active.onresult = active.onerror = active.onend = null;
  try {
    active.abort();
  } catch {
    /* Some WebViews are already stopped. */
  }
}

export function useDictation({
  language,
  onWords,
  onFail,
}: {
  language: string;
  /** The words just heard ("" when none were made out). */
  onWords: (words: string) => void;
  /** No speech here, or the microphone was refused or failed. */
  onFail: (reason: "missing" | "failed") => void;
}) {
  const supported = useSyncExternalStore(
    () => () => {},
    speechAvailable,
    () => false,
  );
  const [listening, setListening] = useState(false);
  const recognition = useRef<Recognition | null>(null);

  /** Stops at once; words still on their way are ignored. */
  const stop = useCallback(() => {
    const active = recognition.current;
    recognition.current = null;
    if (active) drop(active);
    setListening(false);
  }, []);
  useEffect(
    () => () => {
      const active = recognition.current;
      recognition.current = null;
      if (active) drop(active);
    },
    [],
  );
  // Recognition belongs to the selected language, never to an old picker value.
  useEffect(() => {
    const active = recognition.current;
    if (active && active.lang !== language) stop();
  }, [language, stop]);

  /** Starts listening; tapped again, finishes and keeps what was said. */
  const toggle = () => {
    if (recognition.current) {
      const active = recognition.current;
      if (active.stop) active.stop();
      else stop();
      return;
    }
    const Speech = speechOf();
    if (!Speech) {
      onFail("missing");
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
        onWords(
          Array.from(event.results, (result) => result[0]?.transcript ?? "")
            .join(" ")
            .trim(),
        );
      };
      active.onerror = () => {
        if (recognition.current === active) {
          stop();
          onFail("failed");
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
      onFail("failed");
    }
  };

  return { supported, listening, toggle, stop };
}
