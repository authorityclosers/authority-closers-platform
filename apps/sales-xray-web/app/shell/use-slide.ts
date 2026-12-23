import { useLayoutEffect, type RefObject } from "react";

function mark(box: HTMLElement, wide: number) {
  // A sliding box pads its left by the fade's sliver, and clientWidth counts
  // that as room: a name a few pixels too long would then lose its mark on the
  // next measure and stand there cut.
  const pad = parseFloat(getComputedStyle(box).paddingLeft) || 0;
  const over = Math.ceil(wide - (box.clientWidth - pad));
  if (over <= 2) {
    delete box.dataset.sliding;
    return;
  }
  box.dataset.sliding = "";
  box.style.setProperty("--slide-by", `${-over - 4}px`);
  box.style.setProperty(
    "--slide-time",
    `${Math.min(18, 6 + over / 9).toFixed(1)}s`,
  );
}

const scrollWidthOf = (words: HTMLElement) => words.scrollWidth;

/**
 * A name on one line that is longer than its room: marks its box
 * (data-sliding) with how far its words go (--slide-by) and how long a round
 * takes (--slide-time). The box's own styles slide the words to their end and
 * back; one that fits stays still.
 */
export function useSlide(
  room: RefObject<HTMLElement | null>,
  words: RefObject<HTMLElement | null>,
  /** The words themselves: measured again when they change. */
  said: string,
  /** How wide the words are, where they stand on more than one line. A
   *  function that never changes. */
  widthOf: (words: HTMLElement) => number = scrollWidthOf,
) {
  useLayoutEffect(() => {
    const box = room.current;
    const text = words.current;
    if (!box || !text || typeof ResizeObserver === "undefined") return;
    const measure = () => mark(box, widthOf(text));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [room, words, said, widthOf]);
}
