"use client";

/**
 * What every practice screen stands in, as the company set-up does: one thing
 * to look at on top, one thing to do under it, Back at the left. On a computer
 * they stand side by side.
 */
import { AlertCircle, ChevronLeft, ChevronRight } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { oneGreen } from "../../ui/one/one";
import flow from "../../welcome/company/company-flow.module.css";
import { PracticeError } from "./client";
import styles from "./practice.module.css";
import { Ring, type Piece } from "./ring";

const EMPTY: readonly Piece[] = ["clear", "clear", "clear", "clear", "clear"];

export function Stage({
  screen,
  title,
  lead,
  object,
  tight = false,
  onBack,
  side,
  problem,
  children,
}: {
  /** A new one comes in and takes the focus. */
  screen: string;
  title: ReactNode;
  /** One short line under the title. */
  lead?: ReactNode;
  object: ReactNode;
  /** The words need the room: the object is small. */
  tight?: boolean;
  onBack: () => void;
  side?: { word: string; feature: string; onTap: () => void } | null;
  problem?: string | null;
  children?: ReactNode;
}) {
  const page = useRef<HTMLElement>(null);
  const titleId = useId();
  useEffect(() => {
    page.current
      ?.querySelector<HTMLElement>("h1")
      ?.focus({ preventScroll: true });
    page.current?.parentElement?.scrollTo?.(0, 0);
  }, [screen]);
  return (
    <main
      ref={page}
      {...oneGreen(`${flow.page} ${styles.page}`)}
      data-tight={tight || undefined}
      data-practice={screen.split(":")[0]}
      aria-labelledby={titleId}
    >
      <div className={`${flow.table} ${styles.table}`}>
        <span className={flow.haze} aria-hidden="true" />
        <div className={flow.bar}>
          <button
            data-sx-feature="practice_back"
            type="button"
            className={flow.back}
            aria-label="Back"
            onClick={onBack}
          >
            <ChevronLeft size={26} aria-hidden="true" />
          </button>
          {side ? (
            <button
              data-sx-feature={side.feature}
              type="button"
              className={flow.later}
              onClick={side.onTap}
            >
              {side.word}
            </button>
          ) : null}
        </div>
        <div className={styles.object}>{object}</div>
      </div>
      <div className={`${flow.words} ${styles.words}`} key={screen}>
        <div className={flow.refusal} role="alert">
          {problem ? (
            <p>
              <AlertCircle size={18} strokeWidth={2.4} aria-hidden="true" />
              <span>{problem}</span>
            </p>
          ) : null}
        </div>
        <h1
          id={titleId}
          tabIndex={-1}
          className={`${flow.title} ${styles.title}`}
        >
          {title}
        </h1>
        {lead ? <p className={styles.lead}>{lead}</p> : null}
        {children}
      </div>
    </main>
  );
}

/** The screen's own shape while it is read. */
export function Waiting({ onBack }: { onBack: () => void }) {
  return (
    <main
      {...oneGreen(`${flow.page} ${styles.page}`)}
      aria-busy="true"
      data-practice="waiting"
    >
      <div className={`${flow.table} ${styles.table}`}>
        <div className={flow.bar}>
          <button
            data-sx-feature="practice_back"
            type="button"
            className={flow.back}
            aria-label="Back"
            onClick={onBack}
          >
            <ChevronLeft size={26} aria-hidden="true" />
          </button>
        </div>
        <div className={styles.object}>
          <Ring pieces={EMPTY} />
        </div>
      </div>
      <div className={`${flow.words} ${styles.words}`}>
        <span className={styles.heard} role="status">
          Opening
        </span>
        <span className={flow.ghostTitle} aria-hidden="true" />
        <span className={flow.ghostWide} aria-hidden="true" />
        <span className={flow.ghostWide} aria-hidden="true" />
      </div>
    </main>
  );
}

export function Failed({
  onBack,
  onRetry,
  words,
}: {
  onBack: () => void;
  /** Null where trying again changes nothing. */
  onRetry: (() => void) | null;
  words: string;
}) {
  return (
    <Stage
      screen="failed"
      title={words}
      object={<Ring pieces={EMPTY} />}
      onBack={onBack}
    >
      <Main feature="practice_failed_way_on" onClick={onRetry ?? onBack}>
        {onRetry ? "Try again" : "Go back"}
      </Main>
    </Stage>
  );
}

/** The one green button of a screen. */
export function Main({
  feature,
  onClick,
  disabled,
  children,
}: {
  feature: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      data-sx-feature={feature}
      type="button"
      className={flow.primary}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function Row({
  feature,
  icon,
  name,
  note,
  tone,
  value,
  onClick,
  href,
}: {
  feature: string;
  icon?: ReactNode;
  name: ReactNode;
  note?: ReactNode;
  tone?: "action";
  value?: ReactNode;
  onClick?: () => void;
  href?: string;
}) {
  const inside = (
    <>
      {icon ? (
        <span className={styles.icon} aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className={styles.rowWords}>
        <strong>{name}</strong>
        {note ? <span data-tone={tone}>{note}</span> : null}
      </span>
      {value ? <span className={styles.value}>{value}</span> : null}
      <ChevronRight size={18} aria-hidden="true" />
    </>
  );
  return (
    <li>
      {href ? (
        <a data-sx-feature={feature} className={styles.row} href={href}>
          {inside}
        </a>
      ) : (
        <button
          data-sx-feature={feature}
          type="button"
          className={styles.row}
          onClick={onClick}
        >
          {inside}
        </button>
      )}
    </li>
  );
}

const kept = new Map<string, unknown>();
/** For the tests: nothing was read yet. */
export const forgetPractice = () => kept.clear();

/**
 * One read, shown at once from what this visit read last. A weak connection
 * leaves on the screen what stands there.
 */
export function useRead<T>(
  key: string,
  read: () => Promise<T>,
  /** False for what may have changed since: it is never shown from before. */
  keep = true,
) {
  const [state, setState] = useState<{
    key: string;
    data: T | null;
    problem: PracticeError | null;
  }>({ key: "", data: null, problem: null });
  const [round, setRound] = useState(0);
  const reader = useRef(read);
  /** Counts what was set here: an older read must not undo a newer answer. */
  const written = useRef(0);
  useEffect(() => {
    reader.current = read;
  });
  useEffect(() => {
    let live = true;
    const begun = written.current;
    reader.current().then(
      (data) => {
        if (begun !== written.current) return;
        if (keep) kept.set(key, data);
        if (live) setState({ key, data, problem: null });
      },
      (error: unknown) => {
        if (!live) return;
        setState((now) => ({
          key,
          data: now.key === key ? now.data : null,
          problem:
            error instanceof PracticeError
              ? error
              : new PracticeError(0, "That didn’t work. Try again."),
        }));
      },
    );
    return () => {
      live = false;
    };
  }, [key, round, keep]);
  const own = state.key === key;
  return {
    data: (own ? state.data : null) ?? (kept.get(key) as T | undefined) ?? null,
    problem: own ? state.problem : null,
    /** Reads again; `fresh` takes what stands there away first. */
    again: useCallback(
      (fresh = false) => {
        if (fresh) kept.delete(key);
        setState((now) => ({
          ...now,
          data: fresh ? null : now.data,
          problem: null,
        }));
        setRound((value) => value + 1);
      },
      [key],
    ),
    set: useCallback(
      (data: T) => {
        written.current += 1;
        kept.set(key, data);
        setState({ key, data, problem: null });
      },
      [key],
    ),
  };
}

export const wordsOf = (error: unknown) =>
  error instanceof Error && error.message
    ? error.message
    : "That didn’t work. Try again.";
