/* eslint-disable @next/next/no-img-element -- small pictures of our own, cut by masks */
"use client";

/**
 * The Founders Brain in glass: the main picture of the screen. Seven parts,
 * each one theme of the guide, each as full as it knows. The flat picture
 * stands first for everybody; a phone that can carry it gets the live scene
 * over it (brain-scene.ts) and goes back to the picture by itself when its
 * frames come late, or never leaves it when less motion is asked for.
 *
 * A touch on a part opens its theme. The parts have the same names again as
 * buttons in a list under it, so nothing here has to be read or hit.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent,
} from "react";

import {
  readPhone,
  rememberSlow,
  stillReason,
} from "../welcome/model/fallback";
import type { BrainPart } from "./brain-parts";
import type { BrainLook, LiveBrain } from "./brain-scene";
import {
  PART_BOX,
  PART_MIDDLE,
  glassPicture,
  partAt,
  partPicture,
} from "./brain-shape";
import styles from "./brain-glass.module.css";

type Theme = "dark" | "light";
const watchTheme = (tell: () => void) => {
  const watch = new MutationObserver(tell);
  watch.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => watch.disconnect();
};
const readTheme = (): Theme =>
  document.documentElement.dataset.theme === "dark" ? "dark" : "light";

/** One answer already shows; every further one adds to it. */
export const shown = (share: number) => (share > 0 ? 0.24 + share * 0.76 : 0);

export function BrainGlass({
  lit,
  parts,
  picked = null,
  grown,
  working = false,
  size = "big",
  onOpen,
}: {
  /** How much each part knows, 0 to 1. */
  lit: readonly number[];
  /** With them the parts carry their names. */
  parts?: readonly BrainPart[];
  picked?: number | null;
  /** The part that has just learned something. */
  grown?: number;
  working?: boolean;
  size?: "big" | "small";
  onOpen?: (part: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const live = useRef<LiveBrain | null>(null);
  const theme = useSyncExternalStore(watchTheme, readTheme, () => null);
  const [running, setRunning] = useState(false);
  const levels = lit.map(shown);
  const look: BrainLook = { lit: levels, picked, working };
  const latest = useRef(look);
  const key = `${levels.map((level) => level.toFixed(3)).join()}|${picked}|${working}`;
  useLayoutEffect(() => {
    latest.current = look;
    live.current?.show(look);
    // Its own words say when it changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const burst = useRef(grown);
  useEffect(() => {
    burst.current = grown;
    if (grown !== undefined) live.current?.burst(grown);
  }, [grown]);

  useEffect(() => {
    const host = box.current;
    if (!host || !theme || stillReason(readPhone())) return;
    let gone = false;
    const giveUp = () => {
      live.current = null;
      setRunning(false);
    };
    // The words and buttons come first; the scene takes a quiet moment.
    const timer = window.setTimeout(async () => {
      try {
        const { startBrain } = await import("./brain-scene");
        if (gone) return;
        const brain = await startBrain({
          box: host,
          theme,
          look: latest.current,
          gone: () => gone,
          onReady: () => setRunning(true),
          onGiveUp: () => {
            rememberSlow();
            giveUp();
          },
        });
        if (gone) brain?.stop();
        else if (brain) {
          live.current = brain;
          brain.show(latest.current);
          if (burst.current !== undefined) brain.burst(burst.current);
        }
      } catch {
        // No graphics chip after all, or no net for the scene: the picture.
        if (!gone) giveUp();
      }
    }, 120);
    return () => {
      gone = true;
      window.clearTimeout(timer);
      live.current?.stop();
      giveUp();
    };
  }, [theme]);

  /** Where the finger went down, and whether it has turned the brain. */
  const finger = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const from = finger.current;
    const width = box.current?.clientWidth;
    if (!from || !width) return;
    const x = event.clientX - from.x;
    const y = event.clientY - from.y;
    if (!from.moved && Math.hypot(x, y) < 8) return;
    from.moved = true;
    live.current?.turn(x / width, y / width);
  };
  const up = (event: PointerEvent<HTMLDivElement>) => {
    const from = finger.current;
    finger.current = null;
    live.current?.release();
    const place = box.current?.getBoundingClientRect();
    if (!from || from.moved || !place?.width || !onOpen) return;
    const part = partAt(
      (event.clientX - place.left) / place.width,
      (event.clientY - place.top) / place.height,
    );
    if (part !== null && (!parts || parts[part])) onOpen(part);
  };
  return (
    <div
      className={styles.brain}
      data-size={size}
      data-brain={running ? "live" : "flat"}
      data-working={working || undefined}
      data-opens={onOpen ? "" : undefined}
      aria-hidden="true"
      onPointerDown={(event) => {
        finger.current = { x: event.clientX, y: event.clientY, moved: false };
      }}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => {
        finger.current = null;
        live.current?.release();
      }}
      onPointerLeave={() => {
        finger.current = null;
        live.current?.release();
      }}
    >
      <div className={styles.air}>
        {PART_MIDDLE.map(([x, y], at) => (
          <i
            key={at}
            data-part={at}
            style={
              {
                left: `${x * 100}%`,
                top: `${y * 100}%`,
                opacity: levels[at] ? 0.3 + levels[at] * 0.7 : 0,
              } as CSSProperties
            }
          />
        ))}
      </div>
      <div ref={box} className={styles.scene}>
        {theme ? (
          <div className={styles.flat}>
            <img
              src={glassPicture(theme)}
              alt=""
              className={styles.empty}
              draggable={false}
            />
            {levels.map((level, at) => {
              if (!level) return null;
              const [, top, , bottom] = PART_BOX[at];
              const line = (bottom - (bottom - top) * level) * 100;
              const rise = `linear-gradient(transparent ${line - 2.5}%, black ${line + 2.5}%)`;
              const cut = `url(${partPicture(at)})`;
              return (
                <img
                  key={at}
                  src={glassPicture(theme)}
                  alt=""
                  draggable={false}
                  data-grown={grown === at || undefined}
                  style={
                    {
                      WebkitMaskImage: `${cut}, ${rise}`,
                      maskImage: `${cut}, ${rise}`,
                      opacity: picked === null || picked === at ? 1 : 0.4,
                    } as CSSProperties
                  }
                />
              );
            })}
          </div>
        ) : null}
      </div>
      {parts ? (
        <div className={styles.names}>
          {parts.map((part) => {
            const [x, y] = PART_MIDDLE[part.at] ?? [0.5, 0.5];
            const [, top, , bottom] = PART_BOX[part.at] ?? [0, 0, 1, 1];
            const level = levels[part.at] ?? 0;
            return (
              <span
                key={part.at}
                // The name stands in colour once it has risen that high.
                data-known={
                  (level > 0 && bottom - (bottom - top) * level <= y) ||
                  undefined
                }
                style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
              >
                {part.name}
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
