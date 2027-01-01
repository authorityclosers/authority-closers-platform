/**
 * How far a line of text is longer than its room, for the text that slides to
 * its end and back (report-library/call-parts.tsx, SlideText).
 *
 * One watch for every line on the page (24 Dec 2026): each line measured
 * itself while its page was being put in, and wrote its answer before the next
 * one measured, so opening a lead or Home on a small phone laid the page out
 * again and again inside the tap. A new line is told its size by the browser
 * after the page is laid out and before it is drawn; all are read, then all
 * are written.
 */
let watch: ResizeObserver | null = null;
const lines = new Map<Element, HTMLElement>();

function measure(entries: readonly ResizeObserverEntry[]) {
  const answers = entries.flatMap(({ target }) => {
    const text = lines.get(target);
    return text
      ? [
          {
            box: target as HTMLElement,
            // No room of its own (inline, or not shown): it cuts nothing off.
            over: target.clientWidth
              ? Math.ceil(text.scrollWidth - target.clientWidth)
              : 0,
          },
        ]
      : [];
  });
  for (const { box, over } of answers)
    if (over > 2) {
      box.dataset.sliding = "";
      box.style.setProperty("--slide-by", `${-over - 4}px`);
      box.style.setProperty(
        "--slide-time",
        `${Math.min(9, 3 + over / 18).toFixed(1)}s`,
      );
    } else delete box.dataset.sliding;
}

/** Marks `box` as sliding whenever `text` in it is longer than its room. */
export function watchSlide(box: HTMLElement, text: HTMLElement): () => void {
  if (typeof ResizeObserver === "undefined") return () => undefined;
  const mine = (watch ??= new ResizeObserver(measure));
  lines.set(box, text);
  mine.observe(box);
  return () => {
    mine.unobserve(box);
    lines.delete(box);
    if (lines.size) return;
    mine.disconnect();
    watch = null;
  };
}
