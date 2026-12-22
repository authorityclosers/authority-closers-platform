"use client";

/**
 * Money won in Growth (owner meeting, 28 Oct 2026): what Won leads were worth in
 * the period, by Inbound or Cold and by seller (by name, never ranked). Wins with
 * no amount are counted, never guessed. One card like Growth's others: the sum,
 * the same two-sided glass as Inbound and Cold, and each seller with their face.
 */

import { Inbox, Snowflake } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";

import {
  inr,
  readRevenueBreakdown,
  type RevenueBreakdown,
} from "../dashboard/revenue-client";
import { displayName } from "../display-name";
import { PersonAvatar } from "../people/person-avatar";
import { SlideText } from "../report-library/call-parts";
import styles from "./revenue-split.module.css";

const deals = (count: number) => `${count} deal${count === 1 ? "" : "s"}`;

export function RevenueSplit({
  days,
  sellers = [],
}: {
  days: 7 | 30 | 90;
  /** The team as Growth has it, for their photos. */
  sellers?: readonly { person_id: string; photo_url?: string | null }[];
}) {
  const [split, setSplit] = useState<RevenueBreakdown | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const read = await readRevenueBreakdown(days, controller.signal);
        if (!controller.signal.aborted) setSplit(read);
      } catch {
        // Growth stands without it.
      }
    })();
    return () => controller.abort();
  }, [days]);
  if (!split || (split.deals === 0 && split.amount_not_set === 0)) return null;
  // A side that sold nothing has no glass of its own.
  const sides = split.by_side.filter((line) => line.deals > 0);
  const [first, second] = sides;
  // Each side as wide as its share of the money, with room for its words.
  const part =
    first && second
      ? Math.min(0.64, Math.max(0.36, first.won / Math.max(1, split.won)))
      : 1;
  const at = 328 * part;
  const photo = new Map(
    sellers.map((seller) => [seller.person_id, seller.photo_url ?? null]),
  );
  return (
    <section
      className={styles.card}
      aria-labelledby="growth-money"
      data-one={split.by_seller.length > 1 ? undefined : ""}
    >
      <h2 id="growth-money">Money won</h2>
      <div className={styles.sum}>
        <p>
          <strong>{inr(split.won)}</strong>
          <span>
            {deals(split.deals)} in {split.days} days
            {split.amount_not_set
              ? ` · ${split.amount_not_set} more without an amount`
              : ""}
          </span>
        </p>
        {first ? (
          <ul
            className={styles.glass}
            aria-label="By Inbound or Cold"
            style={{ "--part": `${part * 100}%` } as CSSProperties}
          >
            <svg
              viewBox="0 0 328 72"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              {second ? (
                <>
                  <path
                    data-side={first.key}
                    d={`M0 0H${at + 10}C${at + 10} 32 ${at - 16} 40 ${at - 16} 72H0Z`}
                  />
                  <path
                    data-side={second.key}
                    d={`M${at + 16} 0H328V72H${at - 10}C${at - 10} 40 ${at + 16} 32 ${at + 16} 0Z`}
                  />
                </>
              ) : (
                <path data-side={first.key} d="M0 0H328V72H0Z" />
              )}
            </svg>
            {sides.map((line) => {
              const Icon = line.key === "cold" ? Snowflake : Inbox;
              return (
                <li key={line.key} data-side={line.key}>
                  <strong>{inr(line.won)}</strong>
                  <span>
                    <Icon size={14} strokeWidth={2.2} aria-hidden="true" />
                    {line.label}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
      {split.by_seller.length > 1 ? (
        <ul className={styles.sellers} aria-label="By seller">
          {split.by_seller.map((line) => {
            const name = displayName(line.label);
            return (
              <li key={line.key}>
                <PersonAvatar
                  personId={line.key || null}
                  name={name}
                  photoUrl={photo.get(line.key) ?? null}
                  size={40}
                />
                <span className={styles.who}>
                  <SlideText>{name}</SlideText>
                  <small>{deals(line.deals)}</small>
                </span>
                <strong>{inr(line.won)}</strong>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
