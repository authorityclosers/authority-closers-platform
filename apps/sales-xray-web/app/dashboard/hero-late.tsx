"use client";

/**
 * "Call these first": how many follow-ups are late, as one huge number, about
 * how much money waits with them, a button that calls the first of them, and
 * who holds how many (owner, 25 Dec 2026). The number is the length of the list
 * it opens; the first one is that list's first lead.
 */
import { ChevronRight } from "lucide-react";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import { MemberFace } from "../people/member-photos";
import { shortCount } from "../performance/short-count";
import { HeroCall } from "./hero-call";
import styles from "./hero-late.module.css";
import { DEPTH, middleOf, numberGlyphs, numberLook } from "./hero-late-number";
import {
  heroAct,
  type HeroLate,
  type HeroPicture,
  type HeroPictureProps,
} from "./hero-types";
import { amount } from "./money-math";

const COUNT = new Intl.NumberFormat("en-IN");
/** The flat number's thickness, in this many sheets. */
const SHEETS = 16;
const NAMED = 3;

/** Who holds how many: three by name, the rest as one figure, so that they add
 *  up to the number. Nothing where one person holds them all. */
export function holdersOf(late: HeroLate): {
  shown: HeroLate["sellers"];
  more: number;
} {
  const holders = late.sellers.filter(({ count }) => count > 0);
  if (holders.length < 2) return { shown: [], more: 0 };
  const shown = holders.slice(0, NAMED);
  const said = shown.reduce((sum, { count }) => sum + count, 0);
  return { shown, more: Math.max(0, late.count - said) };
}

/** The number drawn without 3D: its outline in sheets, one behind another. */
function FlatNumber({ count }: { count: number }) {
  const box = useRef<HTMLDivElement>(null);
  const { glyphs, width } = useMemo(() => numberGlyphs(count), [count]);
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
    const sized = new ResizeObserver(fit);
    sized.observe(at);
    return () => sized.disconnect();
  }, [width]);
  const size = look?.size ?? 0.26;
  const middle = middleOf(width);
  // Room for what hangs under the line: round feet and the comma.
  const [side, over] = [40, 180];
  const sheet = {
    width: (width + 2 * side) * size,
    height: (2 * middle.y + 2 * over) * size,
  };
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
          return (
            <svg
              key={n}
              viewBox={`${-side} ${-over} ${width + 2 * side} ${2 * middle.y + 2 * over}`}
              data-front={n === SHEETS - 1 ? "" : undefined}
              style={
                {
                  ...sheet,
                  ...(n === SHEETS - 1 ? { fill: "url(#hero-late-face)" } : {}),
                  transform: `translate(-50%, -50%) translateZ(${((0.5 - back) * DEPTH * size).toFixed(2)}px)`,
                } as CSSProperties
              }
            >
              {n === SHEETS - 1 ? (
                <defs>
                  <linearGradient
                    id="hero-late-face"
                    x1="0"
                    y1="1"
                    x2="0"
                    y2="0"
                  >
                    <stop offset="0" data-stop="top" />
                    <stop offset="0.75" data-stop="low" />
                    <stop offset="1" data-stop="foot" />
                  </linearGradient>
                </defs>
              ) : null}
              <g transform={`translate(0 ${2 * middle.y}) scale(1 -1)`}>
                {glyphs.map(({ d, x }, at) => (
                  <path key={at} d={d} transform={`translate(${x} 0)`} />
                ))}
              </g>
            </svg>
          );
        })}
      </div>
    </div>
  );
}

function Picture({ data, active, onAct, stage, live }: HeroPictureProps) {
  const late = data.late;
  if (!late) return null;
  const { shown, more } = holdersOf(late);
  const first = late.leads[0];
  const calls = Boolean(first && (first.phone_last4 || first.phone));
  const open = () => onAct({ kind: "go", href: late.href });
  const stop = active ? undefined : -1;
  return (
    <div className={styles.late} data-live={live ? "" : undefined}>
      <div className={styles.scene}>
        <FlatNumber count={late.count} />
        {stage}
      </div>
      <div className={styles.words}>
        <h2>
          <button
            type="button"
            {...heroAct("late", "open")}
            tabIndex={stop}
            onClick={open}
          >
            <span className={styles.heard}>{COUNT.format(late.count)} </span>
            late{" "}
            <span className={styles.last}>
              {late.count === 1 ? "follow-up" : "follow-ups"}
              <ChevronRight strokeWidth={2.6} aria-hidden="true" />
            </span>
          </button>
        </h2>
        {late.worth ? (
          <p>
            About {amount(late.worth)} waits with{" "}
            {late.count === 1 ? "it" : "them"}
          </p>
        ) : null}
        <div className={styles.act}>
          <HeroCall
            {...heroAct("late", calls ? "call" : "open")}
            phone={calls}
            tabIndex={stop}
            onClick={() =>
              calls && first ? onAct({ kind: "call", lead: first }) : open()
            }
          >
            {calls
              ? late.count === 1
                ? "Call now"
                : "Call the first one"
              : "See who"}
          </HeroCall>
        </div>
        {shown.length ? (
          <ul className={styles.who} aria-label="Who holds how many">
            {shown.map(({ id, name, count }) => (
              <li key={id ?? "none"} title={name}>
                {id ? <MemberFace id={id} name={name} size={26} /> : null}
                <b>{shortCount(count)}</b>
                <span>{id ? name.split(" ")[0] : name}</span>
              </li>
            ))}
            {more ? (
              <li>
                <b>{shortCount(more)}</b>
                <span>more</span>
              </li>
            ) : null}
          </ul>
        ) : null}
      </div>
    </div>
  );
}

export const latePicture: HeroPicture = {
  key: "late",
  title: "Call these first",
  has: ({ late }) => Boolean(late && late.count > 0),
  Picture,
  scene: () => import("./hero-late-scene"),
};

export default latePicture;
