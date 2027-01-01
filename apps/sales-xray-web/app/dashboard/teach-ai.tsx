"use client";

/**
 * "Teach your AI to answer" on an owner's or admin's Home, or the newest
 * question it could not answer. It has the place of "What do you sell?"
 * (what-you-sell.tsx) once that is answered, and the same rule: it moves
 * nothing. What this device last read draws it from the first frame; a first
 * answer that comes after Home has drawn waits for the next opening.
 */
import { ChevronRight, MessageCircleQuestion, X } from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import {
  readTeachCard,
  teachLater,
  type TeachCard,
} from "../ai-training/client";
import strip from "./founders-brain-link.module.css";
import { TEACH_KEY as KEY } from "./home-shape";
import glass from "./needs-now.module.css";
import { SetupStep } from "./setup-step";
import styles from "./teach-ai.module.css";
import sells from "./what-you-sell.module.css";

type Kept = Readonly<{
  who: string;
  kind: "teach" | "asked";
  ask: string | null;
  count: number;
  id: string | null;
}>;

function read(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function keep(kept: Kept | null) {
  try {
    if (kept) window.localStorage.setItem(KEY, JSON.stringify(kept));
    else window.localStorage.removeItem(KEY);
  } catch {
    // Not kept: the strip waits for its read next time.
  }
}

function parse(raw: string | null): Kept | null {
  try {
    const value = JSON.parse(raw ?? "null") as Kept | null;
    return typeof value?.who === "string" &&
      (value.kind === "teach" || (value.kind === "asked" && value.ask))
      ? value
      : null;
  } catch {
    return null;
  }
}

const nothing = () => () => {};
/** What was kept as this first drew: a later write never adds or takes it. */
export function useKeptTeach(): Kept | null {
  const first = useRef<string | null | undefined>(undefined);
  return parse(
    useSyncExternalStore(
      nothing,
      () =>
        first.current === undefined ? (first.current = read()) : first.current,
      () => null,
    ),
  );
}

const cardOf = (who: string, card: TeachCard): Kept | null =>
  card.show && (card.kind === "teach" || (card.kind === "asked" && card.ask))
    ? {
        who,
        kind: card.kind,
        ask: card.ask,
        count: card.count ?? 0,
        id: card.id ?? null,
      }
    : null;

export function TeachAi({
  who,
  drawn,
  reads,
  one = false,
  children,
}: {
  who: string;
  /** Home's own content is on screen. */
  drawn: boolean;
  /** "What do you sell?" has nothing to ask: this may. */
  reads: boolean;
  /** One thing at a time on Home's plate: what stands under it waits. */
  one?: boolean;
  children: ReactNode;
}) {
  const kept = useKeptTeach();
  const first = kept?.who === who ? kept : null;
  /** Null: nothing to say; undefined: not known yet. */
  const [card, setCard] = useState<Kept | null | undefined>(undefined);
  const late = useRef(false);
  useEffect(() => {
    late.current = drawn && first === null;
  }, [drawn, first]);
  useEffect(() => {
    if (!reads) return;
    const controller = new AbortController();
    readTeachCard(controller.signal)
      .then((found) => {
        if (controller.signal.aborted) return;
        const next = cardOf(who, found);
        keep(next);
        if (!late.current) setCard(next);
      })
      .catch(() => {
        // What was kept stays; Home is never held up by it.
      });
    return () => controller.abort();
  }, [who, reads]);

  const shown = card === undefined ? first : card;
  if (!shown) return children;
  const asked = shown.kind === "asked";
  const href = asked
    ? `/settings/ai-replies/asked${shown.id ? `?ask=${encodeURIComponent(shown.id)}` : ""}`
    : "/settings/ai-replies/train";
  const later = () => {
    // Away at once: nobody waits for a "not now".
    keep(null);
    setCard(null);
    void teachLater().catch(() => undefined);
  };
  if (one)
    return (
      <SetupStep
        sign={<MessageCircleQuestion strokeWidth={1.9} />}
        title={(asked && shown.ask) || "Teach your AI to answer"}
        note={asked ? `${shown.count} asked` : null}
        go={asked ? "Answer" : "Start"}
        href={href}
        feature="home_teach_ai"
        later={later}
      />
    );
  return (
    <>
      <div className={`${strip.frame} ${sells.frame}`}>
        <Link
          data-sx-feature="home_teach_ai_open"
          className={`${strip.strip} ${glass.glass} ${sells.strip} ${sells.low}`}
          href={href}
          prefetch={false}
        >
          <span
            className={`${sells.picture} ${styles.picture}`}
            aria-hidden="true"
          />
          <span className={styles.words}>
            <strong className={sells.ask}>
              {asked ? shown.ask : "Teach your AI to answer"}
            </strong>
            {asked ? (
              <span className={styles.asked}>{`${shown.count} asked`}</span>
            ) : null}
          </span>
          <span className={sells.go} aria-hidden="true">
            <ChevronRight size={22} strokeWidth={2.6} />
          </span>
        </Link>
        <button
          data-sx-feature="home_teach_ai_later"
          type="button"
          className={sells.later}
          aria-label="Later"
          onClick={later}
        >
          <X size={16} strokeWidth={2.6} aria-hidden="true" />
        </button>
      </div>
      {children}
    </>
  );
}
