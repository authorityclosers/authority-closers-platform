"use client";

/**
 * What the map says in words, on a slab of glass that belongs to the map: on a
 * phone it stands low, a finger or a tap pulls it half up or all the way, and
 * the map stays alive above it. On a computer it stands at the left. It is no
 * dialog: the map and its keys work beside it.
 */
import {
  useCallback,
  useEffect,
  useRef,
  type PointerEvent,
  type ReactNode,
} from "react";

import styles from "./map-page.module.css";

export type Stand = "low" | "half" | "full";
const ORDER: Stand[] = ["low", "half", "full"];
const FLICK = 0.45;

export const isPhone = () => window.matchMedia("(max-width: 899.98px)").matches;

export function MapTray({
  stand,
  onStand,
  onRoom,
  label,
  head,
  children,
  scrollKey,
  always,
}: {
  stand: Stand;
  onStand: (stand: Stand) => void;
  /** How many pixels of the map it covers as it settles, and how many the bar
   *  below it does. */
  onRoom: (pixels: number, below: number) => void;
  label: string;
  head: ReactNode;
  children: ReactNode;
  /** What it is about: another one begins at its top. */
  scrollKey: string;
  /** A computer: the list always stands open. */
  always: boolean;
}) {
  const box = useRef<HTMLElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const now = useRef(stand);

  /** How far down it is moved for each stand. */
  const downs = useCallback((): Record<Stand, number> => {
    const all = box.current?.offsetHeight ?? 0;
    const low = Math.min(all, (top.current?.offsetHeight ?? 96) + 10);
    return {
      full: 0,
      half: Math.max(0, all - Math.max(low, all * 0.56)),
      low: all - low,
    };
  }, []);

  const settle = useCallback(() => {
    const slab = box.current;
    if (!slab) return;
    if (!isPhone()) {
      slab.style.transform = "";
      onRoom(0, 0);
      return;
    }
    const down = downs()[now.current];
    slab.style.transform = `translate3d(0, ${down}px, 0)`;
    // All the way up it covers the map: the map keeps the room it had.
    onRoom(
      slab.offsetHeight - (now.current === "full" ? downs().half : down),
      parseFloat(getComputedStyle(slab).bottom) || 0,
    );
  }, [downs, onRoom]);

  useEffect(() => {
    now.current = stand;
    settle();
  }, [stand, settle]);
  useEffect(() => {
    const seen = new ResizeObserver(settle);
    if (box.current) seen.observe(box.current);
    if (top.current) seen.observe(top.current);
    window.addEventListener("resize", settle);
    return () => {
      seen.disconnect();
      window.removeEventListener("resize", settle);
    };
  }, [settle]);
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [scrollKey]);

  const drag = useRef<{
    id: number;
    y: number;
    from: number;
    at: number;
    speed: number;
    time: number;
    moved: boolean;
  } | null>(null);
  const start = (event: PointerEvent<HTMLElement>) => {
    if (!isPhone() || (event.pointerType === "mouse" && event.button)) return;
    drag.current = {
      id: event.pointerId,
      y: event.clientY,
      from: downs()[now.current],
      at: downs()[now.current],
      speed: 0,
      time: event.timeStamp,
      moved: false,
    };
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    const pull = drag.current;
    const slab = box.current;
    if (!pull || !slab || pull.id !== event.pointerId) return;
    const by = event.clientY - pull.y;
    if (!pull.moved) {
      if (Math.abs(by) < 6) return;
      pull.moved = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      slab.dataset.dragged = "";
    }
    const next = Math.max(0, Math.min(downs().low, pull.from + by));
    const passed = Math.max(1, event.timeStamp - pull.time);
    pull.speed = 0.6 * ((next - pull.at) / passed) + 0.4 * pull.speed;
    pull.at = next;
    pull.time = event.timeStamp;
    slab.style.transform = `translate3d(0, ${next}px, 0)`;
  };
  const end = (event: PointerEvent<HTMLElement>) => {
    const pull = drag.current;
    const slab = box.current;
    drag.current = null;
    if (!pull?.moved || !slab || pull.id !== event.pointerId) return;
    delete slab.dataset.dragged;
    const stops = downs();
    const flick = Math.abs(pull.speed) > FLICK;
    const near = ORDER.reduce((one, two) =>
      Math.abs(stops[two] - pull.at) < Math.abs(stops[one] - pull.at)
        ? two
        : one,
    );
    const step = ORDER.indexOf(now.current) + (pull.speed < 0 ? 1 : -1);
    const next = flick ? ORDER[Math.max(0, Math.min(2, step))] : near;
    if (next === now.current) settle();
    else onStand(next);
  };

  return (
    <section
      ref={box}
      className={styles.tray}
      data-stand={stand}
      aria-label={label}
    >
      <div
        ref={top}
        className={styles.trayTop}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <button
          type="button"
          className={styles.grab}
          aria-expanded={stand !== "low"}
          aria-label={stand === "low" ? "Show the list" : "Show the map"}
          data-sx-feature="map_tray_toggle"
          onClick={() => onStand(stand === "low" ? "half" : "low")}
        >
          <i />
        </button>
        {head}
      </div>
      <div
        ref={list}
        className={styles.trayList}
        inert={stand === "low" && !always ? true : undefined}
      >
        {children}
      </div>
    </section>
  );
}
