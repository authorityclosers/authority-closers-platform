/** The browser's half of `stills.mjs`: the card's own scene, one picture. */
import {
  CoinsScene,
  type CoinsTheme,
} from "../../app/dashboard/money-coins-scene";
import {
  FALL_S,
  WIDE,
  parting,
  readFall,
} from "../../app/dashboard/money-coins-vessel";

export type Shot = {
  /** The recordings to show; null leaves that part empty. */
  ledges: string | null;
  through?: string | null;
  go?: number;
  pile: string | null;
  theme: CoinsTheme;
  width: number;
  height: number;
  at?: number;
  /** Cuts one side out along the glass between the two. */
  side?: "left" | "right";
  /** Drawn this much larger, then made small: smooth edges. */
  finer?: number;
};

const read = async (name?: string | null) =>
  name
    ? readFall(
        Int16Array.from(await (await fetch(`/coins/${name}.json`)).json())
          .buffer,
      )
    : null;

/** Everything left of the glass's middle; the right side reaches a little
 *  under it, so no seam shows where the two meet. */
function cut(pen: CanvasRenderingContext2D, side: "left" | "right") {
  const { width, height } = pen.canvas;
  const px = width / WIDE;
  const away = side === "left" ? 0 : -3;
  const end = side === "left" ? 0 : width;
  pen.globalCompositeOperation = "destination-in";
  pen.beginPath();
  pen.moveTo(end, height);
  for (let y = 0; y <= height; y += 2)
    pen.lineTo((parting(y / px) + WIDE / 2) * px + away, height - y);
  pen.lineTo(end, 0);
  pen.fill();
}

async function shoot(shot: Shot) {
  const { theme, width, height, at = FALL_S, go = 0, finer = 1 } = shot;
  const [ledges, through, pile] = await Promise.all([
    read(shot.ledges),
    read(shot.through),
    read(shot.pile),
  ]);
  const canvas = document.createElement("canvas");
  const scene = new CoinsScene(canvas, { ledges, through, pile, go }, theme, {
    soft: true,
  });
  scene.size(width, height, finer);
  await scene.ready();
  scene.draw(at);
  const flat = document.createElement("canvas");
  Object.assign(flat, { width, height });
  const pen = flat.getContext("2d")!;
  pen.imageSmoothingQuality = "high";
  pen.drawImage(canvas, 0, 0, width, height);
  const { triangles, calls } = scene.renderer.info.render;
  scene.end();
  if (shot.side) cut(pen, shot.side);
  return { url: flat.toDataURL("image/png"), triangles, calls };
}

Object.assign(window, { shoot });
