/** What the model world can show. Plain data: no three.js here, so a screen
    may import it without loading the scene. */

export const TRADES = [
  "property",
  "coaching",
  "insurance",
  "loans",
  "solar",
  "software",
  "marketing",
  "clinic",
  "factory",
] as const;
export type Trade = (typeof TRADES)[number];
/** "Something else": a shop on plain stone. */
export type World = Trade | "neutral";
export const WORLDS: readonly World[] = [...TRADES, "neutral"];

/** How far the model has grown. Each step keeps what the ones before built. */
export const STAGES = ["nothing", "chosen", "price", "path", "ready"] as const;
export type Stage = (typeof STAGES)[number];

export type Theme = "dark" | "light";

const PICTURES = "/welcome/model";
/** Raise it when the pictures are made again: phones keep the old ones. */
const PICTURES_VERSION = 1;

const picture = (name: string) =>
  `${PICTURES}/${name}.webp?v=${PICTURES_VERSION}`;

/** The small picture of a trade for its button. */
export const tilePicture = (trade: Trade) => picture(`tile-${trade}`);

/** The still of a stage. The path, the flag's stone and the people are in the
    finished one, so a slow phone loads three pictures in one sign-up. */
export function stillPicture(world: World, stage: Stage, theme: Theme): string {
  if (stage === "nothing") return picture(`empty-${theme}`);
  const done = stage === "path" || stage === "ready";
  return picture(`${world}-${done ? "ready" : "chosen"}-${theme}`);
}

/** The price plate and the flag, laid over a still where they stand. */
export const overlayPicture = (piece: "plate" | "flag", theme: Theme) =>
  picture(`${piece}-${theme}`);
