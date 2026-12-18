"use client";

/**
 * Ask Dipak's AI is Google Gemini. In the iPhone app each person says yes to
 * that once on that phone, before their first message goes (App Store 5.1.2(i),
 * 18 Dec 2026). "Not now" sends nothing, keeps the words, and the next send asks
 * again. The website and the Android app never show this.
 *
 * What the sheet lists is what the server sends (ask_dipak/chat_http.py and
 * provider_hub/mentor.py): the question as text, the same chat's earlier
 * messages and the lessons that match. Change the two together, with a new key.
 */

import { BookOpen, MessageSquareText, MessagesSquare } from "lucide-react";
import { useRef, useState } from "react";

import { isIPhoneApp } from "../in-app";
import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import css from "./ai-consent.module.css";

const KEY = "sx.ask-dipak-ai-ok.v1:";
/** People who agreed while the phone's storage was blocked: for this visit only. */
const agreedNow = new Set<string>();

function agreed(personId: string): boolean {
  if (agreedNow.has(personId)) return true;
  try {
    return localStorage.getItem(KEY + personId) !== null;
  } catch {
    return false;
  }
}

function remember(personId: string) {
  agreedNow.add(personId);
  try {
    localStorage.setItem(KEY + personId, new Date().toISOString());
  } catch {
    // Kept for this visit; the next one asks again.
  }
}

/** Whether a message may go to the AI now: always, outside the iPhone app. */
function mayAsk(personId: string): boolean {
  return !isIPhoneApp(navigator.userAgent, window) || agreed(personId);
}

const SENT = [
  { icon: MessageSquareText, text: "Your question, as text" },
  { icon: MessagesSquare, text: "Earlier messages in this chat" },
  { icon: BookOpen, text: "Dipak’s lessons that match it" },
] as const;

/**
 * Asks before the first message. `hold(send)` is true when the message must
 * wait for an answer: it then goes on Agree and never on Not now. Draw `sheet`
 * beside the composer.
 */
export function useAiConsent(personId: string) {
  const [open, setOpen] = useState(false);
  const waiting = useRef<(() => void) | null>(null);
  const hold = (send: () => void): boolean => {
    if (mayAsk(personId)) return false;
    waiting.current = send;
    setOpen(true);
    return true;
  };
  const close = () => {
    waiting.current = null;
    setOpen(false);
  };
  const agree = () => {
    const send = waiting.current;
    remember(personId);
    close();
    send?.();
  };
  return {
    hold,
    sheet: <AiConsentSheet open={open} onAgree={agree} onClose={close} />,
  };
}

export function AiConsentSheet({
  open,
  onAgree,
  onClose,
}: {
  open: boolean;
  onAgree: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet
      data-sx-feature="askdipak_ai_consent_sheet"
      open={open}
      onClose={onClose}
      wide="center"
      closeButton={false}
      title="Send this to Google Gemini?"
      footer={
        <div className={css.footer}>
          <Button
            data-sx-feature="askdipak_ai_consent_not_now"
            variant="ghost"
            onClick={onClose}
          >
            Not now
          </Button>
          <Button
            data-sx-feature="askdipak_ai_consent_agree"
            variant="primary"
            onClick={onAgree}
          >
            Agree
          </Button>
        </div>
      }
    >
      <div className={css.body}>
        <p>
          Google Gemini, an AI by Google, writes Ask Dipak’s answers. To do
          that, Sales XRay sends Google:
        </p>
        <ul className={css.sent}>
          {SENT.map(({ icon: Icon, text }) => (
            <li key={text}>
              <Icon size={20} aria-hidden="true" />
              {text}
            </li>
          ))}
        </ul>
        <p>
          Sales XRay does not add your name, leads, calls or recordings.{" "}
          <a
            data-sx-feature="askdipak_ai_consent_privacy"
            href="/privacy"
            target="_blank"
            rel="noreferrer"
          >
            Privacy policy
          </a>
        </p>
      </div>
    </Sheet>
  );
}
