"use client";

/**
 * Who else sells this, as a board you can turn: you in the middle, the others
 * where they are, each as tall as its price. Whole without 3D (a drawing from
 * the same sums); the 3D comes over it once the page stands. A finger sideways
 * turns it, a tap picks one. The list under it says the same in words, so the
 * board itself is quiet for a screen reader.
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
} from "react";

import type { StageHost } from "../dashboard/hero-stage";
import type { HeroData, HeroTheme } from "../dashboard/hero-types";
import { staysFlat } from "../dashboard/hero-deck";
import { rememberSlow } from "../welcome/model/fallback";
import { useThemeNow } from "./theme-now";
import {
  boardOf,
  DISC,
  HALF,
  labelsOf,
  project,
  restOf,
  type Stand,
} from "./board-look";
import type { MarketOn } from "./market-client";
import { countedBy, shortFigure, UNIT_WORDS } from "./market-words";
import styles from "./market-board.module.css";

const TURNS_PX = 8;

const points = (list: { x: number; y: number }[]) =>
  list.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

/** A pillar without 3D: the sides that face you and the top. */
function Flat({
  stand,
  turn,
  width,
  height,
  here,
}: {
  stand: Stand;
  turn: number;
  width: number;
  height: number;
  here: boolean;
}) {
  const at = (dx: number, y: number, dz: number) =>
    project([stand.x + dx, y, stand.z + dz], turn, width, height);
  const corners = [
    [-HALF, -HALF],
    [HALF, -HALF],
    [HALF, HALF],
    [-HALF, HALF],
  ] as const;
  const sides = corners
    .map((from, n) => {
      const to = corners[(n + 1) % 4];
      const face = [
        at(from[0], 0, from[1]),
        at(to[0], 0, to[1]),
        at(to[0], stand.tall, to[1]),
        at(from[0], stand.tall, from[1]),
      ];
      const lean =
        (face[1].x - face[0].x) * (face[3].y - face[0].y) -
        (face[1].y - face[0].y) * (face[3].x - face[0].x);
      return { n, face, lean };
    })
    .filter(({ lean }) => lean > 0);
  return (
    <g data-kind={stand.kind} data-here={here ? "" : undefined}>
      {sides.map(({ n, face }) => (
        <polygon key={n} points={points(face)} data-side={n % 2 ? "b" : "a"} />
      ))}
      <polygon
        points={points(corners.map(([x, z]) => at(x, stand.tall, z)))}
        data-side="top"
      />
    </g>
  );
}

const ring = (
  radius: number,
  y: number,
  width: number,
  height: number,
): string =>
  points(
    Array.from({ length: 72 }, (_, n) => {
      const way = (n / 72) * 2 * Math.PI;
      return project(
        [radius * Math.cos(way), y, radius * Math.sin(way)],
        0,
        width,
        height,
      );
    }),
  );

export function MarketBoard({
  market,
  chosen,
  onChoose,
  waiting = false,
}: {
  market: MarketOn;
  chosen: string | null;
  onChoose: (id: string) => void;
  /** Nobody stands on it yet: the light goes round while it is looked up. */
  waiting?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(
    null,
  );
  const [live, setLive] = useState(false);
  const theme = useThemeNow();
  const board = useMemo(() => boardOf(market), [market]);
  const rest = useMemo(() => restOf(board), [board]);
  const [turned, setTurned] = useState(0);
  const turn = rest + turned;

  useLayoutEffect(() => {
    const at = box.current;
    if (!at) return;
    const fit = () =>
      at.clientWidth &&
      setSize({ width: at.clientWidth, height: at.clientHeight });
    fit();
    if (typeof ResizeObserver !== "function") return;
    const sized = new ResizeObserver(fit);
    sized.observe(at);
    return () => sized.disconnect();
  }, []);

  /* ---------- 3D over the drawing, when the page stands ---------- */
  const scene = useRef<HTMLDivElement>(null);
  const stage = useRef<StageHost | null>(null);
  const turner = useRef<(angle: number) => void>(() => {});
  const now = useRef({ chosen, turn });
  useEffect(() => {
    now.current = { chosen, turn };
    turner.current(turn);
  }, [chosen, turn]);
  useEffect(() => stage.current?.tell(0), [chosen]);
  useEffect(() => {
    if (staysFlat()) return;
    let gone = false;
    const start = async () => {
      const [{ openStage }, { sceneOf }] = await Promise.all([
        import("../dashboard/hero-stage"),
        import("./board-scene"),
      ]);
      if (gone || !scene.current) return;
      const host = openStage(() => {
        rememberSlow();
        stage.current = null;
        setLive(false);
      });
      stage.current = host;
      if (!host) return;
      const made = sceneOf(board, () => now.current.chosen);
      const stands = await host.put(
        scene.current,
        made.build,
        // This picture has its own facts; the stage only hands them through.
        {} as HeroData,
        { theme: theme as HeroTheme, wide: false, enter: !entered.current },
      );
      if (gone || !stands) return;
      entered.current = true;
      turner.current = made.turn;
      made.turn(now.current.turn);
      host.tell(0);
      setLive(true);
    };
    const timer = window.setTimeout(
      () => void start().catch(() => setLive(false)),
      250,
    );
    return () => {
      gone = true;
      window.clearTimeout(timer);
      turner.current = () => {};
      stage.current?.close();
      stage.current = null;
      setLive(false);
    };
  }, [board, theme]);
  const entered = useRef(false);

  /* ---------- A finger ---------- */
  const hold = useRef<{ x: number; turn: number; moved: boolean } | null>(null);
  const down = (event: PointerEvent<HTMLDivElement>) => {
    hold.current = { x: event.clientX, turn: turned, moved: false };
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const held = hold.current;
    if (!held || !size) return;
    const by = event.clientX - held.x;
    if (!held.moved && Math.abs(by) < TURNS_PX) return;
    if (!held.moved) {
      held.moved = true;
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    setTurned(held.turn + (by / size.width) * 2.6);
  };
  const up = (event: PointerEvent<HTMLDivElement>) => {
    const held = hold.current;
    hold.current = null;
    if (!held || held.moved || !size) return;
    const area = event.currentTarget.getBoundingClientRect();
    const [x, y] = [event.clientX - area.left, event.clientY - area.top];
    // The pillar whose line from foot to price is nearest to the finger.
    let best: { id: string; off: number } | null = null;
    for (const stand of board.stands) {
      const foot = project(
        [stand.x, 0, stand.z],
        turn,
        size.width,
        size.height,
      );
      const top = labels?.get(stand.id) ?? foot;
      const off = Math.hypot(
        x - foot.x,
        y < top.y - 14 ? top.y - 14 - y : y > foot.y ? y - foot.y : 0,
      );
      if (off < 34 && (!best || off < best.off)) best = { id: stand.id, off };
    }
    if (best && best.id !== "you") onChoose(best.id);
  };

  const unit = countedBy(market.rivals, market.asks?.price ?? null);
  const names = new Map(market.rivals.map((rival) => [rival.id, rival]));
  const said = (id: string) => {
    const rival = names.get(id);
    if (!rival) return "You";
    if (!rival.price) return "No price";
    const words = shortFigure(rival.price);
    return rival.price.unit === unit
      ? words
      : `${words} ${UNIT_WORDS[rival.price.unit] || "in all"}`;
  };
  const letter = size && size.width > 500 ? 8.4 : 7.2;
  const labels = size
    ? labelsOf(board.stands, turn, size.width, size.height, {
        chosen,
        wide: (id) =>
          said(id).length * letter * (id === chosen || id === "you" ? 1.25 : 1),
      })
    : null;
  return (
    <div
      ref={box}
      className={styles.board}
      data-live={live ? "" : undefined}
      data-waiting={waiting ? "" : undefined}
      aria-hidden="true"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => {
        hold.current = null;
      }}
    >
      <span className={styles.glow} />
      {size ? (
        <svg
          className={styles.flat}
          viewBox={`0 0 ${size.width} ${size.height}`}
        >
          <defs>
            <radialGradient id="market-haze">
              <stop offset="0" data-stop="in" />
              <stop offset="1" data-stop="out" />
            </radialGradient>
          </defs>
          <polygon
            data-disc="under"
            points={ring(DISC, -0.95, size.width, size.height)}
          />
          <polygon
            data-disc="top"
            points={ring(DISC, 0, size.width, size.height)}
          />
          <polygon
            data-disc="haze"
            points={ring(DISC - 0.4, 0, size.width, size.height)}
          />
          {board.rings.map(({ km, radius }) => (
            <polygon
              key={km}
              data-disc="ring"
              points={ring(radius, 0, size.width, size.height)}
            />
          ))}
          {[...board.stands]
            .map((stand) => ({
              stand,
              far: project([stand.x, 0, stand.z], turn, size.width, size.height)
                .far,
            }))
            .sort((one, two) => two.far - one.far)
            .map(({ stand }) => (
              <Flat
                key={stand.id}
                stand={stand}
                turn={turn}
                here={stand.id === chosen}
                {...size}
              />
            ))}
        </svg>
      ) : null}
      <div ref={scene} className={styles.scene} />
      {size
        ? board.rings.map(({ km, radius }) => {
            const at = project(
              [-0.62 * radius, 0, 0.785 * radius],
              0,
              size.width,
              size.height,
            );
            // A price goes before a kilometre.
            if (
              [...(labels ?? [])].some(
                ([id, price]) =>
                  Math.abs(price.x - at.x - 14) <
                    20 + (said(id).length * letter) / 2 &&
                  Math.abs(price.y - at.y - 12) < 16,
              )
            )
              return null;
            return (
              <span
                key={km}
                className={styles.km}
                style={{ transform: `translate(${at.x}px, ${at.y}px)` }}
              >
                {km} km
              </span>
            );
          })
        : null}
      {labels
        ? board.stands.map((stand) => {
            const at = labels.get(stand.id);
            if (!at) return null;
            return (
              <span
                key={stand.id}
                className={styles.price}
                data-kind={stand.kind}
                data-here={stand.id === chosen ? "" : undefined}
                style={{ transform: `translate(${at.x}px, ${at.y}px)` }}
              >
                <b>{said(stand.id)}</b>
              </span>
            );
          })
        : null}
    </div>
  );
}
