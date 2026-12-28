"use client";

/**
 * The screen each step of the story stands on: the street of voices, the
 * words, and the way on in reach of the thumb. On a computer the street has
 * the left part and the words the right. The wait for a report stands on the
 * same screen, so nothing jumps when the story begins.
 */
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import type { ReactNode, TouchEvent } from "react";

import { oneGreen, Slide } from "../ui/one/one";
import type { Land, Look } from "./voice-land";
import { VoiceStage } from "./voice-stage";
import styles from "./call-story.module.css";

export function StoryFrame({
  land,
  look,
  playing = null,
  picture,
  label,
  still,
  name,
  full,
  stepKey,
  turned = "on",
  onBack,
  onTap,
  onTouchStart,
  onTouchEnd,
  children,
  foot,
}: {
  land?: Land;
  look?: Look;
  playing?: number | null;
  /** Another picture in the street's place (the wait for a report). */
  picture?: ReactNode;
  /** What the street shows, for a screen reader. */
  label?: string;
  still?: boolean;
  /** Whose call it is; long names slide. */
  name: string | null;
  full: Readonly<{ href: string; label: string }>;
  stepKey: string;
  turned?: "on" | "back";
  onBack: () => void;
  /** A tap on the picture: its left part goes back, the rest goes on. */
  onTap?: (way: 1 | -1) => void;
  onTouchStart?: (event: TouchEvent) => void;
  onTouchEnd?: (event: TouchEvent) => void;
  children: ReactNode;
  foot: ReactNode;
}) {
  return (
    <main
      {...oneGreen(styles.page)}
      data-step={stepKey}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      <header className={styles.bar}>
        <button
          type="button"
          className={styles.back}
          aria-label="Back"
          data-sx-feature="call_story_back"
          onClick={onBack}
        >
          <ArrowLeft size={22} aria-hidden="true" />
        </button>
        <span className={styles.name}>
          {name ? <Slide>{name}</Slide> : null}
        </span>
        <Link
          href={full.href}
          className={styles.full}
          data-sx-feature="call_story_full_report"
        >
          {full.label}
        </Link>
      </header>
      <div className={styles.street}>
        {picture ??
          (land && look ? (
            <VoiceStage
              land={land}
              look={look}
              playing={playing}
              label={label ?? ""}
              still={still}
            />
          ) : null)}
        {onTap ? (
          <>
            {([-1, 1] as const).map((way) => (
              <button
                key={way}
                type="button"
                tabIndex={-1}
                aria-hidden="true"
                className={styles.tap}
                data-way={way}
                data-sx-feature="call_story_tap"
                onClick={() => onTap(way)}
              />
            ))}
          </>
        ) : null}
      </div>
      <section className={styles.words}>
        <div key={stepKey} className={styles.step} data-turned={turned}>
          {children}
        </div>
        <div className={styles.foot}>{foot}</div>
      </section>
    </main>
  );
}
