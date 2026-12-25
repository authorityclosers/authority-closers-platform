"use client";

/**
 * The reception desk as a flat picture: the company's own model with a counter
 * in front of it. It is the first picture for everybody, and the only one for
 * a phone that keeps the still.
 */
import type { Ref } from "react";

import {
  stillPicture,
  type Theme,
  type World,
} from "../../welcome/model/trades";
import { PLACES } from "../client";
import styles from "../training.module.css";
import type { DeskShown } from "./desk-view";
import { PLACE_ICONS } from "./places";

export function DeskFlat({
  world,
  theme,
  name,
  shown,
  resting,
  ref,
}: {
  world: World | null;
  theme: Theme;
  name: string;
  shown: DeskShown;
  /** The live desk stands over it. */
  resting: boolean;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div ref={ref} className={styles.flat} data-resting={resting || undefined}>
      {/* Drawn by us at this size: nothing to optimise. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={stillPicture(
          world ?? "neutral",
          world ? "chosen" : "nothing",
          theme,
        )}
        alt=""
        width={360}
        height={310}
      />
      <div className={styles.counter}>
        <span className={styles.counterTop}>
          <i data-lamp={shown.lamp || undefined} />
        </span>
        <b>{name}</b>
        <span className={styles.cells}>
          {PLACES.map((place, index) => {
            const Icon = PLACE_ICONS[place];
            return (
              <span
                key={place}
                data-cell={
                  shown.lit[index]
                    ? "lit"
                    : shown.here === index
                      ? "here"
                      : "empty"
                }
              >
                <Icon size={20} strokeWidth={2.2} />
              </span>
            );
          })}
        </span>
      </div>
    </div>
  );
}
