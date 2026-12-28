"use client";

/**
 * Your market on Home: one strip under the owner's own question. First it asks
 * what to look for, once the company set-up is done; after that it stands only
 * while a look he has not opened yet is waiting. It draws from what this device knew
 * as Home opened, so it never pushes what is under it. Off for every company
 * until it is turned on (market/market-on.ts). On Home's plate it is one of the
 * things to set up, after Founders Brain's question (setup-step.tsx).
 */
import { ChevronRight, Store } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";

import { MARKET_HREF, useMarket } from "../market/market-on";
import strip from "./founders-brain-link.module.css";
import styles from "./market-link.module.css";
import glass from "./needs-now.module.css";
import { SetupStep, usePutOffToday } from "./setup-step";

export function MarketLink({
  drawn,
  one = false,
  children = null,
}: {
  drawn: boolean;
  /** One thing at a time on Home's plate; `children` when it asks nothing. */
  one?: boolean;
  children?: ReactNode;
}) {
  const market = useMarket();
  const [off, putOff] = usePutOffToday("market");
  // Known before Home was drawn, or it waits for the next opening.
  const [late, setLate] = useState<boolean | null>(null);
  const stands = Boolean(market?.fresh || market?.ask);
  if (late === null && (stands || drawn)) setLate(!stands);
  if (!stands || late !== false || (one && off)) return children;
  const words = market?.ask
    ? "Who else sells this near you?"
    : "New in your market";
  if (one)
    return (
      <SetupStep
        sign={<Store size={40} strokeWidth={1.8} />}
        title={words}
        note="Your market"
        go={market?.ask ? "Tell us" : "See it"}
        href={MARKET_HREF}
        feature="home_market"
        later={putOff}
      />
    );
  return (
    <div className={strip.frame}>
      <Link
        className={`${strip.strip} ${glass.glass} ${styles.strip}`}
        href={MARKET_HREF}
        prefetch={false}
        data-sx-feature="home_market_open"
      >
        <span className={styles.sign} aria-hidden="true">
          <Store size={24} strokeWidth={2} />
        </span>
        <strong>{words}</strong>
        <ChevronRight size={22} strokeWidth={2.6} aria-hidden="true" />
      </Link>
    </div>
  );
}
