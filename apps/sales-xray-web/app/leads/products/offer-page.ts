/**
 * An offer as one clean page, and that page as a PDF. The page is drawn here, in
 * the browser, for the reason the name is (name-draw.ts): its letters join right
 * in every script. The PDF holds that drawing whole, with the payment link to
 * tap over it; its words can't be selected.
 */

import { rupees } from "../money/money-words";
import { fontOf, fontsReady, type FontName, type Size } from "./name-draw";
import { dayIn, saidIn, titleOf, type Tongue } from "./offer-words";
import type { OfferMade } from "./products-client";

/** A4 at 200 dots an inch. */
export const PAGE: Size = { width: 1654, height: 2339 };
const EDGE = 140;
const INK = "#1d1d1f";
const SOFT = "#5f6066";
const LINE = "#e3e3e6";

/** A place on the page that opens something, in the page's own pixels. */
export type Tap = { url: string; x: number; y: number; w: number; h: number };

/** Words in lines no wider than this; a word longer than a line is parted
 *  between letters, never through one. */
export function wrap(
  wide: (text: string) => number,
  text: string,
  most: number,
): string[] {
  const lines: string[] = [];
  for (const row of text.split("\n")) {
    let line = "";
    for (const word of row.split(/\s+/).filter(Boolean)) {
      const longer = line ? `${line} ${word}` : word;
      if (wide(longer) <= most) {
        line = longer;
        continue;
      }
      if (line) lines.push(line);
      line = word;
      while (wide(line) > most) {
        const letters = [
          ...new Intl.Segmenter("hi", { granularity: "grapheme" }).segment(
            line,
          ),
        ].map((one) => one.segment);
        let many = letters.length - 1;
        while (many > 1 && wide(letters.slice(0, many).join("")) > most)
          many -= 1;
        if (many < 1 || letters.length < 2) break;
        lines.push(letters.slice(0, many).join(""));
        line = letters.slice(many).join("");
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

type What = {
  offer: OfferMade;
  tongue: Tongue;
  /** Payment may be spoken of here. */
  pays: boolean;
  picture: (CanvasImageSource & Size) | null;
};

/** Draws it at one size of letters; how low it came. */
function set(
  context: CanvasRenderingContext2D,
  { offer, tongue, pays, picture }: What,
  scale: number,
): { bottom: number; taps: Tap[] } {
  const said = saidIn(tongue);
  const day = (one: string) => dayIn(one, tongue);
  const taps: Tap[] = [];
  const inner = PAGE.width - EDGE * 2;
  let y = EDGE;
  const write = (
    text: string,
    size: number,
    {
      font = "plain",
      colour = INK,
      x = EDGE,
      most = inner,
      after = 0,
      height = 1.36,
      right = false,
    }: {
      font?: FontName;
      colour?: string;
      x?: number;
      most?: number;
      after?: number;
      height?: number;
      right?: boolean;
    } = {},
  ) => {
    const px = size * scale;
    context.font = fontOf(font, px);
    context.fillStyle = colour;
    context.textBaseline = "alphabetic";
    context.textAlign = right ? "right" : "left";
    for (const line of wrap(
      (one) => context.measureText(one).width,
      text,
      most,
    )) {
      y += px * height;
      context.fillText(line, right ? x + most : x, y - px * 0.3);
    }
    y += after * scale;
  };
  const rule = (gap: number) => {
    y += gap * scale;
    context.fillStyle = LINE;
    context.fillRect(EDGE, y, inner, 2);
    y += gap * scale;
  };

  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, PAGE.width, PAGE.height);
  if (offer.company) write(offer.company, 40, { colour: SOFT, after: 26 });
  write(said.forBuyer(offer.buyer), 76, { font: "strong", height: 1.2 });
  y += 64 * scale;

  // The picture with their name on one side, what it is on the other.
  const top = y;
  let beside = EDGE;
  let under = top;
  if (picture) {
    const part = Math.min(
      (inner * 0.42) / picture.width,
      (760 * scale) / picture.height,
    );
    const wide = picture.width * part;
    const high = picture.height * part;
    context.drawImage(picture, EDGE, top, wide, high);
    beside = EDGE + wide + 70;
    under = top + high;
  }
  const most = PAGE.width - EDGE - beside;
  write(titleOf(offer), 54, { x: beside, most, after: 12 });
  if (offer.includes)
    write(offer.includes, 38, { x: beside, most, colour: SOFT, after: 28 });
  write(`${offer.pieces.toLocaleString("en-IN")} × ${rupees(offer.each)}`, 42, {
    x: beside,
    most,
    colour: SOFT,
  });
  write(rupees(offer.total), 104, {
    x: beside,
    most,
    font: "strong",
    height: 1.2,
  });
  y = Math.max(y, under);

  const row = (label: string, value: string) => {
    const from = y;
    write(label, 40, { colour: SOFT, most: inner * 0.5 });
    const left = y;
    y = from;
    write(value, 44, { x: EDGE + inner * 0.5, most: inner * 0.5, right: true });
    y = Math.max(y, left) + 14 * scale;
  };
  rule(56);
  if (pays && offer.first) {
    row(said.now, rupees(offer.first));
    row(said.later, rupees(offer.total - offer.first));
  }
  if (offer.delivery) row(said.deliveryLabel, day(offer.delivery));
  if (offer.last_order && offer.last_order !== offer.until)
    row(said.closeLabel, day(offer.last_order));

  const now = rupees(offer.first ?? offer.total);
  if (pays && offer.pay_url) {
    y += 40 * scale;
    const high = 128 * scale;
    context.font = fontOf("plain", 48 * scale);
    const words = said.payButton(now);
    const wide = context.measureText(words).width + 130 * scale;
    context.fillStyle = INK;
    context.beginPath();
    context.roundRect(EDGE, y, wide, high, high / 2);
    context.fill();
    context.fillStyle = "#ffffff";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(words, EDGE + wide / 2, y + high * 0.52);
    taps.push({ url: offer.pay_url, x: EDGE, y, w: wide, h: high });
    y += high + 18 * scale;
    // Printed, it can still be typed.
    const from = y;
    write(offer.pay_url, 34, { colour: SOFT });
    taps.push({ url: offer.pay_url, x: EDGE, y: from, w: inner, h: y - from });
  } else if (pays && offer.upi && offer.payee) {
    y += 40 * scale;
    write(said.payTo(now, offer.upi, offer.payee), 44);
  }
  rule(48);
  write(said.until(day(offer.until)), 46);
  return { bottom: y, taps };
}

/** The page, its letters as large as the words leave room for: nothing is ever
 *  cut at its foot. */
export async function drawOffer(
  canvas: HTMLCanvasElement,
  what: What,
): Promise<Tap[]> {
  const { offer, tongue } = what;
  const said = saidIn(tongue);
  await fontsReady(
    ["plain", "strong"],
    [
      offer.company,
      offer.buyer,
      titleOf(offer),
      offer.includes,
      said.until(dayIn(offer.until, tongue)),
      said.forBuyer(""),
      said.payButton("₹0123456789,"),
      said.now + said.later + said.deliveryLabel + said.closeLabel,
      "Aa×",
    ].join(" "),
  );
  canvas.width = PAGE.width;
  canvas.height = PAGE.height;
  const context = canvas.getContext("2d");
  if (!context) return [];
  let scale = 1;
  for (;;) {
    const { bottom, taps } = set(context, what, scale);
    if (bottom <= PAGE.height - EDGE || scale < 0.45) return taps;
    scale *= 0.92;
  }
}

const ascii = (text: string) =>
  new TextEncoder().encode(text.replace(/[^\x20-\x7e\n]/g, "?"));
const hex = (text: string) =>
  [...`\ufeff${text}`]
    .flatMap((one) => one.split(""))
    .map((one) => one.charCodeAt(0).toString(16).padStart(4, "0"))
    .join("")
    .toUpperCase();

/** One picture as a one-page A4 PDF, its links to tap where they were drawn. */
export function pdfOf(
  jpeg: Uint8Array,
  size: Size,
  taps: readonly Tap[],
  title: string,
): Uint8Array<ArrayBuffer> {
  const [wide, high] = [595.28, 841.89];
  const [across, up] = [wide / size.width, high / size.height];
  const parts: Uint8Array[] = [];
  const starts: number[] = [];
  let length = 0;
  const put = (part: Uint8Array | string) => {
    const bytes = typeof part === "string" ? ascii(part) : part;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (id: number, body: string, stream?: Uint8Array) => {
    starts[id] = length;
    put(`${id} 0 obj\n${body}\n`);
    if (stream) {
      put("stream\n");
      put(stream);
      put("\nendstream\n");
    }
    put("endobj\n");
  };
  const draw = ascii(`q ${wide} 0 0 ${high} 0 0 cm /P Do Q`);
  const n = (value: number) => value.toFixed(2);
  put("%PDF-1.4\n");
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  object(
    3,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wide} ${high}] /Contents 4 0 R /Resources << /XObject << /P 5 0 R >> >> /Annots [${taps.map((_, at) => `${7 + at} 0 R`).join(" ")}] >>`,
  );
  object(4, `<< /Length ${draw.length} >>`, draw);
  object(
    5,
    `<< /Type /XObject /Subtype /Image /Width ${size.width} /Height ${size.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`,
    jpeg,
  );
  object(6, `<< /Title <${hex(title)}> >>`);
  taps.forEach((tap, at) =>
    object(
      7 + at,
      `<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [${n(tap.x * across)} ${n(high - (tap.y + tap.h) * up)} ${n((tap.x + tap.w) * across)} ${n(high - tap.y * up)}] /A << /S /URI /URI (${encodeURI(tap.url).replace(/[()\\]/g, (one) => `\\${one}`)}) >> >>`,
    ),
  );
  const table = length;
  const count = 7 + taps.length;
  put(
    `xref\n0 ${count}\n0000000000 65535 f \n${Array.from({ length: count - 1 }, (_, at) => `${String(starts[at + 1]).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${count} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${table}\n%%EOF\n`,
  );
  const all = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/** What it is called on the buyer's phone: the product, never the buyer. */
export const fileName = (offer: Pick<OfferMade, "product">) =>
  `Offer ${offer.product.replace(/[\\/:*?"<>|\s]+/g, " ").trim()}`.slice(
    0,
    80,
  ) + ".pdf";
