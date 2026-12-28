"use client";

/**
 * Nothing on the shelf yet: three covers in the shape of the real ones, each a
 * way in. A company that gave us its price list already finds it on the first.
 */

import { FileSpreadsheet, Globe, PencilLine } from "lucide-react";

import { rupees } from "../money/money-words";
import type { Way } from "./bring-in";
import type { Line } from "./products-client";
import { fromWords } from "./products-words";
import styles from "./products.module.css";

export function FirstDay({
  canChange,
  priceList,
  onWay,
}: {
  canChange: boolean;
  priceList: readonly Line[];
  onWay: (way: Way) => void;
}) {
  if (!canChange)
    return (
      <div className={styles.first}>
        <h2>Nothing on the shelf yet</h2>
        <p>Your manager puts the products in. They show up here at once.</p>
      </div>
    );
  return (
    <div className={styles.first}>
      <h2>What do you sell?</h2>
      <ul className={styles.ways}>
        {priceList.length ? (
          <li>
            <button
              type="button"
              data-ink="list"
              data-sx-feature="products_first_list"
              onClick={() => onWay("hand")}
            >
              <span className={styles.lines}>
                {priceList.slice(0, 4).map((line) => (
                  <span key={line.from}>
                    <small>{fromWords(line.from)}</small>
                    <b>{rupees(line.price)}</b>
                  </span>
                ))}
              </span>
              <strong>Name this one</strong>
              <span>Your price list is here already</span>
            </button>
          </li>
        ) : null}
        <li>
          <button
            type="button"
            data-ink="site"
            data-sx-feature="products_first_site"
            onClick={() => onWay("site")}
          >
            <Globe size={34} strokeWidth={1.6} aria-hidden="true" />
            <strong>Your website</strong>
            <span>Pictures and prices come along</span>
          </button>
        </li>
        <li>
          <button
            type="button"
            data-ink="file"
            data-sx-feature="products_first_file"
            onClick={() => onWay("file")}
          >
            <FileSpreadsheet size={34} strokeWidth={1.6} aria-hidden="true" />
            <strong>Your price list</strong>
            <span>Excel or CSV, as you have it</span>
          </button>
        </li>
        {priceList.length ? null : (
          <li>
            <button
              type="button"
              data-ink="hand"
              data-sx-feature="products_first_hand"
              onClick={() => onWay("hand")}
            >
              <PencilLine size={34} strokeWidth={1.6} aria-hidden="true" />
              <strong>By hand</strong>
              <span>A name and a price</span>
            </button>
          </li>
        )}
      </ul>
    </div>
  );
}
