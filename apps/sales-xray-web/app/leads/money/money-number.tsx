"use client";

/**
 * The amount still outside as one huge number, green as far as this month's
 * money came in. Flat first: its outline in sheets, one behind another; the 3D
 * one (money-scene.ts) takes its place once the page stands, never with
 * reduced motion, on a weak phone or without WebGL (as on Home).
 */
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import { DEPTH, middleOf, numberLook } from "../../dashboard/hero-late-number";
import type { StageHost } from "../../dashboard/hero-stage";
import type { HeroData, HeroTheme } from "../../dashboard/hero-types";
import {
  readPhone,
  rememberSlow,
  stillReason,
} from "../../welcome/model/fallback";
import { moneyGlyphs } from "./money-glyphs";
import styles from "./money-number.module.css";

const SHEETS = 16;
const [SIDE, OVER] = [40, 180];

const staysFlat = () =>
  typeof ResizeObserver !== "function" ||
  typeof IntersectionObserver !== "function" ||
  stillReason(readPhone()) !== null;

function Flat({ text, done }: { text: string; done: number }) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const { glyphs, width } = useMemo(() => moneyGlyphs(text), [text]);
  const [look, setLook] = useState<ReturnType<typeof numberLook> | null>(null);
  useLayoutEffect(() => {
    const at = box.current;
    if (!at) return;
    const fit = () => {
      const wide = window.matchMedia?.("(min-width: 900px)").matches ?? false;
      if (at.clientWidth && at.clientHeight)
        setLook(numberLook(at.clientWidth, at.clientHeight, width, wide));
    };
    fit();
    if (typeof ResizeObserver !== "function") return;
    const sized = new ResizeObserver(fit);
    sized.observe(at);
    return () => sized.disconnect();
  }, [width]);
  const size = look?.size ?? 0.26;
  const middle = middleOf(width);
  const [w, h] = [width + 2 * SIDE, 2 * middle.y + 2 * OVER];
  const cut = width * done;
  const figures = (
    <g transform={`translate(0 ${2 * middle.y}) scale(1 -1)`}>
      {glyphs.map(({ d, x }, at) => (
        <path key={at} d={d} transform={`translate(${x} 0)`} />
      ))}
    </g>
  );
  return (
    <div
      ref={box}
      className={styles.flat}
      style={look ? { perspective: `${look.far}px` } : { visibility: "hidden" }}
      aria-hidden="true"
    >
      <div
        className={styles.block}
        style={
          look
            ? { transform: `rotateX(${look.rx}rad) rotateY(${look.ry}rad)` }
            : undefined
        }
      >
        {Array.from({ length: SHEETS }, (_, n) => {
          const back = 1 - n / (SHEETS - 1);
          const front = n === SHEETS - 1;
          return (
            <svg
              key={n}
              viewBox={`${-SIDE} ${-OVER} ${w} ${h}`}
              data-front={front ? "" : undefined}
              style={
                {
                  width: w * size,
                  height: h * size,
                  transform: `translate(-50%, -50%) translateZ(${((0.5 - back) * DEPTH * size).toFixed(2)}px)`,
                } as CSSProperties
              }
            >
              <defs>
                <clipPath id={`${id}-in-${n}`}>
                  <rect x={-SIDE} y={-OVER} width={SIDE + cut} height={h} />
                </clipPath>
                <clipPath id={`${id}-out-${n}`}>
                  <rect x={cut} y={-OVER} width={w} height={h} />
                </clipPath>
              </defs>
              {done < 1 ? (
                <g clipPath={`url(#${id}-out-${n})`} data-part="outside">
                  {figures}
                </g>
              ) : null}
              {done > 0 ? (
                <g clipPath={`url(#${id}-in-${n})`} data-part="came">
                  {figures}
                </g>
              ) : null}
            </svg>
          );
        })}
      </div>
    </div>
  );
}

const themeNow = (): HeroTheme =>
  document.documentElement.dataset.theme === "dark" ? "dark" : "light";

export function MoneyNumber({ text, done }: { text: string; done: number }) {
  const box = useRef<HTMLDivElement>(null);
  const host = useRef<StageHost | null>(null);
  const entered = useRef(false);
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<HeroTheme>("dark");
  const [live, setLive] = useState<string | null>(null);
  const wanted = `${text}:${done.toFixed(3)}:${theme}`;

  useEffect(() => {
    const root = document.documentElement;
    const read = () => setTheme(themeNow());
    read();
    const watch = new MutationObserver(read);
    watch.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (staysFlat()) return;
    let gone = false;
    const start = async () => {
      const { openStage } = await import("../../dashboard/hero-stage");
      if (gone) return;
      host.current = openStage(() => {
        rememberSlow();
        host.current = null;
        setLive(null);
        setOpen(false);
      });
      setOpen(host.current !== null);
    };
    const run = () => void start().catch(() => undefined);
    // The page first: this waits until the phone has nothing else to do.
    const idle =
      typeof window.requestIdleCallback === "function"
        ? window.requestIdleCallback(run, { timeout: 1_500 })
        : null;
    const timer = idle === null ? window.setTimeout(run, 400) : 0;
    return () => {
      gone = true;
      if (idle !== null) window.cancelIdleCallback(idle);
      window.clearTimeout(timer);
      host.current?.close();
      host.current = null;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    let gone = false;
    void (async () => {
      const { moneyScene } = await import("./money-scene");
      const [at, stage] = [box.current, host.current];
      if (gone || !at || !stage) return;
      const stands = await stage.put(
        at,
        moneyScene(text, done),
        // This scene is drawn from its own two values.
        {} as HeroData,
        {
          theme,
          wide: window.matchMedia("(min-width: 900px)").matches,
          enter: !entered.current,
        },
      );
      if (gone || !stands) return;
      entered.current = true;
      setLive(wanted);
    })().catch(() => {
      if (!gone) setLive(null);
    });
    return () => {
      gone = true;
    };
  }, [open, text, done, theme, wanted]);

  return (
    <div className={styles.scene} data-live={live === wanted ? "" : undefined}>
      <Flat text={text} done={done} />
      <div ref={box} className={styles.stage} aria-hidden="true" />
    </div>
  );
}
