"use client";

/** One product out of the company's: its cover, its name, its price. */

import { Search } from "lucide-react";
import { useEffect, useState } from "react";

import { SlideText } from "../../report-library/call-parts";
import { Skeleton } from "../../ui/kit";
import { rupees } from "../money/money-words";
import { Cover } from "./cover";
import styles from "./lead-sale.module.css";
import {
  ProductsError,
  readProducts,
  type Product,
  type ProductsData,
} from "./products-client";
import { each, inOrder, matches } from "./products-words";

/** What the company sells now, read when it is needed. */
export function useProducts(open: boolean) {
  const [page, setPage] = useState<ProductsData | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    readProducts(controller.signal).then(
      (next) => {
        setPage(next);
        setFailed(null);
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setFailed(
            error instanceof ProductsError ? error.message : "It didn’t load.",
          );
      },
    );
    return () => controller.abort();
  }, [open, round]);
  return { page, failed, again: () => setRound((now) => now + 1) };
}

export const onOffer = (page: ProductsData | null) =>
  inOrder((page?.products ?? []).filter((one) => !one.out && !one.resting));

export function ProductPick({
  products,
  failed,
  onAgain,
  onPick,
}: {
  /** Null: still read. */
  products: readonly Product[] | null;
  failed: string | null;
  onAgain: () => void;
  onPick: (product: Product) => void;
}) {
  const [typed, setTyped] = useState("");
  if (!products)
    return failed ? (
      <p className={styles.nothing}>
        {failed}
        <button
          type="button"
          className={styles.quiet}
          data-sx-feature="product_pick_again"
          onClick={onAgain}
        >
          Try again
        </button>
      </p>
    ) : (
      <div className={styles.rows} role="status" aria-label="Loading">
        {[0, 1, 2].map((at) => (
          <span key={at} className={styles.row}>
            <Skeleton width={48} height={60} />
            <Skeleton width="70%" height={18} />
            <Skeleton width={56} height={18} />
          </span>
        ))}
      </div>
    );
  const shown = typed.trim()
    ? products.filter((one) => matches(one, typed))
    : products;
  return (
    <div className={styles.view}>
      {products.length > 7 ? (
        <label className={styles.search}>
          <Search size={18} aria-hidden="true" />
          <input
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            placeholder={`Search ${products.length} products`}
            aria-label="Search products"
            data-sx-feature="product_pick_search"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </label>
      ) : null}
      {shown.length ? (
        <ul className={styles.rows} aria-label="Products">
          {shown.slice(0, 60).map((one) => {
            const price = each(one, 1);
            const least = one.versions
              .map((version) => version.price)
              .filter((value): value is number => value !== null);
            return (
              <li key={one.product_id}>
                <button
                  type="button"
                  className={styles.row}
                  data-sx-feature="product_pick"
                  onClick={() => onPick(one)}
                >
                  <Cover
                    small
                    id={one.product_id}
                    name={one.name}
                    picture={one.picture}
                    quiet={one.left === 0}
                  />
                  <span className={styles.name}>
                    <strong>
                      <SlideText>{one.name}</SlideText>
                    </strong>
                    {one.left === 0 ? <small>None left</small> : null}
                  </span>
                  <b>
                    {price !== null
                      ? rupees(price)
                      : least.length
                        ? rupees(Math.min(...least))
                        : ""}
                  </b>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={styles.nothing}>Nothing is called that.</p>
      )}
    </div>
  );
}
