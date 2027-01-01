/**
 * The map's colours and its drawn signs, both from the page's own tokens: the
 * names below are set in map-page.module.css, for the dark and the light. WebGL
 * reads plain numbers only, so each is painted once on a pixel and read back.
 */
export const COLOURS = [
  "sea",
  "deep",
  "land",
  "home",
  "ground",
  "line",
  "border",
  "green",
  "water",
  "road",
  "road-case",
  "build",
  "ink",
  "ink-2",
  "halo",
  "glass",
  "rim",
  "leads",
  "customers",
  "ads",
  "others",
  "quiet",
  "market",
  "on-tone",
  "glow",
] as const;
export type Colour = (typeof COLOURS)[number];
export type Look = Readonly<Record<Colour, string>>;

export function lookOf(host: HTMLElement): Look {
  const probe = document.createElement("i");
  probe.style.cssText = "position:absolute;visibility:hidden;width:0;height:0";
  host.appendChild(probe);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const pen = canvas.getContext("2d", { willReadFrequently: true });
  const found = {} as Record<Colour, string>;
  for (const name of COLOURS) {
    probe.style.color = `var(--map-${name})`;
    if (pen) {
      pen.clearRect(0, 0, 1, 1);
      pen.fillStyle = getComputedStyle(probe).color;
      pen.fillRect(0, 0, 1, 1);
    }
    const [r, g, b, a] = pen?.getImageData(0, 0, 1, 1).data ?? [0, 0, 0, 255];
    found[name] = `rgba(${r},${g},${b},${(a / 255).toFixed(3)})`;
  }
  probe.remove();
  return found;
}

const clear = (colour: string, alpha: number) =>
  colour.replace(/,[\d.]+\)$/, `,${alpha})`);

function sheet(width: number, height: number, scale: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const pen = canvas.getContext("2d", { willReadFrequently: true })!;
  pen.scale(scale, scale);
  return { canvas, pen };
}
const taken = (canvas: HTMLCanvasElement, pen: CanvasRenderingContext2D) =>
  pen.getImageData(0, 0, canvas.width, canvas.height);

/** A coin of thick glass with the colour of what it counts inside it. */
export const COIN = 64;
export function coin(look: Look, tone: string, scale: number): ImageData {
  const { canvas, pen } = sheet(COIN, COIN, scale);
  const middle = COIN / 2;
  const radius = 24;
  pen.shadowColor = clear(look.deep, 0.55);
  pen.shadowBlur = 7 * scale;
  pen.shadowOffsetY = 3 * scale;
  const body = pen.createLinearGradient(0, middle - radius, 0, middle + radius);
  body.addColorStop(0, clear(tone, 0.98));
  body.addColorStop(1, clear(tone, 0.84));
  pen.fillStyle = body;
  pen.beginPath();
  pen.arc(middle, middle, radius, 0, 2 * Math.PI);
  pen.fill();
  pen.shadowColor = "transparent";
  const shine = pen.createRadialGradient(
    middle,
    middle - radius,
    2,
    middle,
    middle - radius,
    radius * 1.7,
  );
  shine.addColorStop(0, "rgba(255,255,255,0.42)");
  shine.addColorStop(0.6, "rgba(255,255,255,0.06)");
  shine.addColorStop(1, "rgba(255,255,255,0)");
  pen.fillStyle = shine;
  pen.fill();
  const rim = pen.createLinearGradient(0, middle - radius, 0, middle + radius);
  rim.addColorStop(0, "rgba(255,255,255,0.85)");
  rim.addColorStop(0.5, "rgba(255,255,255,0.18)");
  rim.addColorStop(1, "rgba(255,255,255,0.4)");
  pen.strokeStyle = rim;
  pen.lineWidth = 1.4;
  pen.beginPath();
  pen.arc(middle, middle, radius - 0.7, 0, 2 * Math.PI);
  pen.stroke();
  return taken(canvas, pen);
}

/** A price tag that stretches with its words; it hangs under the place, so a
 *  pillar can rise from it. */
export const TAG = { width: 44, height: 38, stem: 8, side: 14 } as const;
export function tag(
  look: Look,
  tone: string,
  scale: number,
  strong: boolean,
): ImageData {
  const { canvas, pen } = sheet(TAG.width, TAG.height, scale);
  const box = {
    x: 3,
    y: TAG.stem + 1,
    w: TAG.width - 6,
    h: TAG.height - TAG.stem - 4,
  };
  const middle = TAG.width / 2;
  pen.shadowColor = clear(look.deep, 0.5);
  pen.shadowBlur = 5 * scale;
  pen.shadowOffsetY = 2 * scale;
  pen.fillStyle = strong ? tone : look.glass;
  pen.beginPath();
  pen.roundRect(box.x, box.y, box.w, box.h, box.h / 2);
  pen.moveTo(middle - 5, box.y + 1);
  pen.lineTo(middle, 2);
  pen.lineTo(middle + 5, box.y + 1);
  pen.closePath();
  pen.fill();
  pen.shadowColor = "transparent";
  pen.strokeStyle = strong ? "rgba(255,255,255,0.5)" : tone;
  pen.lineWidth = 1.5;
  pen.beginPath();
  pen.roundRect(
    box.x + 0.75,
    box.y + 0.75,
    box.w - 1.5,
    box.h - 1.5,
    box.h / 2,
  );
  pen.stroke();
  return taken(canvas, pen);
}

/** Your own place: a house on a disc. */
export function house(look: Look, scale: number): ImageData {
  const { canvas, pen } = sheet(COIN, COIN, scale);
  pen.drawImage(imageOf(coin(look, look.leads, scale)), 0, 0, COIN, COIN);
  pen.translate(COIN / 2 - 12, COIN / 2 - 12.5);
  pen.strokeStyle = look["on-tone"];
  pen.lineWidth = 2.2;
  pen.lineJoin = "round";
  pen.lineCap = "round";
  pen.stroke(
    new Path2D(
      "M3 10.5 12 3l9 7.5V20a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 20Z M9.5 21.5V14h5v7.5",
    ),
  );
  return taken(canvas, pen);
}
function imageOf(data: ImageData): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = data.width;
  canvas.height = data.height;
  canvas.getContext("2d")!.putImageData(data, 0, 0);
  return canvas;
}
