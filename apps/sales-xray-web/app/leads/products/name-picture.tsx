"use client";

/** The product's picture with a name, or a logo, on it: drawn anew with every
 *  letter typed. Its room is kept, so nothing jumps when it comes. */

import { useEffect, useRef, useState, type ReactNode } from "react";

import {
  drawCover,
  fontsReady,
  loadPicture,
  type CoverParts,
  type Fit,
} from "./name-draw";
import styles from "./offering.module.css";

export function usePicture(src: string | null) {
  const [found, setFound] = useState<{
    src: string;
    image: HTMLImageElement | null;
  } | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!src) return;
    let gone = false;
    loadPicture(src).then(
      (image) => !gone && setFound({ src, image }),
      () => !gone && setFound({ src, image: null }),
    );
    return () => {
      gone = true;
    };
  }, [src, round]);
  const now = found?.src === src ? found : null;
  return {
    image: now?.image ?? null,
    failed: Boolean(src) && now !== null && !now.image,
    again: () => {
      setFound(null);
      setRound((one) => one + 1);
    },
  };
}

export type Shown = {
  canvas: HTMLCanvasElement;
  fit: Fit | null;
  said: string;
};

export function NamePicture({
  image,
  cover,
  text,
  logo,
  label,
  small = false,
  onShown,
  children,
}: {
  image: HTMLImageElement | null;
  cover: CoverParts;
  text: string;
  logo?: HTMLImageElement | null;
  label: string;
  small?: boolean;
  /** It stands there as asked: what leaves is this very picture. */
  onShown?: (shown: Shown) => void;
  children?: ReactNode;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const tell = useRef(onShown);
  useEffect(() => {
    tell.current = onShown;
  });
  useEffect(() => {
    if (!image) return;
    let gone = false;
    const said = logo ? "" : text.trim();
    void fontsReady(
      [cover.font, "plain", ...cover.lines.map((one) => one.font)],
      [said, ...cover.lines.map((one) => one.text), "Preview"].join(" "),
    ).then(() => {
      const on = canvas.current;
      if (gone || !on) return;
      const { fit } = drawCover(on, image, cover, { text: said, logo });
      tell.current?.({ canvas: on, fit, said });
    });
    return () => {
      gone = true;
    };
  }, [image, cover, text, logo]);
  return (
    <div className={styles.stage} data-small={small || undefined}>
      <div className={styles.sheet} data-here={image ? "" : undefined}>
        <canvas
          ref={canvas}
          role="img"
          aria-label={label}
          width={566}
          height={800}
        />
        {children}
      </div>
    </div>
  );
}
