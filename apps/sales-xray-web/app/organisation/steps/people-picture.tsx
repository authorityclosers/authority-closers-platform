"use client";

/**
 * The team on its three steps. The flat picture stands at once, for
 * everybody; a phone that can carry it gets the 3D one over it, and goes back
 * by itself when its frames come late. Whoever stands there is a link to them,
 * by finger, key and screen reader, whichever picture shows.
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";

import {
  readPhone,
  rememberSlow,
  stillReason,
} from "../../welcome/model/fallback";
import { Initials } from "../family";
import { firstOf } from "./people";
import type { PeopleStage } from "./people-stage";
import styles from "./picture.module.css";
import { DEEP, RISE, WIDE, projector, type Shot } from "./shots";

const watchTheme = (tell: () => void) => {
  const watch = new MutationObserver(tell);
  watch.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => watch.disconnect();
};
const readTheme = () =>
  document.documentElement.dataset.theme === "dark" ? "dark" : "light";

/** A finger turns the ground this much at most, and it comes back. */
const TURN = 0.4;
const TAP = 6;

export type PictureSize = "" | "low" | "tall";

export function PeoplePicture({
  shot,
  size = "",
  alt,
  onOpen,
}: {
  shot: Shot;
  size?: PictureSize;
  /** What the picture shows, in one line. */
  alt: string;
  /** Opens the person with this id. */
  onOpen?: (id: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const live = useRef<PeopleStage | null>(null);
  const latest = useRef(shot);
  const theme = useSyncExternalStore(watchTheme, readTheme, () => null);
  const [running, setRunning] = useState(false);
  const [room, setRoom] = useState<{ width: number; height: number } | null>(
    null,
  );
  const said = JSON.stringify(shot);

  useLayoutEffect(() => {
    const host = box.current;
    if (!host) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = host;
      setRoom((was) =>
        was?.width === width && was.height === height ? was : { width, height },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(host);
    return () => watch.disconnect();
  }, []);

  useLayoutEffect(() => {
    latest.current = shot;
    live.current?.show(shot);
    // The picture is the same while it says the same.
  }, [said]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const host = box.current;
    if (!host || !theme || stillReason(readPhone())) return;
    let gone = false;
    // The words and buttons come first; the 3D takes a quiet moment.
    const timer = window.setTimeout(async () => {
      try {
        const { startPeople } = await import("./people-stage");
        const font = getComputedStyle(host).fontFamily || "sans-serif";
        await document.fonts?.load(`800 40px ${font}`).catch(() => undefined);
        if (gone) return;
        live.current = startPeople({
          box: host,
          theme,
          shot: latest.current,
          onReady: () => setRunning(true),
          onGiveUp: () => {
            rememberSlow();
            live.current = null;
            setRunning(false);
          },
        });
      } catch {
        // No graphics chip after all, or no net for it: the flat picture.
      }
    }, 60);
    return () => {
      gone = true;
      window.clearTimeout(timer);
      live.current?.stop();
      live.current = null;
      setRunning(false);
    };
  }, [theme]);

  /* ----- A finger turns it a little ----- */
  const hold = useRef<{ x: number; far: number } | null>(null);
  const back = useRef(0);
  const angle = useRef(0);
  const turnBack = () => {
    const from = angle.current;
    let start = 0;
    const step = (now: number) => {
      if (!start) start = now;
      const part = Math.min(1, (now - start) / 600);
      angle.current = from * (1 - part) ** 4;
      live.current?.turn(angle.current);
      if (part < 1) back.current = requestAnimationFrame(step);
    };
    back.current = requestAnimationFrame(step);
  };
  useEffect(() => () => cancelAnimationFrame(back.current), []);

  const flat = useMemo(() => {
    if (!room?.width || !room.height) return null;
    const at = projector(shot.cam, room.width, room.height);
    const corner = (x: number, y: number, z: number) => {
      const spot = at(x, y, z);
      return `${spot.x.toFixed(1)},${spot.y.toFixed(1)}`;
    };
    const half = WIDE / 2;
    const front = shot.front ?? 0;
    const steps = [2, 1, 0].map((step) => {
      const y = step * RISE;
      const near = -step * DEEP + DEEP / 2 + (step ? 0 : front);
      const far = -step * DEEP - DEEP / 2;
      const foot = step ? y - RISE : y - 5;
      const word = at(
        -2.72,
        y + 0.12,
        -step * DEEP + (front && !step ? -0.7 : 0.5),
      );
      return {
        step,
        lit: shot.lit[step] > 0,
        top: [
          corner(-half, y, near),
          corner(half, y, near),
          corner(half, y, far),
          corner(-half, y, far),
        ].join(" "),
        face: [
          corner(-half, y, near),
          corner(half, y, near),
          corner(half, foot, near),
          corner(-half, foot, near),
        ].join(" "),
        word,
      };
    });
    const plates = [...shot.plates]
      .sort((a, b) => a.z - b.z)
      .map((plate) => {
        const spot = at(plate.x, plate.y, plate.z);
        const s = plate.s ?? 1;
        const width = plate.w * s * spot.scale;
        const height = plate.h * s * spot.scale;
        return {
          plate,
          place: {
            left: spot.x - width / 2,
            top: spot.y - height,
            width,
            height,
            "--plate": `${width}px`,
          } as CSSProperties,
        };
      });
    return { steps, plates };
  }, [shot, room]);

  return (
    <div
      ref={box}
      className={styles.stage}
      data-size={size || undefined}
      data-live={running ? "" : undefined}
      data-people-picture=""
      role="group"
      aria-label={alt}
      onPointerDown={(event) => {
        cancelAnimationFrame(back.current);
        hold.current = { x: event.clientX - angle.current / 0.004, far: 0 };
      }}
      onPointerMove={(event) => {
        if (!hold.current || !live.current) return;
        const by = event.clientX - hold.current.x;
        hold.current.far = Math.max(
          hold.current.far,
          Math.abs(event.movementX) + hold.current.far,
        );
        angle.current = Math.max(-TURN, Math.min(TURN, by * 0.004));
        live.current.turn(angle.current);
      }}
      onPointerUp={() => {
        if (hold.current && hold.current.far >= TAP) turnBack();
      }}
      onPointerCancel={() => {
        hold.current = null;
        turnBack();
      }}
      onPointerLeave={() => {
        if (hold.current) turnBack();
        hold.current = null;
      }}
    >
      {flat ? (
        <>
          <svg
            className={styles.ground}
            aria-hidden="true"
            width={room?.width}
            height={room?.height}
          >
            {flat.steps.map((step) => (
              <g key={step.step} data-lit={step.lit ? "" : undefined}>
                <polygon className={styles.face} points={step.face} />
                <polygon className={styles.top} points={step.top} />
              </g>
            ))}
          </svg>
          {flat.steps.map((step) => {
            const word = shot.names[step.step];
            const lines = word ? word.split("|") : [];
            const many = shot.counts?.[step.step];
            return word ? (
              <span
                key={step.step}
                className={styles.word}
                aria-hidden="true"
                style={
                  {
                    left: step.word.x,
                    bottom: (room?.height ?? 0) - step.word.y,
                    "--unit": `${step.word.scale}px`,
                  } as CSSProperties
                }
              >
                {lines.map((line, at) => (
                  <span key={line}>
                    {line}
                    {many && at === lines.length - 1 ? <i> {many}</i> : null}
                  </span>
                ))}
              </span>
            ) : null;
          })}
          {flat.plates.map(({ plate, place }) => {
            const inside = plate.lead ? (
              <i className={styles.leadLines} />
            ) : (
              <>
                {plate.name ? (
                  <span className={styles.disc}>
                    <Initials
                      name={plate.name}
                      id={plate.id ?? plate.k}
                      photo={plate.photo}
                    />
                  </span>
                ) : null}
                {plate.mini || !plate.name ? null : (
                  <>
                    <b>{firstOf(plate.name)}</b>
                    {plate.line ? <small>{plate.line}</small> : null}
                  </>
                )}
              </>
            );
            const words = plate.name
              ? `${plate.name}${plate.line ? `, ${plate.line}` : ""}`
              : "";
            const shared = {
              className: styles.plate,
              style: place,
              "data-st": plate.st,
              "data-mini": plate.mini ? "" : undefined,
              "data-lead": plate.lead ? "" : undefined,
            };
            return onOpen && plate.id && plate.name ? (
              <button
                key={plate.k}
                type="button"
                data-sx-feature="team_steps_person_plate"
                {...shared}
                aria-label={words}
                onClick={() => {
                  const moved = (hold.current?.far ?? 0) >= TAP;
                  hold.current = null;
                  if (!moved) onOpen(plate.id!);
                }}
              >
                {inside}
              </button>
            ) : (
              <span key={plate.k} {...shared} aria-hidden="true">
                {inside}
              </span>
            );
          })}
        </>
      ) : null}
    </div>
  );
}
