/**
 * A buyer's name, or logo, drawn on a picture of the product. Drawn here, in the
 * browser: it joins the letters of every script by itself (श्री, क्ष, मित्र), the
 * fonts are the app's own, and the picture follows the typing. Places are parts
 * of ten thousand of the picture, sizes of letters parts of its height
 * (lead_desk/products/cover.py).
 */

export const WHOLE = 10_000;
/** The picture that leaves is looked at, never printed from. */
export const PREVIEW_SIDE = 800;

/** From the left, from the top, how wide, how high. */
export type Box = [number, number, number, number];
export type FontName = "plain" | "book" | "strong";
export type Align = "left" | "center" | "right";
export type Style = { font: FontName; colour: string; align: Align };
export type FixedLine = Style & { text: string; box: Box };
export type CoverParts = Style & {
  picture: string;
  label: string;
  on: boolean;
  box: Box;
  letters: number;
  big: number;
  small: number;
  logo: Box | null;
  lines: FixedLine[];
  safe: Box | null;
};
export type CoverPicture = CoverParts & { cover_id: string };

export const FONTS: Record<FontName, { weight: number; families: string[] }> = {
  book: {
    weight: 600,
    families: ["Newsreader Variable", "Noto Serif Devanagari Variable"],
  },
  plain: {
    weight: 600,
    families: ["Plus Jakarta Sans Variable", "Noto Sans Devanagari Variable"],
  },
  strong: {
    weight: 800,
    families: ["Bricolage Grotesque Variable", "Noto Sans Devanagari Variable"],
  },
};
export const fontOf = (name: FontName, size: number) =>
  `${FONTS[name].weight} ${size}px ${FONTS[name].families.map((one) => `"${one}"`).join(", ")}, sans-serif`;

/** The fonts are there before anything is measured with them. */
export async function fontsReady(names: readonly FontName[], text: string) {
  if (typeof document === "undefined" || !document.fonts?.load) return;
  await Promise.all(
    [...new Set(names)].map((name) =>
      document.fonts.load(fontOf(name, 40), text || "अ").catch(() => []),
    ),
  );
}

const MARK = /[\p{M}\u200c\u200d]/u;
const VIRAMA = "\u094d";

/** Letters as a person counts them: a joined one (क्ष, श्री) is one. */
export function letters(text: string): number {
  let count = 0;
  let joined = false;
  for (const one of text.normalize("NFC").trim()) {
    if (MARK.test(one)) {
      if (one === VIRAMA) joined = true;
      else if (one !== "\u200d") joined = false;
      continue;
    }
    if (!(joined && /\p{Script=Devanagari}/u.test(one))) count += 1;
    joined = false;
  }
  return count;
}

/** The first so many letters, never through the middle of a joined one. */
export function firstLetters(text: string, many: number): string {
  let end = "";
  let taken = "";
  for (const one of text.normalize("NFC")) {
    taken += one;
    if (letters(taken) > many) break;
    end = taken;
  }
  return end.replace(/[\u094d\u200c\u200d]+$/u, "").trimEnd();
}

export type Ink = { left: number; right: number; up: number; down: number };
/** How far the ink of a text reaches from where it is set, at 100 px. */
export type Measure = (font: FontName, text: string) => Ink;

export function measureOn(context: CanvasRenderingContext2D): Measure {
  return (font, text) => {
    context.font = fontOf(font, 100);
    context.textAlign = "left";
    context.textBaseline = "alphabetic";
    const ink = context.measureText(text);
    // The height of a line stays while it is typed, with or without a "g".
    const line = context.measureText(
      /\p{Script=Devanagari}/u.test(text) ? "श्रीकृ" : "Ag",
    );
    return {
      left: ink.actualBoundingBoxLeft,
      right: Math.max(ink.actualBoundingBoxRight, 1),
      up: Math.max(ink.actualBoundingBoxAscent, line.actualBoundingBoxAscent),
      down: Math.max(
        ink.actualBoundingBoxDescent,
        line.actualBoundingBoxDescent,
      ),
    };
  };
}

export type Size = { width: number; height: number };
export type Placed = { size: number; x: number; y: number };

const pixels = (box: Box, { width, height }: Size) => ({
  x: (box[0] * width) / WHOLE,
  y: (box[1] * height) / WHOLE,
  w: (box[2] * width) / WHOLE,
  h: (box[3] * height) / WHOLE,
});

/** The largest that stands whole in its place, no larger than `big`. */
export function place(
  ink: Ink,
  box: Box,
  align: Align,
  on: Size,
  big = Infinity,
): Placed {
  const { x, y, w, h } = pixels(box, on);
  const size = Math.min(
    big,
    (w * 100) / (ink.left + ink.right),
    (h * 100) / (ink.up + ink.down),
  );
  const part = size / 100;
  const wide = (ink.left + ink.right) * part;
  const room =
    align === "left" ? 0 : align === "right" ? w - wide : (w - wide) / 2;
  return {
    size,
    x: x + room + ink.left * part,
    y: y + (h - (ink.up + ink.down) * part) / 2 + ink.up * part,
  };
}

export type Fit = { placed: Placed | null; most: number };

/** Where the name stands and how large; `placed` null: too long, `most` letters
 *  of it would stand there. Never a letter cut. */
export function fitName(
  measure: Measure,
  text: string,
  cover: Pick<
    CoverParts,
    "font" | "align" | "box" | "letters" | "big" | "small"
  >,
  on: Size,
): Fit {
  const said = text.trim();
  const least = (cover.small * on.height) / WHOLE;
  const stands = (some: string): Placed | null => {
    const found = place(
      measure(cover.font, some),
      cover.box,
      cover.align,
      on,
      (cover.big * on.height) / WHOLE,
    );
    return found.size >= least ? found : null;
  };
  const many = letters(said);
  const whole = many <= cover.letters ? stands(said) : null;
  if (whole) return { placed: whole, most: cover.letters };
  let most = Math.min(many, cover.letters);
  while (most > 0 && !stands(firstLetters(said, most))) most -= 1;
  return { placed: null, most };
}

const SHORT: [RegExp, string][] = [
  [/\bprivate limited\b/gi, "Pvt. Ltd."],
  [/\blimited\b/gi, "Ltd."],
  [/\s+and\s+/gi, " & "],
  [/(?:प्रायव्हेट|प्राइवेट|प्रायवेट) लिमिटेड/g, "प्रा. लि."],
];
const LEGAL =
  /[\s,]*(?:\(?(?:pvt|private)\.?\)?\s*)?(?:ltd|limited|llp|inc)\.?$|[\s,]*(?:प्रा\.?\s*)?लि\.?$/i;
/** A short form never ends with one of these. */
const JOINER =
  /[\s,]+(?:and|of|the|for|&|व|और|आणि|एवं|का|की|के|चा|ची|चे|च्या|-|–|,)$/i;

/** Shorter ways to say the same name that do fit, the fullest first; offered,
 *  never put in by themselves. */
export function shorter(
  text: string,
  fits: (some: string) => boolean,
  most = 2,
): string[] {
  const said = text.trim().replace(/\s+/g, " ");
  const found: string[] = [];
  const take = (one: string) => {
    let clean = one.trim().replace(/[\s,;:]+$/, "");
    while (JOINER.test(clean)) clean = clean.replace(JOINER, "").trim();
    if (clean && clean !== said && !found.includes(clean) && fits(clean))
      found.push(clean);
  };
  const abbreviated = SHORT.reduce(
    (now, [from, to]) => now.replace(from, to),
    said,
  );
  const plain = said.replace(LEGAL, "");
  const before = said.split(/\s*[,(|]\s*/)[0];
  for (const one of [abbreviated, plain, before, before.replace(LEGAL, "")])
    take(one);
  const words = plain.split(" ");
  for (
    let count = words.length - 1;
    count > 0 && found.length < most;
    count -= 1
  )
    take(words.slice(0, count).join(" "));
  return found.slice(0, most);
}

/** What stands outside: of the picture, or of the safe area. */
export function outside(
  cover: Pick<CoverParts, "box" | "logo" | "lines" | "safe">,
) {
  const room = cover.safe ?? ([0, 0, WHOLE, WHOLE] as Box);
  return [cover.box, cover.logo, ...cover.lines.map((one) => one.box)].some(
    (one) =>
      one !== null &&
      (one[0] < room[0] ||
        one[1] < room[1] ||
        one[0] + one[2] > room[0] + room[2] ||
        one[1] + one[3] > room[1] + room[3]),
  );
}

type Corner = "top-right" | "top-left" | "bottom-right" | "bottom-left";
/** The corner where "Preview" hides least of what is written. */
export function quietCorner(boxes: readonly Box[], on: Size): Corner {
  const side = 0.26 * Math.min(on.width, on.height);
  const wide = (side * WHOLE) / on.width;
  const high = (side * WHOLE) / on.height;
  const corners: [Corner, number, number][] = [
    ["top-right", WHOLE - wide, 0],
    ["top-left", 0, 0],
    ["bottom-right", WHOLE - wide, WHOLE - high],
    ["bottom-left", 0, WHOLE - high],
  ];
  const hidden = (x: number, y: number) =>
    boxes.reduce(
      (sum, one) =>
        sum +
        Math.max(0, Math.min(one[0] + one[2], x + wide) - Math.max(one[0], x)) *
          Math.max(
            0,
            Math.min(one[1] + one[3], y + high) - Math.max(one[1], y),
          ),
      0,
    );
  let best = corners[0];
  for (const one of corners.slice(1))
    if (hidden(one[1], one[2]) < hidden(best[1], best[2])) best = one;
  return best[0];
}

function ribbon(context: CanvasRenderingContext2D, corner: Corner, on: Size) {
  const short = Math.min(on.width, on.height);
  // Close to its corner: a cover's own title stays readable.
  const size = short * 0.038;
  const away = short * 0.105;
  const right = corner.endsWith("right");
  const bottom = corner.startsWith("bottom");
  context.save();
  context.translate(
    right ? on.width - away : away,
    bottom ? on.height - away : away,
  );
  context.rotate(((right === bottom ? -1 : 1) * Math.PI) / 4);
  context.fillStyle = "rgba(20, 20, 22, 0.82)";
  context.fillRect(-short, -size * 0.95, short * 2, size * 1.9);
  context.fillStyle = "#ffffff";
  context.font = `700 ${size}px "Plus Jakarta Sans Variable", sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText("Preview", 0, size * 0.04);
  context.restore();
}

export type Drawn = { fit: Fit | null };

/** All of it: the picture, the lines that always stand, the name or the logo,
 *  and "Preview" over a corner. */
export function drawCover(
  canvas: HTMLCanvasElement,
  picture: CanvasImageSource & Size,
  cover: CoverParts,
  what: { text?: string; logo?: (CanvasImageSource & Size) | null },
): Drawn {
  const scale = Math.min(
    1,
    PREVIEW_SIDE / Math.max(picture.width, picture.height),
  );
  const on = {
    width: Math.round(picture.width * scale),
    height: Math.round(picture.height * scale),
  };
  if (canvas.width !== on.width || canvas.height !== on.height) {
    canvas.width = on.width;
    canvas.height = on.height;
  }
  const context = canvas.getContext("2d");
  if (!context) return { fit: null };
  context.drawImage(picture, 0, 0, on.width, on.height);
  const measure = measureOn(context);
  const write = (text: string, style: Style, at: Placed) => {
    context.font = fontOf(style.font, at.size);
    context.fillStyle = style.colour;
    context.textAlign = "left";
    context.textBaseline = "alphabetic";
    context.fillText(text, at.x, at.y);
  };
  for (const line of cover.lines) {
    const text = line.text.trim();
    if (text)
      write(
        text,
        line,
        place(measure(line.font, text), line.box, line.align, on),
      );
  }
  let fit: Fit | null = null;
  const text = what.text?.trim();
  if (what.logo) {
    const { x, y, w, h } = pixels(cover.logo ?? cover.box, on);
    const part = Math.min(w / what.logo.width, h / what.logo.height);
    const wide = what.logo.width * part;
    const high = what.logo.height * part;
    context.imageSmoothingQuality = "high";
    context.drawImage(
      what.logo,
      x + (w - wide) / 2,
      y + (h - high) / 2,
      wide,
      high,
    );
  } else if (text) {
    fit = fitName(measure, text, cover, on);
    if (fit.placed) write(text, cover, fit.placed);
  }
  ribbon(
    context,
    quietCorner(
      [
        what.logo ? (cover.logo ?? cover.box) : cover.box,
        ...cover.lines.map((one) => one.box),
      ],
      on,
    ),
    on,
  );
  return { fit };
}

export const jpegOf = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((done, fail) =>
    canvas.toBlob(
      (made) => (made ? done(made) : fail(new Error("No picture"))),
      "image/jpeg",
      0.86,
    ),
  );

export async function base64Of(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = "";
  for (let at = 0; at < bytes.length; at += 8192)
    text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(text);
}

/** A picture ready to be drawn; the server's own, or a file just chosen. */
export function loadPicture(url: string): Promise<HTMLImageElement> {
  return new Promise((done, fail) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => done(image);
    image.onerror = () => fail(new Error("No picture"));
    image.src = url;
  });
}

/** Light letters on a dark place, dark ones on a light place. */
export function readable(picture: CanvasImageSource & Size, box: Box): string {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 16;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return "#ffffff";
  const { x, y, w, h } = pixels(box, picture);
  context.drawImage(
    picture,
    x,
    y,
    Math.max(w, 1),
    Math.max(h, 1),
    0,
    0,
    16,
    16,
  );
  const { data } = context.getImageData(0, 0, 16, 16);
  let sum = 0;
  for (let at = 0; at < data.length; at += 4)
    sum += 0.299 * data[at] + 0.587 * data[at + 1] + 0.114 * data[at + 2];
  return sum / (data.length / 4) > 140 ? "#1d1d1f" : "#ffffff";
}
