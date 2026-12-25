"use client";

/**
 * The reception desk over every question. It is only a picture: the words and
 * buttons never wait for it. The flat desk stands first; a phone that can
 * carry it gets the live one over it, and goes back by itself when its frames
 * come late (welcome/model/fallback.ts).
 */
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
} from "react";

import {
  readPhone,
  rememberSlow,
  stillReason,
} from "../../welcome/model/fallback";
import type { Theme, World } from "../../welcome/model/trades";
import styles from "../training.module.css";
import { DeskFlat } from "./desk-flat";
import type { LiveDesk, Strokes } from "./desk-stage";
import type { DeskShown } from "./desk-view";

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

/** The icons as they stand in the flat desk: the live one draws the same. */
const strokesOf = (flat: HTMLElement | null): Strokes[] =>
  [...(flat?.querySelectorAll("[data-cell] svg") ?? [])].map((icon) =>
    [...icon.children].map((stroke) => ({
      tag: stroke.tagName,
      of: Object.fromEntries(
        [...stroke.attributes].map(({ name, value }) => [name, value]),
      ),
    })),
  );

export type DeskHandle = Readonly<{
  /** A place of the desk on the screen: its middle and its width. */
  cell: (index: number) => { x: number; y: number; width: number } | null;
}>;

export function Desk({
  world,
  name,
  shown,
  ref,
  onCustomer,
}: {
  world: World | null;
  name: string;
  shown: DeskShown;
  ref?: Ref<DeskHandle>;
  /** How far from the left the customer stands: the question's tip. */
  onCustomer?: (x: number | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const flat = useRef<HTMLDivElement>(null);
  const live = useRef<LiveDesk | null>(null);
  const theme = useSyncExternalStore(watchTheme, readTheme, () => null);
  const [running, setRunning] = useState(false);
  const latest = useRef({ shown, onCustomer });
  const told = JSON.stringify(shown);
  useLayoutEffect(() => {
    latest.current = { shown, onCustomer };
  });
  useLayoutEffect(() => {
    live.current?.show(latest.current.shown);
    if (live.current) latest.current.onCustomer?.(live.current.customer().x);
  }, [told]);

  useEffect(() => {
    const host = box.current;
    if (!host || !theme || stillReason(readPhone())) return;
    let gone = false;
    const giveUp = () => {
      live.current = null;
      setRunning(false);
      latest.current.onCustomer?.(null);
    };
    // The words and buttons come first; the scene takes a quiet moment.
    const timer = window.setTimeout(async () => {
      try {
        const { startDesk } = await import("./desk-stage");
        const font = getComputedStyle(host).fontFamily || "sans-serif";
        await document.fonts?.load(`800 40px ${font}`).catch(() => undefined);
        if (gone) return;
        const desk = await startDesk({
          box: host,
          world,
          theme,
          font,
          name,
          icons: strokesOf(flat.current),
          shown: latest.current.shown,
          gone: () => gone,
          onReady: () => setRunning(true),
          onGiveUp: () => {
            rememberSlow();
            giveUp();
          },
        });
        if (gone) desk?.stop();
        else if (desk) {
          live.current = desk;
          desk.show(latest.current.shown);
          latest.current.onCustomer?.(desk.customer().x);
        }
      } catch {
        // No graphics chip after all, or no net for the scene: the flat desk.
        if (!gone) giveUp();
      }
    }, 250);
    return () => {
      gone = true;
      window.clearTimeout(timer);
      live.current?.stop();
      giveUp();
    };
  }, [theme, world, name]);

  useImperativeHandle(ref, () => ({
    cell(index) {
      const host = box.current?.getBoundingClientRect();
      if (!host) return null;
      const spot = live.current?.cell(index);
      if (spot)
        return { x: host.x + spot.x, y: host.y + spot.y, width: spot.width };
      const place = flat.current
        ?.querySelectorAll("[data-cell]")
        [index]?.getBoundingClientRect();
      return place
        ? {
            x: place.x + place.width / 2,
            y: place.y + place.height / 2,
            width: place.width,
          }
        : null;
    },
  }));

  const taught = shown.lit.filter(Boolean).length;
  return (
    <>
      <div
        ref={box}
        className={styles.desk}
        data-desk={running ? "live" : "still"}
        aria-hidden="true"
      >
        {theme ? (
          <DeskFlat
            ref={flat}
            world={world}
            theme={theme}
            name={name}
            shown={shown}
            resting={running}
          />
        ) : null}
      </div>
      <span className={styles.heard}>{`${taught} of 8 taught`}</span>
    </>
  );
}
