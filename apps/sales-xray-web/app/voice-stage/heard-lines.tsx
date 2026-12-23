"use client";

/**
 * What was said on this call, a line at a time, under its voice while the report
 * is made (owner, 22 Dec 2026). Real lines only, in the order they were said, each
 * for a few seconds: the first voice's come in from the left, the other's from the
 * right in its own tone. The box is two lines high from the start: until there are
 * words the step's own line stands in it, so nothing below ever moves.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { EarlyWords, SaidLine } from "../early-words";
import styles from "./heard-lines.module.css";

/** How long a line stands. */
export const HEARD_LINE_MS = 3_200;
/** Lines in one walk through the call, from its start to its end. */
const MOST_LINES = 18;

type Room = Readonly<{
  /** Width of the box, and of a stretch of text as it is drawn in it. */
  width: number;
  measure: (text: string) => number;
}>;

/** Two lines take this text whole at any wrapping: nothing is ever cut. */
function fits(text: string, { width, measure }: Room): boolean {
  const quoted = `“${text}”`;
  const longest = Math.max(...quoted.split(" ").map((word) => measure(word)));
  return measure(`${quoted} `) <= 2 * width - longest;
}

/**
 * The lines to show: the call is walked from start to end in even steps, and in
 * each step the longest line that fits is taken, a question or a change of voice
 * first.
 */
export function chooseLines(
  words: EarlyWords,
  room: Room | null,
  most = MOST_LINES,
): SaidLine[] {
  const readable = room
    ? words.lines.filter((line) => fits(line.text, room))
    : words.lines.filter((line) => line.text.length <= 64);
  if (readable.length <= most) return readable;
  const chosen: SaidLine[] = [];
  const share = readable.length / most;
  for (let step = 0; step < most; step += 1) {
    const before = chosen.at(-1);
    const worth = (line: SaidLine) =>
      line.text.length +
      (/[?？]\s*$/u.test(line.text) ? 18 : 0) +
      (before && before.voice !== line.voice ? 14 : 0);
    const group = readable.slice(
      Math.floor(step * share),
      Math.floor((step + 1) * share),
    );
    chosen.push(
      group.reduce((best, line) => (worth(line) > worth(best) ? line : best)),
    );
  }
  return chosen;
}

/** The box's width and its own type, measured without touching the page. */
function roomOf(box: HTMLElement): Room | null {
  const pen = document.createElement("canvas").getContext("2d");
  const width = box.clientWidth;
  if (!pen || !width) return null;
  const type = getComputedStyle(box);
  pen.font = `${type.fontWeight} ${type.fontSize} ${type.fontFamily}`;
  return { width, measure: (text) => pen.measureText(text).width };
}

export function HeardLines({
  words,
  children,
  className,
  onLine,
}: {
  words: EarlyWords | null;
  /** The line now on show, or null: the picture above lights its place. */
  onLine?: (line: SaidLine | null) => void;
  /** The step's own line: stands here until there are words. */
  children?: ReactNode;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<Room | null>(null);
  // Counts up for as long as the screen is looked at; the line is its place in the walk.
  const [turn, setTurn] = useState(0);

  useEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver !== "function") return;
    const measure = () => setRoom(roomOf(element));
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    // The page's own letters may arrive after the first measure.
    void document.fonts?.ready.then(measure);
    return () => watch.disconnect();
  }, []);

  const lines = useMemo(
    () => (words ? chooseLines(words, room) : []),
    [room, words],
  );
  const moving = lines.length > 1;
  useEffect(() => {
    if (!moving) return;
    const clock = window.setInterval(() => {
      if (document.visibilityState !== "hidden") setTurn((now) => now + 1);
    }, HEARD_LINE_MS);
    return () => window.clearInterval(clock);
  }, [moving]);

  const line = lines.length ? lines[turn % lines.length] : null;
  useEffect(() => onLine?.(line), [line, onLine]);
  const before =
    moving && turn > 0 ? lines[(turn - 1) % lines.length] : undefined;
  const side = (said: SaidLine) =>
    (words?.voices ?? 0) < 2 ? "middle" : said.voice % 2 ? "right" : "left";

  return (
    <div
      ref={box}
      className={[styles.heard, className].filter(Boolean).join(" ")}
      data-words={line ? "true" : undefined}
    >
      <p className={styles.step} data-gone={line ? "true" : undefined}>
        {children}
      </p>
      {/* The step is what a screen reader hears; the lines are read in the report. */}
      {before && (
        <p
          key={turn - 1}
          className={styles.line}
          data-side={side(before)}
          data-gone="true"
          aria-hidden="true"
        >
          {before.text}
        </p>
      )}
      {line && (
        <p
          key={turn}
          className={styles.line}
          data-side={side(line)}
          aria-hidden="true"
        >
          {line.text}
        </p>
      )}
    </div>
  );
}
