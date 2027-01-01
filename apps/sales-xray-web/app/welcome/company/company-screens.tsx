"use client";

/** The small screens of company-flow.tsx: one question each, with its taps. */

import {
  ChevronRight,
  FlaskConical,
  LoaderCircle,
  RefreshCw,
  Search,
} from "lucide-react";
import {
  useDeferredValue,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";

import { oneGreen } from "../../ui/one/one";
import { Sheet } from "../../ui/sheet";
import { tilePicture, type Trade } from "../model/trades";
import {
  findTrades,
  fitsWhole,
  type CompanyProfile,
  type TradeOption,
  type Trades,
} from "./company-client";
import type { Naming } from "./company-flow";
import styles from "./company-flow.module.css";
import { TILE_OF } from "./grounds";

export type Head = Readonly<{
  titleId: string;
  heading: RefObject<HTMLHeadingElement | null>;
}>;

export function Heading({
  titleId,
  heading,
  children,
}: Head & { children: ReactNode }) {
  return (
    <h1 id={titleId} ref={heading} tabIndex={-1} className={styles.title}>
      {children}
    </h1>
  );
}

/** Turns while a tap is saved; it comes only when that takes a moment. */
export const Turning = () => (
  <LoaderCircle className={styles.turning} size={20} aria-hidden="true" />
);

/** The second tap of a double tap would answer the next question. */
export const once = (act: () => void) => (event: { detail: number }) => {
  if (event.detail < 2) act();
};

export function NameScreen({ naming, ...head }: Head & { naming: Naming }) {
  const { value, error, wrong, busy, made, solo } = naming;
  return (
    <form className={styles.form} onSubmit={naming.onSubmit} noValidate>
      <Heading {...head}>Business name or website</Heading>
      <input
        data-sx-feature="welcome_setup_flow_your_business_name"
        className={styles.field}
        value={value}
        onChange={(event) => naming.onChange(event.target.value)}
        maxLength={200}
        autoComplete="organization"
        enterKeyHint="next"
        readOnly={made}
        aria-labelledby={head.titleId}
        aria-invalid={wrong || undefined}
        aria-describedby={error ? `${head.titleId}-wrong` : undefined}
      />
      {error ? (
        <p id={`${head.titleId}-wrong`} className={styles.wrong} role="alert">
          {error}
        </p>
      ) : null}
      {naming.test ? (
        <button
          data-sx-feature="welcome_setup_flow_test_company"
          data-sx-kind="change"
          type="button"
          role="switch"
          className={styles.trying}
          aria-checked={naming.test.on}
          disabled={busy || made}
          onClick={() => naming.test?.onChange(!naming.test.on)}
        >
          <FlaskConical size={20} strokeWidth={2.2} aria-hidden="true" />
          <span>Just a test</span>
          <i aria-hidden="true" />
        </button>
      ) : null}
      <button
        data-sx-feature="welcome_setup_flow_create_my_business"
        data-sx-kind="submit"
        type="submit"
        className={styles.primary}
        disabled={busy || solo?.opening}
      >
        {busy ? <Turning /> : null}
        Next
      </button>
      {solo ? (
        <button
          data-sx-feature="welcome_setup_flow_pick"
          data-sx-kind="change"
          type="button"
          className={styles.solo}
          disabled={busy || solo.opening}
          aria-busy={solo.opening || undefined}
          onClick={once(solo.onPick)}
        >
          {solo.opening ? "Opening" : "Just my own calls"}
        </button>
      ) : null}
    </form>
  );
}

/** The first question's shape while the answers so far are read. */
export function Waiting({
  failed,
  onRetry,
  titleId,
  heading,
}: Head & { failed: boolean; onRetry: () => void }) {
  if (failed)
    return (
      <div className={styles.form} role="alert">
        <Heading titleId={titleId} heading={heading}>
          This didn’t load
        </Heading>
        <button
          data-sx-feature="welcome_company_try_again"
          type="button"
          className={styles.primary}
          onClick={onRetry}
        >
          <RefreshCw size={18} aria-hidden="true" />
          Try again
        </button>
      </div>
    );
  return (
    <div role="status">
      <h1 id={titleId} ref={heading} tabIndex={-1} className={styles.heard}>
        Loading
      </h1>
      <span className={styles.ghostTitle} aria-hidden="true" />
      <div className={styles.tiles} aria-hidden="true">
        {Array.from({ length: 9 }, (_, index) => (
          <span key={index} className={styles.ghost}>
            &nbsp;
          </span>
        ))}
      </div>
      <span className={styles.ghostWide} aria-hidden="true" />
    </div>
  );
}

export function SellsScreen({
  trades,
  chosen,
  taken,
  onPick,
  talk,
  ...head
}: Head & {
  trades: Trades;
  chosen: CompanyProfile["answers"]["sells"];
  taken: string | null;
  onPick: (trade: string, words?: string) => void;
  /** Hold and talk, where it may be used. */
  talk: ReactNode;
}) {
  const [finding, setFinding] = useState(false);
  const first = trades.first.flatMap(
    (id) => trades.trades.find((trade) => trade.id === id) ?? [],
  );
  const mark = taken?.startsWith("trade:")
    ? taken.slice("trade:".length)
    : (chosen?.trade ?? null);
  const other =
    mark && !trades.first.includes(mark)
      ? trades.trades.find((trade) => trade.id === mark)
      : undefined;
  const otherName =
    other && (other.id === "other" ? (chosen?.words ?? null) : other.name);
  return (
    <>
      <Heading {...head}>What do you sell?</Heading>
      <ul className={styles.tiles} aria-labelledby={head.titleId}>
        {first.map((trade) => (
          <li key={trade.id}>
            <button
              data-sx-feature="welcome_company_trade_pick"
              data-sx-kind="change"
              type="button"
              className={styles.tile}
              data-trade={trade.id}
              aria-pressed={mark === trade.id}
              aria-busy={taken === `trade:${trade.id}` || undefined}
              disabled={taken !== null}
              onClick={once(() => onPick(trade.id))}
            >
              <TradePicture trade={trade} />
              <span>{trade.tile}</span>
              {taken === `trade:${trade.id}` ? <Turning /> : null}
            </button>
          </li>
        ))}
      </ul>
      <div className={styles.below}>
        <button
          data-sx-feature="welcome_company_trade_more"
          type="button"
          className={styles.quiet}
          data-on={otherName ? "" : undefined}
          disabled={taken !== null}
          onClick={() => setFinding(true)}
        >
          <Search size={20} strokeWidth={2.2} aria-hidden="true" />
          <span>{otherName ?? "Something else"}</span>
        </button>
        {talk}
      </div>
      <Finder
        open={finding}
        trades={trades}
        onClose={() => setFinding(false)}
        onPick={(id, words) => {
          setFinding(false);
          onPick(id, words);
        }}
      />
    </>
  );
}

function TradePicture({ trade }: { trade: TradeOption }) {
  const world: Trade | undefined = TILE_OF[trade.id];
  return world ? (
    // Small, drawn by us, always at this size: nothing to optimise.
    // eslint-disable-next-line @next/next/no-img-element
    <img src={tilePicture(world)} alt="" width={86} height={74} />
  ) : null;
}

/** Every kind of business, found by the words people use for it. */
function Finder({
  open,
  trades,
  onClose,
  onPick,
}: {
  open: boolean;
  trades: Trades;
  onClose: () => void;
  onPick: (trade: string, words?: string) => void;
}) {
  const [typed, setTyped] = useState("");
  const words = typed.trim().replace(/\s+/g, " ").slice(0, 80);
  const match = useDeferredValue(typed);
  // The nine on the screen behind were just passed over: the others come first.
  const found = match.trim()
    ? findTrades(trades.trades, match)
    : findTrades(trades.trades, "").filter(
        (trade) => !trades.first.includes(trade.id),
      );
  return (
    <Sheet
      data-sx-feature="welcome_company_trade_sheet"
      open={open}
      onClose={onClose}
      title="What do you sell?"
      wide="center"
      {...oneGreen(styles.finder)}
    >
      <form
        className={styles.find}
        onSubmit={(event) => {
          event.preventDefault();
          if (!words) return;
          // "Done" on the phone's keyboard. A kind on the list is not
          // "Something else": the only one is taken, of several one is tapped.
          const fits = findTrades(trades.trades, words);
          if (!fits.length) onPick("other", words);
          else if (fits.length === 1 && fitsWhole(fits[0], words))
            onPick(fits[0].id);
          else
            event.currentTarget.parentElement
              ?.querySelector<HTMLButtonElement>("ul button")
              ?.focus();
        }}
      >
        <Search size={20} aria-hidden="true" />
        <input
          data-sx-feature="welcome_company_trade_search"
          type="search"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          placeholder="Type what you sell"
          aria-label="What do you sell?"
          maxLength={80}
          autoComplete="off"
          enterKeyHint="done"
        />
      </form>
      <ul className={styles.found} aria-label="Kinds of business">
        {found.map((trade) => (
          <li key={trade.id}>
            <button
              data-sx-feature="welcome_company_trade_found"
              data-sx-kind="change"
              type="button"
              onClick={once(() => onPick(trade.id))}
            >
              <strong>{trade.name}</strong>
              <ChevronRight size={20} aria-hidden="true" />
            </button>
          </li>
        ))}
        <li>
          <button
            data-sx-feature="welcome_company_trade_own_words"
            data-sx-kind="change"
            type="button"
            data-own=""
            onClick={once(() => onPick("other", words || undefined))}
          >
            <strong>{words ? `Use “${words}”` : "Something else"}</strong>
            <ChevronRight size={20} aria-hidden="true" />
          </button>
        </li>
      </ul>
    </Sheet>
  );
}

export function ClosestScreen({
  branches,
  chosen,
  taken,
  onPick,
  ...head
}: Head & {
  branches: TradeOption["branches"];
  chosen: string | null;
  taken: string | null;
  onPick: (branch: string) => void;
}) {
  const mark = taken?.startsWith("branch:")
    ? taken.slice("branch:".length)
    : chosen;
  return (
    <>
      <Heading {...head}>Which is closest?</Heading>
      <ul
        className={styles.rows}
        style={{ "--of": branches.length } as CSSProperties}
        aria-labelledby={head.titleId}
      >
        {branches.map((branch) => (
          <li key={branch.id}>
            <button
              data-sx-feature="welcome_company_closest_pick"
              data-sx-kind="change"
              type="button"
              className={styles.row}
              aria-pressed={mark === branch.id}
              aria-busy={taken === `branch:${branch.id}` || undefined}
              disabled={taken !== null}
              onClick={once(() => onPick(branch.id))}
            >
              <strong>{branch.label}</strong>
              {taken === `branch:${branch.id}` ? (
                <Turning />
              ) : (
                <ChevronRight size={22} aria-hidden="true" />
              )}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

const WAYS = [
  { key: "lead", label: "Add a lead" },
  { key: "seller", label: "Invite a seller" },
  { key: "call", label: "Try a call" },
] as const;

export function ReadyScreen({
  company,
  onGo,
  ...head
}: Head & {
  company: string;
  onGo: (where: (typeof WAYS)[number]["key"]) => void;
}) {
  return (
    <>
      <Heading {...head}>
        {company ? `${company} is ready` : "You’re ready"}
      </Heading>
      <ul className={styles.ways}>
        {WAYS.map(({ key, label }, index) => (
          <li key={key}>
            <button
              data-sx-feature="welcome_company_start_with"
              data-sx-value={
                key === "lead" ? "lead" : key === "call" ? "call" : "seller"
              }
              type="button"
              className={styles.way}
              data-first={index === 0 ? "" : undefined}
              onClick={once(() => onGo(key))}
            >
              <span data-picture={key} aria-hidden="true" />
              <strong>{label}</strong>
              {index === 0 ? (
                <ChevronRight size={22} strokeWidth={2.4} aria-hidden="true" />
              ) : null}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
