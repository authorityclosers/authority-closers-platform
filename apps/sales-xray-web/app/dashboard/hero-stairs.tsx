"use client";

/**
 * Stairs as a picture on top of Home: the month, the week and the first steps
 * stand on this. The flat drawing is whole by itself and stands where the 3D
 * will (hero-month-math.ts), so nothing moves when it comes.
 */
import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";

import {
  facesOf,
  placesOf,
  stepPlaces,
  viewFor,
  type Face,
  type Places,
  type Stairs,
  type StepPlace,
} from "./hero-month-math";
import styles from "./hero-month.module.css";

type Size = { width: number; height: number };

export type Drawn = Size & {
  wide: boolean;
  faces: readonly Face[];
  places: Places;
  steps: readonly StepPlace[];
};

/** The box the stairs fill, and where everything in it stands; null until it
 *  has a size. */
export function useDrawn(
  stairs: Stairs | null,
): [RefObject<HTMLDivElement | null>, Drawn | null] {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size | null>(null);
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    const read = () => {
      const { clientWidth: width, clientHeight: height } = node;
      if (width && height)
        setSize((was) =>
          was?.width === width && was.height === height
            ? was
            : { width, height },
        );
    };
    read();
    if (typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(read);
    watch.observe(node);
    return () => watch.disconnect();
  }, []);
  const drawn = useMemo(() => {
    if (!stairs || !size) return null;
    const { width, height } = size;
    // The wide deck is a computer's (hero-deck.module.css).
    const wide = width >= 700;
    const view = viewFor(stairs, width, height, wide);
    return {
      width,
      height,
      wide,
      faces: facesOf(stairs, view, width, height),
      places: placesOf(stairs, view, width, height),
      steps: stepPlaces(stairs, view, width, height),
    };
  }, [stairs, size]);
  return [box, drawn];
}

export function StairsScene({
  box,
  drawn,
  stage,
}: {
  box: RefObject<HTMLDivElement | null>;
  drawn: Drawn | null;
  stage: ReactNode;
}) {
  const id = useId().replace(/\W/g, "");
  return (
    <div ref={box} className={styles.scene} aria-hidden="true">
      <div className={styles.fade}>
        {drawn ? (
          <svg
            className={styles.flat}
            width={drawn.width}
            height={drawn.height}
            viewBox={`0 0 ${drawn.width} ${drawn.height}`}
          >
            <defs>
              {(["won", "coming", "slipping", "open", "rest"] as const).map(
                (kind) => (
                  <linearGradient
                    key={kind}
                    id={`${id}-${kind}`}
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                    data-kind={kind}
                  >
                    <stop offset="0" data-stop="lit" />
                    <stop offset="0.42" data-stop="body" />
                    <stop offset="1" data-stop="low" />
                  </linearGradient>
                ),
              )}
            </defs>
            {drawn.faces.map((face) => (
              <polygon
                key={face.key}
                points={face.points}
                data-kind={face.kind}
                data-side={face.side}
                fill={
                  face.side === "front" ? `url(#${id}-${face.kind})` : undefined
                }
                style={{ "--along": face.along.toFixed(2) } as CSSProperties}
              />
            ))}
          </svg>
        ) : null}
        {stage}
      </div>
    </div>
  );
}

/** Words on a step's front, or over it. Never wider than the step. */
export function OnStep({
  at,
  over = false,
  kind,
  children,
}: {
  at: StepPlace;
  /** Over the step, not on its front. */
  over?: boolean;
  kind?: string;
  children: ReactNode;
}) {
  const wide = at.right - at.left;
  return (
    <li
      className={styles.onStep}
      data-over={over ? "" : undefined}
      data-kind={kind}
      style={
        {
          "--step-w": `${wide.toFixed(1)}px`,
          left: `${at.left.toFixed(1)}px`,
          top: `${(over ? at.over : at.top).toFixed(1)}px`,
        } as CSSProperties
      }
    >
      {children}
    </li>
  );
}
