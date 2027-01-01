"use client";

/** A product as it looks: its picture, or its letter set like a printed cover. */

import { useState, type ReactNode } from "react";

import styles from "./cover.module.css";
import { pictureUrl } from "./products-client";
import { ink } from "./products-words";

export function Cover({
  id,
  name,
  picture,
  src,
  quiet = false,
  small = false,
  whole = false,
  children,
}: {
  id: string;
  name: string;
  picture: string | null;
  /** A picture that isn't kept yet: chosen a moment ago, or on a website. */
  src?: string;
  /** Resting, or none left. */
  quiet?: boolean;
  /** In a row, beside its name. */
  small?: boolean;
  /** Never a corner less, where the product itself is looked at. */
  whole?: boolean;
  children?: ReactNode;
}) {
  const url = src ?? (picture ? pictureUrl(picture) : null);
  const [lost, setLost] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [fills, setFills] = useState(false);
  const land = (node: HTMLImageElement) => {
    const shape = node.naturalWidth / node.naturalHeight;
    setFills(!whole && (Boolean(small) || (shape > 0.7 && shape < 0.92)));
    setShown(url);
  };
  const seen = url !== null && lost !== url;
  return (
    <span
      className={styles.cover}
      data-ink={ink(id)}
      data-quiet={quiet || undefined}
      data-small={small || undefined}
      data-picture={seen || undefined}
      data-shown={(seen && shown === url) || undefined}
      aria-hidden="true"
    >
      {seen ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element -- behind the sign-in */}
          <img className={styles.behind} src={url} alt="" loading="lazy" />
          {/* eslint-disable-next-line @next/next/no-img-element -- behind the sign-in */}
          <img
            className={styles.picture}
            data-fills={fills || undefined}
            src={url}
            alt=""
            loading="lazy"
            decoding="async"
            ref={(node) => {
              if (node?.complete && node.naturalWidth && shown !== url)
                land(node);
            }}
            onLoad={(event) => land(event.currentTarget)}
            onError={() => setLost(url)}
          />
        </>
      ) : (
        <svg className={styles.letter} viewBox="0 0 100 125">
          <text
            x="50"
            y="64"
            textAnchor="middle"
            dominantBaseline="central"
            fontSize="68"
          >
            {[...name.trim()][0]?.toLocaleUpperCase("en-IN")}
          </text>
        </svg>
      )}
      {children}
    </span>
  );
}
