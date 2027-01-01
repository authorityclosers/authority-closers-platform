"use client";

/** The way to "What do I say?", where the owner switched it on. */

import { MessageCircleQuestion } from "lucide-react";
import { useState } from "react";

import type { OnWords } from "./founder-words";
import { SaySheet } from "./say-sheet";
import styles from "./say.module.css";

export function SayDoor({
  lead,
  on,
  className,
  onWords,
}: {
  lead: string;
  on: boolean;
  /** The look of the place it stands in. */
  className?: string;
  onWords?: OnWords;
}) {
  const [opened, setOpened] = useState({ open: false, round: 0 });
  if (!on) return null;
  return (
    <>
      <button
        type="button"
        className={className ?? styles.quiet}
        aria-haspopup="dialog"
        data-sx-feature="say_open"
        onClick={() =>
          setOpened(({ round }) => ({ open: true, round: round + 1 }))
        }
      >
        <MessageCircleQuestion size={17} aria-hidden="true" />
        <span>What do I say?</span>
      </button>
      {opened.round ? (
        <SaySheet
          key={opened.round}
          lead={lead}
          open={opened.open}
          onClose={() => setOpened((now) => ({ ...now, open: false }))}
          onWords={onWords}
        />
      ) : null}
    </>
  );
}
