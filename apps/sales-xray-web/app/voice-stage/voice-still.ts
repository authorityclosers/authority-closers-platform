/*
 * The same pictures as a still, for a device without a graphics chip to
 * draw on. One pass over the grains on a plain canvas.
 */
import type { VoicePalette } from "./voice-field";
import { GRAIN } from "./voice-shapes";

export type VoicePicture = "voice" | "voices" | "moments" | "page";

/** Where one grain rests in a picture. */
export function restingPlace(
  grains: Float32Array,
  at: number,
  picture: VoicePicture,
  height: number,
  width: number,
): [number, number] {
  if (picture === "page") return [grains[at + 8], grains[at + 9]];
  if (picture === "moments") {
    const r = grains[at + 6];
    const z = grains[at + 12] * 2 - 1;
    const ring = Math.sqrt(Math.max(0, 1 - z * z));
    return [
      grains[at + 4] + ring * Math.cos(grains[at + 13] * Math.PI * 2) * r,
      grains[at + 5] + z * r,
    ];
  }
  const x = grains[at];
  const strand = grains[at + 2];
  const part = x / width;
  const weave =
    Math.sin(part * 11 + strand * 5.4) * 0.58 +
    Math.sin(part * 23 - strand * 7.4) * 0.27;
  if (picture === "voices") {
    const side = strand < 0 ? -1 : 1;
    const own = strand * 2 - side;
    const row = grains[at + 3] ? own : own * 0.5 + weave * 0.62;
    return [x, height * (0.5 + side * 0.23 + grains[at + 16] * 0.19 * row)];
  }
  const wide = grains[at + 3] ? strand : strand * 0.5 + weave * 0.62;
  return [x, height / 2 + grains[at + 1] * height * 0.34 * wide];
}

export function drawStill(
  canvas: HTMLCanvasElement,
  grains: Float32Array,
  picture: VoicePicture,
  palette: VoicePalette,
  width: number,
  height: number,
  ratio: number,
  quiet: boolean,
) {
  const pen = canvas.getContext("2d");
  if (!pen) return;
  canvas.width = Math.max(1, Math.round(width * ratio));
  canvas.height = Math.max(1, Math.round(height * ratio));
  pen.setTransform(ratio, 0, 0, ratio, 0, 0);
  pen.clearRect(0, 0, width, height);
  const css = palette.tones.map(
    ([r, g, b]) =>
      `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`,
  );
  for (let at = 0; at < grains.length; at += GRAIN) {
    if (grains[at + 3] === 2) continue;
    const [x, y] = restingPlace(grains, at, picture, height, width);
    const tone =
      picture === "page"
        ? grains[at + 11]
        : picture === "moments"
          ? grains[at + 7]
          : quiet
            ? 4
            : picture === "voices"
              ? grains[at + 2] < 0
                ? 2
                : 0
              : Math.min(3, Math.floor((grains[at] / width) * 4));
    pen.fillStyle = css[tone] ?? css[4];
    pen.globalAlpha = quiet ? 0.4 : 0.7;
    pen.fillRect(x - 0.8, y - 0.8, 1.6, 1.6);
  }
}
