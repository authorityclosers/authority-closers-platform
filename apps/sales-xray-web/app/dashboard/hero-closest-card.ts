/**
 * One person's card, painted: the same picture lies flat on the page and on the
 * 3D slab, so the two can't differ. Long names and big text get smaller only
 * until everything fits; nothing overlaps.
 */
import { initialsOf } from "../organisation/family";
import type { ClosePerson } from "./hero-closest-rule";
import type { HeroTheme } from "./hero-types";

export type Ink = [r: number, g: number, b: number];

export type CardInks = {
  ink: Ink;
  dim: Ink;
  good: Ink;
  action: Ink;
  calls: Ink;
  font: string;
  /** The person's text size against the usual one: 1.3 is 130 %. */
  text: number;
};

const BLACK: Ink = [0, 0, 0];
const WHITE: Ink = [255, 255, 255];

const mix = (a: Ink, b: Ink, share: number): Ink =>
  a.map((value, n) => value * share + b[n] * (1 - share)) as Ink;
const css = ([r, g, b]: Ink, alpha = 1) =>
  `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha})`;

/** The page's own colours and letters, as they are now. */
export function cardInks(at: Element): CardInks {
  const probe = document.createElement("i");
  probe.style.cssText = "position:absolute;visibility:hidden;width:1rem";
  at.append(probe);
  const paint = document.createElement("canvas").getContext("2d");
  const read = (token: string): Ink => {
    probe.style.color = `var(${token})`;
    const colour = getComputedStyle(probe).color;
    const plain = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)/.exec(colour);
    if (plain) return [Number(plain[1]), Number(plain[2]), Number(plain[3])];
    if (!paint) return [128, 128, 128];
    paint.fillStyle = colour;
    paint.fillRect(0, 0, 1, 1);
    const [r, g, b] = paint.getImageData(0, 0, 1, 1).data;
    return [r, g, b];
  };
  const inks: CardInks = {
    ink: read("--sx-ink"),
    dim: read("--sx-ink-3"),
    good: read("--sx-tone-good"),
    action: read("--sx-tone-action"),
    calls: read("--sx-tone-calls"),
    font: getComputedStyle(at).fontFamily || "sans-serif",
    text: Math.min(1.5, Math.max(1, (probe.offsetWidth || 16) / 16)),
  };
  probe.remove();
  return inks;
}

export type Measure = (text: string, size: number, weight: number) => number;

/** The words in lines no wider than `room`; a word that is wider alone breaks. */
export function wrap(
  text: string,
  room: number,
  widthOf: (text: string) => number,
): string[] {
  const lines: string[] = [];
  let line = "";
  for (let word of text.split(" ").filter(Boolean)) {
    if (line && widthOf(`${line} ${word}`) <= room) {
      line = `${line} ${word}`;
      continue;
    }
    if (line) lines.push(line);
    while (widthOf(word) > room && word.length > 1) {
      let cut = word.length - 1;
      while (cut > 1 && widthOf(word.slice(0, cut)) > room) cut -= 1;
      lines.push(word.slice(0, cut));
      word = word.slice(cut);
    }
    line = word;
  }
  if (line) lines.push(line);
  return lines;
}

/** On one line; what doesn't fit is said to be missing. */
function oneLine(
  text: string,
  room: number,
  widthOf: (text: string) => number,
): string {
  if (widthOf(text) <= room) return text;
  let kept = text;
  while (kept && widthOf(`${kept}…`) > room) kept = kept.slice(0, -1);
  return `${kept.trimEnd()}…`;
}

/** At most so many lines; the last one says that more follows. */
function atMost(
  lines: string[],
  most: number,
  room: number,
  widthOf: (text: string) => number,
): string[] {
  if (lines.length <= most) return lines;
  const rest = lines.slice(most - 1).join(" ");
  return [...lines.slice(0, most - 1), oneLine(rest, room, widthOf)];
}

type Line = {
  text: string;
  size: number;
  weight: number;
  /** Its foot, from the card's top. */
  y: number;
};
export type CardPlan = {
  pad: number;
  name: Line[];
  about: Line[];
  waits: Line[];
  when: Line;
  face: { size: number; y: number };
  seller: Line | null;
};

/** Where every word stands on a card of w × h. */
export function planCard(
  person: ClosePerson,
  w: number,
  h: number,
  text: number,
  measure: Measure,
): CardPlan {
  const pad = w * 0.078;
  const room = w - 2 * pad;
  for (let shrink = 1; ; shrink -= 0.05) {
    const last = shrink < 0.56;
    const base = (w / 224) * text * shrink;
    const lines = (
      words: string,
      size: number,
      weight: number,
      most: number,
    ) => {
      const widthOf = (some: string) => measure(some, size, weight);
      const all = wrap(words, room, widthOf);
      return { all: atMost(all, most, room, widthOf), over: all.length > most };
    };
    // A name's own words stay whole: it gets smaller before one breaks.
    let big = 28 * base;
    const longest = Math.max(
      ...person.name.split(" ").map((word) => measure(word, big, 800)),
    );
    if (longest > room) big = Math.max(17 * base, (big * room) / longest);
    const name = lines(person.name, big, 800, 3);
    const about = lines(person.about, 12.5 * base, 650, 2);
    const waits = lines(person.waits, 17.5 * base, 800, 3);
    const when = 13 * base;
    const face = 24 * base;
    const top =
      pad +
      big * 0.9 +
      (name.all.length - 1) * big * 1.08 +
      (about.all.length
        ? big * 0.3 + about.all.length * 12.5 * base * 1.35
        : 0);
    const foot = person.seller ? face + 13 * base : 0;
    const whenAt = h - pad - foot - when * 0.25;
    const waitsAt =
      whenAt - when * 1.65 - (waits.all.length - 1) * 17.5 * base * 1.2;
    const fits = top + 10 * base < waitsAt - 17.5 * base;
    if ((fits && !name.over && !waits.over) || last) {
      const nameAt = pad + big * 0.86;
      const aboutAt =
        nameAt + (name.all.length - 1) * big * 1.08 + big * 0.3 + 14 * base;
      return {
        pad,
        name: name.all.map((words, n) => ({
          text: words,
          size: big,
          weight: 800,
          y: nameAt + n * big * 1.08,
        })),
        about: about.all.map((words, n) => ({
          text: words,
          size: 12.5 * base,
          weight: 650,
          y: aboutAt + n * 12.5 * base * 1.35,
        })),
        waits: waits.all.map((words, n) => ({
          text: words,
          size: 17.5 * base,
          weight: 800,
          y: waitsAt + n * 17.5 * base * 1.2,
        })),
        when: { text: person.when, size: when, weight: 700, y: whenAt },
        face: { size: face, y: h - pad - face / 2 },
        seller: person.seller
          ? {
              text: oneLine(
                person.seller.name,
                room - face - 9 * base,
                (some) => measure(some, 12.5 * base, 650),
              ),
              size: 12.5 * base,
              weight: 650,
              y: h - pad - face / 2 + 4.4 * base,
            }
          : null,
      };
    }
  }
}

/** The card as a picture. `lit`: it stands in front. `rim`: with its edge, for
 *  the flat card; the 3D slab has a real one. */
export function paintCard(
  person: ClosePerson,
  size: { w: number; h: number },
  options: { lit: boolean; rim: boolean; theme: HeroTheme; inks: CardInks },
  into: HTMLCanvasElement = document.createElement("canvas"),
): HTMLCanvasElement {
  const { lit, rim, theme, inks } = options;
  const { w, h } = size;
  const sharp = Math.min(3, Math.max(2, window.devicePixelRatio || 1));
  into.width = Math.round(w * sharp);
  into.height = Math.round(h * sharp);
  const g = into.getContext("2d");
  if (!g) return into;
  g.scale(into.width / w, into.height / h);
  const dark = theme === "dark";
  const { good, ink, dim } = inks;
  const round = w * 0.105;
  const box = (inset: number) => {
    g.beginPath();
    if (g.roundRect)
      g.roundRect(inset, inset, w - 2 * inset, h - 2 * inset, round - inset);
    else g.rect(inset, inset, w - 2 * inset, h - 2 * inset);
  };
  g.save();
  box(0.5);
  g.clip();
  const ground = g.createLinearGradient(0, 0, w * 0.5, h);
  const deep = (share: number, lift = 0) =>
    css(mix(WHITE, mix(good, BLACK, share), lift));
  if (dark) {
    ground.addColorStop(0, lit ? deep(0.31) : deep(0.1, 0.085));
    ground.addColorStop(0.42, lit ? deep(0.15) : deep(0.05, 0.035));
    ground.addColorStop(1, deep(0.025, 0.005));
  } else {
    ground.addColorStop(0, css(WHITE));
    ground.addColorStop(0.6, css(mix(good, WHITE, lit ? 0.06 : 0.02)));
    ground.addColorStop(1, css(mix(good, WHITE, lit ? 0.2 : 0.09)));
  }
  g.fillStyle = ground;
  g.fillRect(0, 0, w, h);
  const glow = g.createRadialGradient(
    w * 0.85,
    h * 1.02,
    0,
    w * 0.85,
    h * 1.02,
    w * 0.95,
  );
  glow.addColorStop(0, css(good, lit ? (dark ? 0.4 : 0.2) : 0.1));
  glow.addColorStop(1, css(good, 0));
  g.fillStyle = glow;
  g.fillRect(0, 0, w, h);

  const measure: Measure = (some, px, weight) => {
    g.font = `${weight} ${px}px ${inks.font}`;
    return g.measureText(some).width * (weight === 800 ? 0.975 : 1);
  };
  const plan = planCard(person, w, h, inks.text, measure);
  const say = (line: Line, colour: Ink, x = plan.pad) => {
    g.font = `${line.weight} ${line.size}px ${inks.font}`;
    if ("letterSpacing" in g)
      g.letterSpacing = line.weight === 800 ? `${-0.02 * line.size}px` : "0px";
    g.fillStyle = css(colour);
    g.fillText(line.text, x, line.y);
  };
  g.textBaseline = "alphabetic";
  plan.name.forEach((line) => say(line, ink));
  plan.about.forEach((line) => say(line, dim));
  plan.waits.forEach((line) => say(line, lit ? good : ink));
  say(plan.when, person.alert ? inks.action : dim);
  if (person.seller && plan.seller) {
    const { size: face, y } = plan.face;
    const x = plan.pad + face / 2;
    g.fillStyle = css(inks.calls, dark ? 0.24 : 0.16);
    g.beginPath();
    g.arc(x, y, face / 2, 0, Math.PI * 2);
    g.fill();
    g.textAlign = "center";
    const letters = {
      text: initialsOf(person.seller.name),
      size: face * 0.4,
      weight: 800,
      y: y + face * 0.145,
    };
    say(letters, inks.calls, x);
    g.textAlign = "left";
    say(plan.seller, dim, plan.pad + face + 8 * (plan.seller.size / 12.5));
  }
  g.restore();
  if (rim) {
    const edge = lit ? 2 : 1;
    box(edge / 2);
    g.lineWidth = edge;
    g.strokeStyle = lit
      ? css(good, dark ? 0.75 : 0.6)
      : css(dark ? WHITE : ink, dark ? 0.16 : 0.12);
    g.stroke();
  }
  return into;
}
