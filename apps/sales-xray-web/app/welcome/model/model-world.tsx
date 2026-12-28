"use client";

/**
 * The table model of the sign-up: a piece of ground that grows with every
 * answer. First the empty plot, then the trade's own object with the
 * company's name, the price plate, the path of stones with the flag at the
 * good call, and at last the people on it.
 *
 * It is only a picture. The words and buttons of the screen never wait for
 * it, and nothing in it has to be read: put the stage names in the page
 * (`stoneSpots` in view.ts says where the stones are). The still stands first
 * for everybody; a phone that can carry it gets the live scene over it, and
 * goes back to the still by itself when its frames come late.
 */
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { readPhone, rememberSlow, stillReason } from "./fallback";
import {
  LETTER_SCALE,
  NAME_COLOUR,
  PRICE_COLOUR,
  fitLetters,
} from "./lettering";
import styles from "./model-world.module.css";
import type { LiveStage, Shown } from "./stage";
import {
  overlayPicture,
  stillPicture,
  type Stage,
  type Theme,
  type World,
} from "./trades";
import {
  FRAME,
  NAME_BOARDS,
  PRICE_BOARD,
  SHADOW,
  layShadow,
  layOn,
  stoneSpots,
  type Board,
} from "./view";

/** The stone the flag stands on in its own picture. */
const FLAG_DRAWN_AT = 2;

export type ModelWorldProps = Readonly<{
  /** The trade, "neutral" for something else, null while nothing is chosen. */
  world: World | null;
  stage: Stage;
  /** As it should stand on the plate, "₹45 lakh". Empty: no plate. */
  price?: string;
  /** The company's name. Empty: no board in the live scene. */
  name?: string;
  /** Stone of the good call, 0 to 5 (`stoneOf` in view.ts); -1: no flag. */
  flag?: number;
  /** The still only, on any phone: the live scene is never loaded. */
  still?: boolean;
  className?: string;
}>;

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

export function ModelWorld({
  world,
  stage,
  price = "",
  name = "",
  flag = FLAG_DRAWN_AT,
  still = false,
  className,
}: ModelWorldProps) {
  const box = useRef<HTMLDivElement>(null);
  const live = useRef<LiveStage | null>(null);
  // Not known on the server: the space is there, the picture follows.
  const theme = useSyncExternalStore(watchTheme, readTheme, () => null);
  const [running, setRunning] = useState(false);
  const shown: Shown = {
    world: stage === "nothing" ? null : (world ?? "neutral"),
    step: stage,
    name: name.trim(),
    price: price.trim(),
    flag,
  };
  const latest = useRef(shown);
  useLayoutEffect(() => {
    latest.current = shown;
    live.current?.show(shown);
  });

  useEffect(() => {
    const host = box.current;
    if (still || !host || !theme || stillReason(readPhone())) return;
    let gone = false;
    const giveUp = () => {
      live.current = null;
      setRunning(false);
    };
    // The words and buttons come first; the scene takes a quiet moment.
    const timer = window.setTimeout(async () => {
      try {
        const { startStage } = await import("./stage");
        const font = getComputedStyle(host).fontFamily || "sans-serif";
        await document.fonts?.load(`800 40px ${font}`).catch(() => undefined);
        if (gone) return;
        const stage = await startStage({
          box: host,
          theme,
          font,
          shown: latest.current,
          gone: () => gone,
          onReady: () => setRunning(true),
          onGiveUp: () => {
            rememberSlow();
            giveUp();
          },
        });
        if (gone) stage?.stop();
        else if (stage) {
          live.current = stage;
          // What was answered while it was being built.
          stage.show(latest.current);
        }
      } catch {
        // No graphics chip after all, or no net for the scene: the still.
        if (!gone) giveUp();
      }
    }, 250);
    return () => {
      gone = true;
      window.clearTimeout(timer);
      live.current?.stop();
      giveUp();
    };
  }, [theme, still]);

  return (
    <div
      ref={box}
      className={className ? `${styles.world} ${className}` : styles.world}
      data-model={running ? "live" : "still"}
      aria-hidden="true"
    >
      {theme ? <Still shown={shown} theme={theme} resting={running} /> : null}
    </div>
  );
}

function Still({
  shown,
  theme,
  resting,
}: {
  shown: Shown;
  theme: Theme;
  resting: boolean;
}) {
  const { world, step, name, price, flag } = shown;
  const wanted = stillPicture(world ?? "neutral", step, theme);
  // The picture before stays until the next one is here. While the live scene
  // runs no further picture is fetched.
  const [loaded, setLoaded] = useState<string | null>(null);
  const [asked, setAsked] = useState(wanted);
  if (!resting && asked !== wanted) setAsked(wanted);
  const here = loaded === asked;
  // React can miss the load of a picture the browser has already: it comes
  // while the page around it still waits. An image of its own says it too.
  useEffect(() => {
    if (here) return;
    const image = new Image();
    image.onload = () => setLoaded(asked);
    image.src = asked;
    return () => {
      image.onload = null;
    };
  }, [asked, here]);
  const grown = step === "price" || step === "path" || step === "ready";
  const withPath = step === "path" || step === "ready";
  const spots = stoneSpots(FRAME.width, FRAME.height);
  const stone = spots[Math.min(spots.length - 1, Math.max(0, flag))];
  const drawn = spots[FLAG_DRAWN_AT];
  return (
    <svg
      className={styles.still}
      viewBox={`0 0 ${FRAME.width} ${FRAME.height}`}
      data-resting={resting ? "" : undefined}
    >
      {loaded ? <Shadow theme={theme} /> : null}
      {loaded && !here ? <image href={loaded} {...FRAME} /> : null}
      <image
        key={asked}
        className={styles.picture}
        href={asked}
        {...FRAME}
        data-here={here ? "" : undefined}
        onLoad={() => setLoaded(asked)}
      />
      {here && !resting ? (
        <>
          {world && name ? (
            <Words board={NAME_BOARDS[world]} text={name} fill={NAME_COLOUR} />
          ) : null}
          {grown && price ? (
            <>
              <image href={overlayPicture("plate", theme)} {...FRAME} />
              <Words board={PRICE_BOARD} text={price} fill={PRICE_COLOUR} />
            </>
          ) : null}
          {withPath && flag >= 0 ? (
            <image
              href={overlayPicture("flag", theme)}
              {...FRAME}
              x={stone[0] - drawn[0]}
              y={stone[1] - drawn[1]}
            />
          ) : null}
        </>
      ) : null}
    </svg>
  );
}

/** The table's shadow on the page, as in the live scene. */
function Shadow({ theme }: { theme: Theme }) {
  const id = useId();
  return (
    <g transform={layShadow(200)}>
      <radialGradient id={id}>
        {[0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => (
          <stop
            key={t}
            offset={t}
            stopColor="black"
            stopOpacity={+(SHADOW.at(t) * SHADOW.strength[theme]).toFixed(3)}
          />
        ))}
      </radialGradient>
      <circle cx={100} cy={100} r={100} fill={`url(#${id})`} />
    </g>
  );
}

let ruler: CanvasRenderingContext2D | null = null;
/** How wide a line stands; a good guess where there is no canvas. */
function measure(line: string, size: number, font: string): number {
  ruler ??= document.createElement("canvas").getContext("2d");
  if (!ruler) return line.length * size * 0.62;
  ruler.font = `800 ${size}px ${font}`;
  return ruler.measureText(line).width;
}

/** Words on a board of the still, in the page's own letters. */
function Words({
  board,
  text,
  fill,
}: {
  board: Board;
  text: string;
  fill: string;
}) {
  const width = board.width * LETTER_SCALE;
  const height = board.height * LETTER_SCALE;
  const font =
    getComputedStyle(document.body).fontFamily || "system-ui, sans-serif";
  // Measured once more when the page's letters have come.
  const [, setLetters] = useState(false);
  useEffect(() => {
    let gone = false;
    document.fonts
      ?.load(`800 40px ${font}`, text)
      .then(() => !gone && setLetters(true))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [font, text]);
  const { lines, size } = fitLetters(text, width, height, (line, at) =>
    measure(line, at, font),
  );
  return (
    <text
      transform={layOn(board, width, height)}
      className={styles.words}
      fontSize={size}
      fill={fill}
    >
      {lines.map((line, i) => (
        <tspan
          key={i}
          x={width / 2}
          y={height / 2 + (i - (lines.length - 1) / 2) * size * 1.12}
          dy="0.36em"
        >
          {line}
        </tspan>
      ))}
    </text>
  );
}
