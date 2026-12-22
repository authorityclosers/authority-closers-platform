"use client";

import {
  ArrowRight,
  AudioLines,
  Check,
  ChevronLeft,
  Quote,
  Target,
  X,
} from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";

import { useIPhoneApp } from "./in-app-client";
import type { GuideStep } from "./guide-registry";
import styles from "./guide.module.css";

export type CoachTarget = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export function GuideOverlay({
  step,
  label,
  index,
  count,
  target,
  onNext,
  onBack,
  onSkip,
  onClose,
}: {
  step: GuideStep;
  label: string;
  index: number;
  count: number;
  target: CoachTarget | null;
  onNext: () => void;
  onBack: () => void;
  onSkip: () => void;
  /** Closes for good; the account menu turns it back on. */
  onClose: () => void;
}) {
  const heading = useId();
  const iPhone = useIPhoneApp();
  const words = (iPhone && step.iPhone) || step;
  const card = useRef<HTMLElement>(null);
  // Where the page keeps a place for it (New analysis, [data-guide-slot];
  // v1.96 device polish): the card sits in the page's own flow, above the
  // upload on a phone and in the right column on a computer, so it never
  // covers the steps or Recent calls. Elsewhere it floats in the corner.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    // The page draws (and drops) its place as it changes, e.g. once a file
    // is chosen: follow it, back to the corner when it goes.
    const find = () =>
      setSlot(document.querySelector<HTMLElement>("[data-guide-slot]"));
    find();
    if (typeof MutationObserver === "undefined") return;
    const watch = new MutationObserver(find);
    watch.observe(document.body, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, []);
  const inline = !!slot?.isConnected;
  const skipRef = useRef(onSkip);
  // Auto-open never moves focus. Explicit dismissal releases focus only when
  // the removed card owns it, without disturbing someone using the page.
  const leave = useCallback((action: () => void) => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && card.current?.contains(focused))
      focused.blur();
    action();
  }, []);
  useEffect(() => {
    skipRef.current = onSkip;
  }, [onSkip]);
  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => {
      // Let an existing modal or popup own its Escape key first.
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector("dialog[open], [role='menu']")
      )
        return;
      leave(() => skipRef.current());
    };
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [leave]);
  const Icon =
    step.visual === "evidence"
      ? Quote
      : step.visual === "practice"
        ? Target
        : AudioLines;
  const above = target && target.top > window.innerHeight / 2;
  // A touch screen is tapped, never clicked (phone personas ph2-30, 1 Nov 2026).
  const touch =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;
  // The card never covers what it points at (orchestrator, 31 Oct 2026): when
  // the target sits over the card's column, the card's top stays below it
  // (guide.module.css --guide-clear caps its height; Close, Skip and Next stay
  // pinned while the words scroll).
  // The page keeps room for the card at the bottom too, as for the corner
  // cards (--sx-guide-h; shell/lightbox-shell.module.css), so what lies
  // under it scrolls clear while the tour is open (the test robot, 1 Nov
  // 2026: Share with your admins was out of reach at 360 px).
  useEffect(() => {
    const node = card.current;
    const root = document.documentElement;
    if (!node || above || inline || typeof ResizeObserver === "undefined") {
      root.style.removeProperty("--sx-guide-h");
      return;
    }
    // On a phone a notice never grows the page (notice-center.tsx floatsFree):
    // the room is for the card at its own place, not as it rises over a notice.
    const publish = () => {
      const top =
        window.innerWidth < 900
          ? node.offsetTop
          : node.getBoundingClientRect().top;
      root.style.setProperty(
        "--sx-guide-h",
        `${Math.ceil(window.innerHeight - top)}px`,
      );
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(node);
    window.addEventListener("resize", publish);
    // It glides when the corner cards fold; measure again once it lands.
    node.addEventListener("transitionend", publish);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", publish);
      node.removeEventListener("transitionend", publish);
      root.style.removeProperty("--sx-guide-h");
    };
  }, [above, inline]);
  useLayoutEffect(() => {
    const node = card.current;
    if (!node || inline) return;
    const box = node.getBoundingClientRect();
    const under =
      target &&
      !above &&
      target.left < box.right &&
      box.left < target.left + target.width &&
      target.top < box.bottom;
    if (under)
      node.style.setProperty(
        "--guide-clear",
        `${Math.ceil(target.top + target.height)}px`,
      );
    else node.style.removeProperty("--guide-clear");
  }, [target, above, inline]);
  return createPortal(
    <>
      {target ? (
        <div
          className={styles.coach}
          aria-hidden="true"
          data-guide-coach
          // One button, not a part of the page: the frame takes its shape.
          data-button={target.height <= 80 ? "" : undefined}
          style={{
            left: target.left,
            top: target.top,
            width: target.width,
            height: target.height,
          }}
        >
          <span>{touch ? "Tap here" : "Click here"}</span>
        </div>
      ) : null}
      <aside
        ref={card}
        tabIndex={-1}
        className={styles.card}
        data-guide-card
        data-waiting={step.waitForPage || undefined}
        data-position={above ? "top" : "bottom"}
        data-inline={inline ? "" : undefined}
        aria-labelledby={heading}
      >
        <header className={styles.header}>
          <span>
            {label} · {index + 1} / {count}
          </span>
          <button
            data-sx-feature="shell_guide_overlay_close_guide"
            type="button"
            onClick={() => leave(onClose)}
            aria-label="Close guide"
            title="Close guide. Turn it back on from the account menu."
          >
            <X size={16} />
          </button>
        </header>
        <div
          key={step.id}
          className={styles.content}
          data-guide-step={step.id}
          aria-live="polite"
        >
          <div className={styles.visual} aria-hidden="true">
            <span className={styles.icon}>
              <Icon size={30} strokeWidth={1.6} />
            </span>
            <div className={styles.wave}>
              {[18, 32, 23, 42, 28, 36, 16].map((height, i) => (
                <i key={i} style={{ height, "--bar": i } as CSSProperties} />
              ))}
            </div>
            <span className={styles.visualNote}>
              {step.visual === "welcome"
                ? "One conversation. One next step."
                : step.visual === "listen"
                  ? "Listen with context"
                  : step.visual === "evidence"
                    ? "Keep the source in view"
                    : "Put one insight into practice"}
            </span>
          </div>
          <h2 id={heading}>{words.title}</h2>
          <p>{words.body}</p>
          {!target && step.href ? (
            <Link
              data-sx-feature="shell_guide_overlay_link_open"
              className={styles.link}
              href={step.href}
            >
              {step.actionLabel}
              <ArrowRight size={15} aria-hidden="true" />
            </Link>
          ) : null}
          {step.waitForPage ? (
            <p className={styles.waiting}>
              Continue with the page. The guide follows along.
            </p>
          ) : null}
        </div>
        <footer className={styles.footer}>
          <button
            data-sx-feature="shell_guide_overlay_skip_guide"
            type="button"
            className={styles.skip}
            onClick={() => leave(onSkip)}
          >
            Skip guide
          </button>
          <div>
            {index > 0 ? (
              <button
                data-sx-feature="shell_guide_overlay_previous_guide_step"
                type="button"
                className={styles.back}
                aria-label="Previous guide step"
                onClick={() => {
                  card.current?.focus({ preventScroll: true });
                  onBack();
                }}
              >
                <ChevronLeft size={17} />
              </button>
            ) : null}
            {/* Also on a step that follows the page: the rest of the guide can
                be read before a real call is added (phone personas ph1-51,
                1 Nov 2026: steps 4 to 6 were out of reach). */}
            <button
              data-sx-feature="shell_guide_overlay_next"
              type="button"
              className={styles.next}
              onClick={() => {
                if (index === count - 1) leave(onNext);
                else {
                  card.current?.focus({ preventScroll: true });
                  onNext();
                }
              }}
            >
              {index === count - 1 ? "Finish" : "Next"}
              {index === count - 1 ? (
                <Check size={16} />
              ) : (
                <ArrowRight size={16} />
              )}
            </button>
          </div>
        </footer>
      </aside>
    </>,
    inline && slot ? slot : document.body,
  );
}
