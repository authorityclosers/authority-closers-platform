"use client";

/**
 * Hold and talk: a second way to answer, never the only one. The browser's
 * own speech to text hears it (ask-dipak/use-dictation.ts), the server's fixed
 * rules read the words, and nothing is saved until its plate is tapped.
 */

import { Check, Mic } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { speechAvailable, useDictation } from "../../ask-dipak/use-dictation";
import { notify } from "../../notice-center";
import { haptic } from "../../ui/haptics";
import { oneGreen } from "../../ui/one/one";
import { Sheet } from "../../ui/sheet";
import {
  CompanyError,
  readHeard,
  type Proposal,
  type Question,
} from "./company-client";
import styles from "./company-flow.module.css";

/** Off until the words about the microphone are settled for the website. */
const TALK_ON = false;
/** One answer is short; an open microphone is not left running. */
const LONGEST_MS = 30_000;
/** Let go sooner than this: it was a tap, and a second tap ends it. */
const HOLD_MS = 350;

export function talkOn(): boolean {
  const review =
    process.env.NODE_ENV !== "production" &&
    typeof window !== "undefined" &&
    (window as { sxTalkReview?: boolean }).sxTalkReview === true;
  return (TALK_ON || review) && speechAvailable();
}

export function TalkButton({
  busy,
  onSaid,
}: {
  busy: boolean;
  onSaid: (
    answers: readonly {
      question: Question;
      body: Readonly<Record<string, unknown>>;
    }[],
  ) => Promise<boolean>;
}) {
  const [heard, setHeard] = useState<readonly Proposal[] | null>(null);
  const [yes, setYes] = useState<readonly number[]>([]);
  const [reading, setReading] = useState(false);
  const pressed = useRef(0);
  const nothing = () =>
    notify({
      id: "welcome-setup",
      tone: "info",
      title: "Didn’t catch that",
      message: "Say it again, or tap your answer.",
    });
  const { listening, opening, toggle } = useDictation({
    language: "en-IN",
    onWords: async (words) => {
      if (!words) return nothing();
      setReading(true);
      try {
        const { proposals } = await readHeard(words);
        if (proposals.length) {
          setYes([]);
          setHeard(proposals);
        } else nothing();
      } catch (error) {
        notify({
          id: "welcome-setup",
          tone: "error",
          title: "That didn’t get through",
          message:
            error instanceof CompanyError
              ? error.message
              : "Try again in a moment.",
        });
      }
      setReading(false);
    },
    onFail: () =>
      notify({
        id: "welcome-setup",
        tone: "info",
        title: "The microphone is off",
        message: "Tap your answer.",
      }),
  });
  const latest = useRef(toggle);
  useEffect(() => {
    latest.current = toggle;
  });
  useEffect(() => {
    if (!listening) return;
    const timer = window.setTimeout(() => latest.current(), LONGEST_MS);
    return () => window.clearTimeout(timer);
  }, [listening]);
  const words = opening
    ? "Allow the microphone"
    : listening
      ? "Listening"
      : "Hold and talk";
  return (
    <>
      <button
        data-sx-feature="welcome_company_talk"
        type="button"
        className={styles.talk}
        data-on={listening ? "" : undefined}
        aria-pressed={listening}
        aria-label={words}
        disabled={busy || reading}
        onContextMenu={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          if (event.button !== 0 || listening) return;
          pressed.current = performance.now();
          haptic("tap");
          toggle();
        }}
        onPointerUp={() => {
          const held = performance.now() - pressed.current;
          if (pressed.current && held > HOLD_MS && listening) toggle();
        }}
        onClick={(event) => {
          // The pointer's own press began it; this is a second tap or a key.
          const began =
            pressed.current && performance.now() - pressed.current < HOLD_MS;
          const held = pressed.current && !began;
          pressed.current = 0;
          if (event.detail === 0 || (!began && !held)) toggle();
        }}
      >
        <Mic size={24} strokeWidth={2.2} aria-hidden="true" />
      </button>
      <Sheet
        data-sx-feature="welcome_company_talk_sheet"
        open={heard !== null}
        onClose={() => setHeard(null)}
        title="Is this right?"
        wide="center"
        {...oneGreen()}
        footer={
          <button
            data-sx-feature="welcome_company_talk_save"
            data-sx-kind="submit"
            type="button"
            className={styles.primary}
            disabled={busy || !yes.length}
            onClick={async () => {
              const chosen = (heard ?? []).filter((_, index) =>
                yes.includes(index),
              );
              if (await onSaid(chosen)) setHeard(null);
            }}
          >
            Next
          </button>
        }
      >
        <ul className={styles.heardList}>
          {(heard ?? []).map((each, index) => {
            const on = yes.includes(index);
            return (
              <li key={`${each.question}-${each.label}`}>
                <button
                  data-sx-feature="welcome_company_talk_confirm"
                  data-sx-kind="change"
                  type="button"
                  className={styles.row}
                  aria-pressed={on}
                  onClick={() =>
                    setYes(
                      on ? yes.filter((one) => one !== index) : [...yes, index],
                    )
                  }
                >
                  <strong>{each.label}</strong>
                  <Check
                    size={22}
                    strokeWidth={2.6}
                    aria-hidden="true"
                    data-check=""
                  />
                </button>
              </li>
            );
          })}
        </ul>
      </Sheet>
    </>
  );
}
