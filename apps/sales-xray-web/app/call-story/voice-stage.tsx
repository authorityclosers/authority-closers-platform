"use client";

/**
 * The street of voices on the page. The flat street stands first; where the
 * phone can carry it, the 3D one takes its place without moving anything. With
 * reduced motion, on a weak phone or with data saving the flat one stays.
 */
import { useEffect, useRef, useState, type CSSProperties } from "react";

import {
  readPhone,
  rememberSlow,
  stillReason,
} from "../welcome/model/fallback";
import { lightOf, type Land, type Look } from "./voice-land";
import type { Theme, VoiceScene } from "./voice-scene";
import styles from "./voice-stage.module.css";

/** The page paints and its words settle before the 3D is fetched. */
const FETCH_AFTER_MS = 250;

export function VoiceStage({
  land,
  look,
  playing,
  label,
  still = false,
}: {
  land: Land;
  look: Look;
  /** Where the recording plays, 0 to 1. */
  playing: number | null;
  /** Said to a screen reader in place of the picture. */
  label: string;
  /** Never the 3D (a check of the flat street). */
  still?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const scene = useRef<VoiceScene | null>(null);
  const [live, setLive] = useState(false);
  const [gone, setGone] = useState(false);
  const latest = useRef({ land, look, playing });
  useEffect(() => {
    latest.current = { land, look, playing };
  });
  const [theme, setTheme] = useState<Theme>("light");
  useEffect(() => {
    const root = document.documentElement;
    const read = () =>
      setTheme(root.dataset.theme === "dark" ? "dark" : "light");
    read();
    const watch = new MutationObserver(read);
    watch.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    const element = box.current;
    if (!element || gone || still || stillReason(readPhone())) return;
    let over = false;
    let started: VoiceScene | null = null;
    const giveUp = () => {
      scene.current = null;
      if (over) return;
      rememberSlow();
      setLive(false);
      setGone(true);
    };
    const timer = window.setTimeout(() => {
      import("./voice-scene").then(
        ({ startVoices }) => {
          if (over) return;
          started = startVoices({
            box: element,
            theme,
            land: latest.current.land,
            look: latest.current.look,
            onReady: () => setLive(true),
            onGiveUp: giveUp,
          });
          scene.current = started;
        },
        () => undefined,
      );
    }, FETCH_AFTER_MS);
    return () => {
      over = true;
      window.clearTimeout(timer);
      started?.stop();
      scene.current = null;
      setLive(false);
    };
  }, [theme, gone, still]);

  const lookKey = JSON.stringify(look);
  useEffect(() => {
    scene.current?.look(latest.current.look);
  }, [lookKey]);
  useEffect(() => {
    scene.current?.grow(land);
  }, [land]);
  useEffect(() => {
    scene.current?.play(playing);
  }, [playing]);

  return (
    <div
      className={styles.stage}
      role="img"
      aria-label={label}
      data-live={live || undefined}
      data-look={look.at}
    >
      <FlatStreet land={land} look={look} playing={playing} />
      <div ref={box} className={styles.live} />
    </div>
  );
}

/** Both rows seen from the side: the seller up, the customer down. */
function FlatStreet({
  land,
  look,
  playing,
}: {
  land: Land;
  look: Look;
  playing: number | null;
}) {
  const light = lightOf(land, look);
  const at = playing === null ? -1 : Math.floor(playing * land.seller.length);
  return (
    <div
      className={styles.flat}
      data-tone={look.at === "whole" ? look.tone : undefined}
      aria-hidden="true"
    >
      {(["seller", "customer"] as const).map((side) => (
        <div key={side} className={styles.row} data-side={side}>
          {land[side].map((part, index) => (
            <span
              key={index}
              data-silent={part > 0 ? undefined : ""}
              style={
                {
                  "--tall": part,
                  "--lit": index === at ? 1 : light[side][index],
                } as CSSProperties
              }
            />
          ))}
        </div>
      ))}
    </div>
  );
}
