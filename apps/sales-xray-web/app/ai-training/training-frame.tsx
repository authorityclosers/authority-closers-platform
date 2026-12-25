"use client";

/**
 * What every training screen stands in: the desk on top, the question and its
 * taps under it, Back at the left and Later at the right. On a computer the
 * desk is beside the question.
 */
import { AlertCircle, ChevronLeft } from "lucide-react";
import { usePathname } from "next/navigation";
import {
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";

import { oneGreen } from "../ui/one/one";
import { Heading, type Head } from "../welcome/company/company-screens";
import flow from "../welcome/company/company-flow.module.css";
import { worldOf } from "../welcome/company/grounds";
import { PLACES, type PlaceId, type TrainingView } from "./client";
import { Desk, type DeskHandle } from "./desk/desk";
import type { DeskShown } from "./desk/desk-view";
import styles from "./training.module.css";

const never = () => () => {};

/** Over the whole app while its address is open. The app under it takes no
 *  taps and no keys meanwhile. */
export function FullScreen({
  path,
  children,
}: {
  path: string;
  children: ReactNode;
}) {
  const here = usePathname()?.replace(/\/$/, "") === path;
  const inPage = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  useEffect(() => {
    if (!here) return;
    const under = [
      ...document.querySelectorAll<HTMLElement>(
        "[data-shell-content], body aside, body nav",
      ),
    ].filter((part) => !part.closest("[data-ai-training]") && !part.inert);
    under.forEach((part) => (part.inert = true));
    return () => under.forEach((part) => (part.inert = false));
  }, [here]);
  if (!here || !inPage) return null;
  return createPortal(
    <div className={styles.layer} data-ai-training="">
      {children}
    </div>,
    document.body,
  );
}

export const deskOf = (
  view: TrainingView | null,
  more: Partial<DeskShown> & { at?: PlaceId | null } = {},
): DeskShown => {
  const { at = null, ...rest } = more;
  return {
    lit: PLACES.map((place) => view?.places[place] ?? false),
    here: at ? PLACES.indexOf(at) : null,
    lamp: view?.mode === "auto",
    people: 0,
    asks: 0,
    papers: view?.things.filter((thing) => thing.ready).length ?? 0,
    look: "desk",
    ...rest,
  };
};

/** For a sales manager or a seller who has the address. */
export const NotYours = (head: Head) => (
  <Heading {...head}>Only the owner or an admin teaches the AI</Heading>
);

export type Refusal = Readonly<{ message: string; saved?: boolean }>;

export function Frame({
  view,
  desk,
  deskRef,
  onCustomer,
  screen,
  titleId,
  busy = false,
  refusal,
  onBack,
  side,
  onTap,
  room,
  children,
}: {
  view: TrainingView | null;
  desk: DeskShown;
  deskRef?: Ref<DeskHandle>;
  onCustomer?: (x: number | null) => void;
  /** Which question stands here: a new one comes in and takes the focus. */
  screen: string;
  titleId: string;
  busy?: boolean;
  refusal?: Refusal | null;
  onBack?: (() => void) | null;
  /** The word at the right: "Later", "Home". */
  side?: { word: string; onTap: () => void } | null;
  /** A tap anywhere, while an answer flies to its place. */
  onTap?: () => void;
  /** How high the words stay while an answer flies: the desk stands still. */
  room?: number;
  children: ReactNode;
}) {
  const page = useRef<HTMLElement>(null);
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
      data-screen={screen.split(":")[0]}
      aria-labelledby={titleId}
      onClickCapture={onTap}
    >
      <div className={`${flow.table} ${styles.table}`}>
        <span className={flow.haze} aria-hidden="true" />
        <div className={styles.room}>
          <Desk
            ref={deskRef}
            world={view?.trade ? worldOf(view.trade.scene) : null}
            name={view?.company ?? ""}
            shown={desk}
            onCustomer={onCustomer}
          />
        </div>
        <div className={flow.bar}>
          {onBack ? (
            <button
              data-sx-feature="ai_training_back"
              type="button"
              className={flow.back}
              aria-label="Back"
              disabled={busy}
              onClick={onBack}
            >
              <ChevronLeft size={26} aria-hidden="true" />
            </button>
          ) : (
            <span />
          )}
          {side ? (
            <button
              data-sx-feature="ai_training_later"
              type="button"
              className={flow.later}
              disabled={busy}
              onClick={side.onTap}
            >
              {side.word}
            </button>
          ) : null}
        </div>
      </div>
      <div
        data-words=""
        className={`${flow.words} ${styles.words}`}
        style={room ? { minHeight: room } : undefined}
        key={screen}
      >
        <div className={flow.refusal} role="alert">
          {refusal && !busy ? (
            <p>
              <AlertCircle size={18} strokeWidth={2.4} aria-hidden="true" />
              <span>
                {refusal.saved ? null : <strong>Not saved. </strong>}
                {refusal.message}
              </span>
            </p>
          ) : null}
        </div>
        {children}
      </div>
    </main>
  );
}
