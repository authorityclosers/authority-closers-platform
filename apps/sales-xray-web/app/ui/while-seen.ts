/**
 * Work that repeats only while the page is seen. A phone in a pocket keeps a
 * WebView's timers going: a beat that finds the page hidden does nothing, and
 * one missed beat is made up for when the page is seen again.
 */
export function everyWhileSeen(run: () => void, ms: number): () => void {
  let missed = false;
  const hidden = () => document.visibilityState === "hidden";
  const beat = () => {
    missed = hidden();
    if (!missed) run();
  };
  const seen = () => {
    if (missed && !hidden()) beat();
  };
  const timer = setInterval(beat, ms);
  document.addEventListener("visibilitychange", seen);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", seen);
  };
}
