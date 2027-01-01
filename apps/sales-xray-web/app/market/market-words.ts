/** Your market in words: prices, days and how one price stands to another. */
import type { Price, Rival, Source, Unit } from "./market-client";

const WHOLE = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

export const UNIT_WORDS: Record<Unit, string> = {
  once: "",
  month: "a month",
  year: "a year",
  sq_ft: "a sq ft",
  person: "a person",
  hour: "an hour",
  night: "a night",
};
/** The same, where a founder picks one. */
export const UNIT_PICK: Record<Unit, string> = {
  once: "In all",
  sq_ft: "A sq ft",
  month: "A month",
  year: "A year",
  person: "A person",
  hour: "An hour",
  night: "A night",
};

/** "₹1,450", "₹4.5 lakh": never rounded to another price. */
export function rupees(value: number): string {
  for (const [size, word] of [
    [10_000_000, "crore"],
    [100_000, "lakh"],
  ] as const)
    if (value >= size && (value * 100) % size === 0)
      return `₹${value / size} ${word}`;
  return `₹${WHOLE.format(value)}`;
}

/** The figure alone: "₹1,450 to ₹1,900". */
export const figure = ({ low, high }: Price): string =>
  low === high ? rupees(low) : `${rupees(low)} to ${rupees(high)}`;

/** The same where room is short: "₹1,450–1,900", "₹12–15 lakh". */
export function shortFigure({ low, high }: Price): string {
  if (low === high) return rupees(low);
  const [one, two] = [rupees(low), rupees(high)];
  const word = / (lakh|crore)$/.exec(one)?.[0];
  return word && two.endsWith(word)
    ? `${one.slice(0, -word.length)}–${two.slice(1)}`
    : `${one}–${two.slice(1)}`;
}

export const priceWords = (price: Price): string =>
  `${figure(price)} ${UNIT_WORDS[price.unit]}`.trim();

export const middle = ({ low, high }: Price): number => (low + high) / 2;

export type Against = "less" | "more" | "same" | "none";

/** How their price stands to ours; only where both are counted the same way. */
export function against(rival: Rival, ours: Price | null): Against {
  if (!rival.price || !ours || rival.price.unit !== ours.unit) return "none";
  const gap = middle(rival.price) - middle(ours);
  return gap === 0 ? "same" : gap < 0 ? "less" : "more";
}

export function gapWords(rival: Rival, ours: Price | null): string {
  const stands = against(rival, ours);
  if (!rival.price) return "No price found";
  if (stands === "none" || !ours) return "";
  if (stands === "same") return "The same as you";
  // Two ranges have no one gap between them.
  const exact = rival.price.low === rival.price.high && ours.low === ours.high;
  // Two that reach into each other: neither is the lower one.
  if (!exact && rival.price.low <= ours.high && ours.low <= rival.price.high)
    return "About your price";
  const word = stands === "less" ? "less than you" : "more than you";
  return exact
    ? `${rupees(Math.abs(rival.price.low - ours.low))} ${word}`
    : stands === "less"
      ? "Less than you"
      : "More than you";
}

const DAY = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
/** "22 Dec". */
export const dayWords = (iso: string): string =>
  DAY.format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));

/** Where it stands and since when: "gokul.example, 20 Dec". */
export const sourceWords = (source: Source): string =>
  source.by === "you"
    ? `You told us, ${dayWords(source.seen)}`
    : source.on
      ? `${source.site ?? ""}, ${dayWords(source.on)}`
      : `${source.site ?? ""}, read ${dayWords(source.seen)}`;

/** Where it is. `measured`: others on the board stand by their distance, so one
 *  that does not says so. */
export const farWords = (rival: Rival, measured = false): string =>
  rival.at
    ? `${rival.area}, about ${rival.at.km < 1 ? "1" : Math.round(rival.at.km)} km`
    : [rival.area, measured ? "distance not known" : ""]
        .filter(Boolean)
        .join(", ")
        .replace(/^d/, "D");

/** How the prices on one board are counted: your way, else the way most of them
 *  are. A price counted another way has no height beside them. */
export function countedBy(
  rivals: readonly Rival[],
  ours: Price | null,
): Unit | null {
  if (ours) return ours.unit;
  const times = new Map<Unit, number>();
  for (const { price } of rivals)
    if (price) times.set(price.unit, (times.get(price.unit) ?? 0) + 1);
  return [...times].sort((one, two) => two[1] - one[1])[0]?.[0] ?? null;
}

/** By price, the ones without a price we can hold beside ours at the end. */
export const byPrice = (
  rivals: readonly Rival[],
  ours: Price | null,
): Rival[] => {
  const unit = countedBy(rivals, ours);
  const of = (rival: Rival) =>
    rival.price && rival.price.unit === unit ? middle(rival.price) : Infinity;
  return [...rivals].sort(
    (one, two) => of(one) - of(two) || one.name.localeCompare(two.name),
  );
};
