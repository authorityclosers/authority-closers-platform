/** Words on the model's boards: the price that was typed, the company's name.
    One drawing for the live scene and for the words laid over a still. */

export type Letters = Readonly<{ lines: readonly string[]; size: number }>;

/**
 * The biggest size at which the words fit the board: one line, or two when
 * that lets a long name stand bigger. Nothing is ever cut off.
 */
export function fitLetters(
  text: string,
  width: number,
  height: number,
  measure: (line: string, size: number) => number,
): Letters {
  // A no-break space holds an amount and its unit together.
  const words = text
    .trim()
    .split(/[ \n\t]+/)
    .filter(Boolean);
  const sizeOf = (lines: readonly string[]) => {
    const tallest = (height * 0.74) / (lines.length * 1.12);
    const widest = Math.max(...lines.map((line) => measure(line, 100) || 1));
    return Math.floor(Math.min(tallest, (width * 0.9 * 100) / widest));
  };
  let best: Letters = { lines: [words.join(" ")], size: 0 };
  best = { lines: best.lines, size: sizeOf(best.lines) };
  for (let cut = 1; cut < words.length; cut++) {
    const lines = [words.slice(0, cut).join(" "), words.slice(cut).join(" ")];
    const size = sizeOf(lines);
    if (size > best.size * 1.1) best = { lines, size };
  }
  return best;
}

/** Writes the words in the middle of the canvas. */
export function drawLetters(
  canvas: HTMLCanvasElement,
  text: string,
  font: string,
  colour: string,
): void {
  const c = canvas.getContext("2d");
  if (!c) return;
  const { width, height } = canvas;
  c.clearRect(0, 0, width, height);
  const face = (size: number) => `800 ${size}px ${font}`;
  const { lines, size } = fitLetters(text, width, height, (line, at) => {
    c.font = face(at);
    return c.measureText(line).width;
  });
  c.font = face(size);
  c.fillStyle = colour;
  c.textAlign = "center";
  c.textBaseline = "middle";
  const step = size * 1.12;
  lines.forEach((line, i) =>
    c.fillText(
      line,
      width / 2,
      height / 2 + (i - (lines.length - 1) / 2) * step + size * 0.04,
    ),
  );
}

/** Canvas size for a board, in drawing dots for one unit of the scene. */
export const LETTER_SCALE = 200;
export const NAME_COLOUR = "#ffe9bd";
export const PRICE_COLOUR = "#ffffff";
