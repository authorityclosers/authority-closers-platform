"use client";

/**
 * "What do you sell?" on an owner's or admin's Home, for a company that has not said it
 * or stopped half way. One strip over Founders Brain's, which stands whether
 * this one is answered or not (owner, 25 Dec 2026).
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
import { SellPicture, SetupStep } from "./setup-step";
import { TeachAi, useKeptTeach } from "./teach-ai";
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

/** "Later" of an admin: only the owner's is kept by the server, so theirs is
 *  this device's own, a week long. */
const LATER_KEY = "sx:what-you-sell:later";
const WEEK = 7 * 24 * 60 * 60 * 1000;
function waits(who: string): boolean {
  try {
    const kept = JSON.parse(window.localStorage.getItem(LATER_KEY) ?? "null");
    return kept?.who === who && Date.now() < Number(kept.until);
  } catch {
    return false;
  }
}
function wait(who: string) {
  try {
    window.localStorage.setItem(
      LATER_KEY,
      JSON.stringify({ who, until: Date.now() + WEEK }),
    );
  } catch {
    // Not kept: it asks again next time.
  }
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
  one,
  children,
}: {
  who: string;
  sender: Sender | undefined;
  drawn: boolean;
  one: boolean;
  children: ReactNode;
}) {
  const kept = useKept();
  const first = kept?.who === who ? kept.ask : null;
  /** The question; null: nothing to ask; undefined: not known yet. */
  const [asked, setAsked] = useState<string | null | undefined>(undefined);
  /** The server has nothing to ask here: the AI's own strip may. */
  const [clear, setClear] = useState(false);
  const late = useRef(false);
  useEffect(() => {
    late.current = drawn && first === null;
  }, [drawn, first]);
  useEffect(() => {
    const controller = new AbortController();
    readCard(controller.signal)
      .then((card) => {
        if (controller.signal.aborted) return;
        const ask = card.show && card.ask && !waits(who) ? card.ask : null;
        keep(ask ? { who, ask } : null);
        if (!late.current) setAsked(ask);
        if (!ask) setClear(true);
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
    wait(who);
    void cardLater(sender).catch(() => undefined);
  }

  const ask = asked === undefined ? first : asked;
  if (!ask)
    return (
      <TeachAi who={who} drawn={drawn} reads={clear} one={one}>
        {children}
      </TeachAi>
    );
  if (one)
    return (
      <SetupStep
        sign={<SellPicture />}
        title={ask}
        go="Tell us"
        href={SELL_PATH}
        feature="home_what_you_sell"
        later={later}
      />
    );
  const card = (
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
  // Founders Brain has its place under it, whether this is answered or not.
  return (
    <>
      {card}
      {children}
    </>
  );
}

/** The owner's question, or what else stands in its place. */
export function WhatYouSell({
  drawn,
  one = false,
  children = null,
}: {
  /** Home's own content is on screen. */
  drawn: boolean;
  /** One thing at a time on Home's plate: what stands under it waits. */
  one?: boolean;
  children?: ReactNode;
}) {
  const context = useWorkspaceAccess()?.context;
  const who = brainWho(context);
  const started = useStarted();
  if (!started) return one ? null : <NotStarted />;
  return who && !looksLikeApp(window.navigator.userAgent, window) ? (
    <ForOwner
      key={who}
      who={who}
      sender={context ?? undefined}
      drawn={drawn}
      one={one}
    >
      {children}
    </ForOwner>
  ) : (
    children
  );
}

/** Its place in Home's outline, before the page knows who is looking. */
export function WhatYouSellOutline({ children }: { children: ReactNode }) {
  const kept = useKept();
  const teach = useKeptTeach();
  if (!useStarted()) return <NotStarted />;
  return (
    <>
      {kept || teach ? <Room /> : null}
      {children}
    </>
  );
}
