"use client";

/**
 * The left side of the top bar. A tab shows the workspace on a phone, as the
 * shell draws it (`children`). Every other page shows Back and its own name
 * there, one size and one place for all of them, so where you are and how
 * you leave never move from page to page. On a computer the bar names the
 * page too, with the same Back before it on a page one step down.
 */
import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";

import { tick } from "../ui/haptics";
import { useAppRouter } from "./app-router";
import { pagePlaceOf } from "./page-place";
import { useSaidHead, type PhoneHead } from "./phone-head";
import { markStep, plainTap, stepBack } from "./step-back";
import styles from "./phone-lead.module.css";

/** What a screen reader hears for the arrow: where it leads. */
function backWords(from: string | undefined): string {
  if (!from) return "Back";
  return /^back\b/i.test(from) ? from : `Back to ${from}`;
}

/** Back, on both: a plain link, not ScreenLink, which moves the screen on the
 *  finger's way down, before Back knows where it goes. */
function BackLink({
  up,
  words,
  className,
  size,
  feature,
}: {
  up: string;
  words: PhoneHead | null;
  className: string;
  size: number;
  feature: string;
}) {
  const router = useAppRouter();
  return (
    <Link
      data-sx-feature={words?.feature ?? feature}
      data-phone-back=""
      className={className}
      href={up}
      onClick={(event) => {
        if (!plainTap(event)) return;
        event.preventDefault();
        tick();
        if (words?.onBack) words.onBack();
        else stepBack(up, router);
      }}
    >
      <ChevronLeft size={size} strokeWidth={2.25} aria-hidden="true" />
      <span className={styles.hear}>{backWords(words?.from)}</span>
    </Link>
  );
}

/** A computer's words: a view inside a tab keeps its own head there. */
function useDeskHead(path: string | null, settled: boolean) {
  const said = useSaidHead();
  const words = settled && !said?.onBack ? said : null;
  const place = pagePlaceOf(path);
  return {
    words,
    name: words?.title ?? place?.title,
    up: words?.up ?? (place?.back ? place.up : undefined),
  };
}

type At = {
  /** The page on screen, or the tapped one while its outline stands in. */
  path: string | null;
  /** False while a tapped place's outline stands in for its page. */
  settled: boolean;
};

/** Back in a computer's top bar, on a page one step down. */
export function DeskBack({ path, settled }: At) {
  const { up, words } = useDeskHead(path, settled);
  return up ? (
    <BackLink
      up={up}
      words={words}
      className={styles.deskBack}
      size={24}
      feature="page_header_back"
    />
  ) : null;
}

/** The page's name in a computer's top bar. */
export function DeskName({ path, settled, title }: At & { title: string }) {
  return useDeskHead(path, settled).name ?? title;
}

/**
 * The name in the phone's bar. One that is longer than its room even at its
 * smallest slides to its end and back, as long names do in the lists. (Their
 * SlideText brings the Calls page's styles along; the bar is on every page.)
 */
function BarName({ name }: { name: string }) {
  const bar = useRef<HTMLParagraphElement>(null);
  const words = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const box = bar.current;
    const text = words.current;
    if (!box || !text || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const over = Math.ceil(text.scrollWidth - box.clientWidth);
      if (over > 2) {
        box.dataset.sliding = "";
        box.style.setProperty("--slide-by", `${-over - 4}px`);
        box.style.setProperty(
          "--slide-time",
          `${Math.min(18, 6 + over / 9).toFixed(1)}s`,
        );
      } else delete box.dataset.sliding;
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [name]);
  return (
    <p
      ref={bar}
      className={styles.name}
      data-phone-title=""
      title={name}
      style={{ "--sx-bar-chars": Math.max(1, name.length) } as CSSProperties}
    >
      <span ref={words}>{name}</span>
    </p>
  );
}

export function PhoneLead({
  path,
  settled,
  title,
  children,
}: At & {
  /** The page's name as the shell knows it. */
  title: string | null;
  children: ReactNode;
}) {
  const said = useSaidHead();
  const words = settled ? said : null;
  const place = pagePlaceOf(path);
  useEffect(() => {
    if (settled) markStep();
  }, [path, settled]);
  // Inside a tab only a view with its own Back takes the bar.
  if (!place && !words?.onBack) return children;
  const name = words?.title ?? place?.title ?? title ?? "";
  const up = words?.up ?? place?.up ?? "/dashboard";
  return (
    <div className={styles.lead} data-phone-head="">
      <BackLink
        up={up}
        words={words}
        className={styles.back}
        size={26}
        feature="shell_phone_back"
      />
      <BarName key={name} name={name} />
      {words?.tools ? (
        <span className={styles.tools}>{words.tools}</span>
      ) : null}
    </div>
  );
}
