"use client";

/**
 * Under the total of so many pieces: what to pay now and later, the smallest
 * order, the last order day, the delivery day. Only what the company set; for a
 * product without any of it nothing is there. Another price than the list's is
 * not to be had here. `children` stand under it: the place for "ask for another
 * price".
 */

import type { ReactNode } from "react";

import { useIPhoneApp } from "../../in-app-client";
import { rupees } from "../money/money-words";
import { dayIn, dayOn, payFirst, useOfferCopy } from "./offer-words";
import styles from "./offering.module.css";
import type { Product } from "./products-client";

export function Sum({
  product,
  pieces,
  total,
  languages = true,
  children,
}: {
  product: Product;
  pieces: number;
  total: number | null;
  languages?: boolean;
  children?: ReactNode;
}) {
  const { copy, tongue } = useOfferCopy();
  // The iPhone app says nothing of paying.
  const iPhone = useIPhoneApp();
  const first =
    total === null || iPhone ? null : payFirst(total, product.first);
  const few = Boolean(product.least && pieces < product.least);
  const closed = Boolean(product.last_order && dayOn() > product.last_order);
  const facts = [
    product.least
      ? {
          key: "least",
          said: copy.least(product.least.toLocaleString("en-IN")),
          wrong: few,
        }
      : null,
    product.last_order
      ? {
          key: "last",
          said: (closed ? copy.closed : copy.orderBy)(
            dayIn(product.last_order, tongue),
          ),
          wrong: closed,
        }
      : null,
    product.delivery
      ? {
          key: "delivery",
          said: copy.delivered(dayIn(product.delivery, tongue)),
          wrong: false,
        }
      : null,
    languages && product.languages?.length
      ? { key: "languages", said: product.languages.join(", "), wrong: false }
      : null,
  ].filter((one) => one !== null);
  if (first === null && !facts.length && !children) return null;
  return (
    <div className={styles.sum}>
      {first !== null && total !== null && !few ? (
        <dl aria-live="polite">
          <div>
            <dt>{copy.now}</dt>
            <dd>{rupees(first)}</dd>
          </div>
          <div>
            <dt>{copy.later}</dt>
            <dd>{rupees(total - first)}</dd>
          </div>
        </dl>
      ) : null}
      {facts.length ? (
        <p>
          {facts.map((one) => (
            <span key={one.key} data-wrong={one.wrong || undefined}>
              {one.said}
            </span>
          ))}
        </p>
      ) : null}
      {children}
    </div>
  );
}
