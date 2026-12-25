"use client";

/**
 * "What do you sell?" on the owner's Home, for a company that has not said it
 * or stopped half way. One strip in the place Founders Brain's question has:
 * Home asks one question at a time, so that one waits behind this.
 *
 * On the website only, for now: the phone apps keep their own setup. As with
 * Founders Brain its place never moves what is under it: what this device last
 * read draws it from the first frame, and a first answer that comes after Home
 * has drawn waits for the next opening.
 */
import { ChevronRight, X } from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { brainWho } from "../ask-dipak/brain-kept";
import { looksLikeApp } from "../in-app";
import {
  cardLater,
  readCard,
  type Sender,
} from "../welcome/company/company-client";
import { SELL_PATH } from "../welcome/setup-state";
import { useWorkspaceAccess } from "../workspace-access";
import strip from "./founders-brain-link.module.css";
import { useStarted } from "./home-first";
import { ASKS_KEY as KEY } from "./home-shape";
import glass from "./needs-now.module.css";
import styles from "./what-you-sell.module.css";

type Kept = Readonly<{ who: string; ask: string }>;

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
    const value = JSON.parse(raw ?? "null") as Partial<Kept> | null;
    return typeof value?.who === "string" && typeof value.ask === "string"
      ? { who: value.who, ask: value.ask }
      : null;
  } catch {
    return null;
  }
}

const nothing = () => () => {};
/** What was kept as this first drew: a later write never adds or takes it. */
function useKept(): Kept | null {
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

/** The card's place, empty. */
const Room = () => (
  <div className={strip.frame}>
    <div className={`${strip.strip} ${strip.room} ${styles.low}`} />
  </div>
);

/** Its place until the app has started. What the server drew can't know: the
 *  page's first script does, and shows it before anything paints
 *  (home-shape.ts). What else stands here is not drawn by the server either. */
const NotStarted = () => (
  <div className={styles.asks}>
    <Room />
  </div>
);

function ForOwner({
  who,
  sender,
  drawn,
  children,
}: {
  who: string;
  sender: Sender | undefined;
  drawn: boolean;
  children: ReactNode;
}) {
  const kept = useKept();
  const first = kept?.who === who ? kept.ask : null;
  /** The question; null: nothing to ask; undefined: not known yet. */
  const [asked, setAsked] = useState<string | null | undefined>(undefined);
  const late = useRef(false);
  useEffect(() => {
    late.current = drawn && first === null;
  }, [drawn, first]);
  useEffect(() => {
    const controller = new AbortController();
    readCard(controller.signal)
      .then((card) => {
        if (controller.signal.aborted) return;
        const ask = card.show && card.ask ? card.ask : null;
        keep(ask ? { who, ask } : null);
        if (!late.current) setAsked(ask);
      })
      .catch(() => {
        // What was kept stays; Home is never held up by it.
      });
    return () => controller.abort();
  }, [who]);

  function later() {
    // Away at once: nobody waits for a "not now".
    keep(null);
    setAsked(null);
    void cardLater(sender).catch(() => undefined);
  }

  const ask = asked === undefined ? first : asked;
  if (!ask) return children;
  return (
    <div className={`${strip.frame} ${styles.frame}`}>
      <Link
        data-sx-feature="home_what_you_sell_open"
        className={`${strip.strip} ${glass.glass} ${styles.strip} ${styles.low}`}
        href={SELL_PATH}
        prefetch={false}
      >
        <span className={styles.picture} aria-hidden="true" />
        <strong className={styles.ask}>{ask}</strong>
        <span className={styles.go} aria-hidden="true">
          <ChevronRight size={22} strokeWidth={2.6} />
        </span>
      </Link>
      <button
        data-sx-feature="home_what_you_sell_later"
        type="button"
        className={styles.later}
        aria-label="Later"
        onClick={later}
      >
        <X size={16} strokeWidth={2.6} aria-hidden="true" />
      </button>
    </div>
  );
}

/** The owner's question, or what else stands in its place. */
export function WhatYouSell({
  drawn,
  children = null,
}: {
  /** Home's own content is on screen. */
  drawn: boolean;
  children?: ReactNode;
}) {
  const context = useWorkspaceAccess()?.context;
  const who = brainWho(context);
  const started = useStarted();
  if (!started) return <NotStarted />;
  return who && !looksLikeApp(window.navigator.userAgent, window) ? (
    <ForOwner key={who} who={who} sender={context ?? undefined} drawn={drawn}>
      {children}
    </ForOwner>
  ) : (
    children
  );
}

/** Its place in Home's outline, before the page knows who is looking. */
export function WhatYouSellOutline({ children }: { children: ReactNode }) {
  const kept = useKept();
  if (!useStarted()) return <NotStarted />;
  return kept ? <Room /> : children;
}
