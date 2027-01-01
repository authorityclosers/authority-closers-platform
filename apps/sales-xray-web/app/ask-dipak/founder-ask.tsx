"use client";

/**
 * Under a reply the founder has not given yet: "Ask your founder", his words
 * to look at once before they go, and, asked from here, where it stands. The
 * answer comes back to this very place, for this one person only.
 */
import { Lock, MessageCircleQuestion } from "lucide-react";
import { useState } from "react";

import { Sheet } from "../ui/sheet";
import { AskForm } from "./brain-asks";
import { first } from "./brain-who";
import type { ChatMessage } from "./chat-state";
import type { OwnAsk } from "./founders-brain-client";
import styles from "./founder-ask.module.css";
import brain from "./founders-brain.module.css";

const COPY = {
  en: {
    ask: "Ask your founder",
    waits: "Asked your founder. You get a notice when it is answered.",
    from: (name: string) => `${name} answered you`,
    founder: "Your founder",
    only: "This answer is only for you",
  },
  hi: {
    ask: "अपने संस्थापक से पूछें",
    waits: "संस्थापक से पूछ लिया है। जवाब आते ही आपको सूचना मिलेगी।",
    from: (name: string) => `${name} का जवाब`,
    founder: "आपके संस्थापक",
    only: "यह जवाब सिर्फ़ आपके लिए है",
  },
  mr: {
    ask: "तुमच्या संस्थापकांना विचारा",
    waits: "संस्थापकांना विचारले आहे. उत्तर आले की तुम्हाला सूचना मिळेल.",
    from: (name: string) => `${name} यांचे उत्तर`,
    founder: "तुमचे संस्थापक",
    only: "हे उत्तर फक्त तुमच्यासाठी आहे",
  },
  hinglish: {
    ask: "Apne founder se poochho",
    waits: "Founder se pooch liya hai. Jawab aate hi aapko notice milega.",
    from: (name: string) => `${name} ka jawab`,
    founder: "Aapke founder",
    only: "Yeh jawab sirf aapke liye hai",
  },
} as const;

export function FounderAsk({
  message,
  latest,
  question,
  thread,
}: {
  message: ChatMessage;
  /** The offer stands under the newest reply alone; what was asked stays. */
  latest: boolean;
  /** What he had asked, as he said it. */
  question: string;
  thread?: string;
}) {
  const copy = COPY[message.language ?? "en"];
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState<OwnAsk | null>(null);
  const now = message.founder_asked ?? asked;
  if (!now && !latest && !open) return null;
  // Answered, and put away since: nothing is left to say or to wait for.
  if (now?.answered && !now.answer) return null;
  if (now?.answered)
    return (
      <section className={styles.answer}>
        <strong>{copy.from(now.by ? first(now.by) : copy.founder)}</strong>
        <small>{now.question}</small>
        <p>{now.answer}</p>
        {now.only_you ? (
          <small className={styles.only}>
            <Lock size={14} aria-hidden="true" />
            {copy.only}
          </small>
        ) : null}
      </section>
    );
  return (
    <>
      {now ? (
        <p className={styles.waits} role="status">
          {copy.waits}
        </p>
      ) : (
        <button
          data-sx-feature="askdipak_chat_message_ask_founder"
          type="button"
          className={styles.ask}
          onClick={() => setOpen(true)}
        >
          <MessageCircleQuestion size={18} aria-hidden="true" />
          {copy.ask}
        </button>
      )}
      <Sheet
        data-sx-feature="askdipak_chat_message_ask_founder_sheet"
        open={open}
        onClose={() => setOpen(false)}
        title={COPY.en.ask}
        wide="center"
      >
        <div className={brain.screen}>
          <AskForm
            begins={question}
            from={thread ? { chat: thread, message: message.id } : undefined}
            onAsked={setAsked}
            onDone={() => setOpen(false)}
          />
        </div>
      </Sheet>
    </>
  );
}
