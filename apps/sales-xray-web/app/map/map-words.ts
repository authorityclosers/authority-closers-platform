/** What the map shows for each lens, in numbers and in words. Nothing here is
 *  worked out beyond a sum: what is not known is said to be not known. */
import type { MarketOn, Rival } from "../market/market-client";
import {
  against,
  countedBy,
  middle,
  shortFigure,
} from "../market/market-words";
import type { LeadMap, PeopleKind, Place } from "./map-client";
import { STATES } from "./map-facts";
import type { Colour } from "./map-look";
import type { Point, Shown, Tag } from "./map-scene";

/** Further than FAR it is the globe; closer than NEAR there are streets, the
 *  first of them the highways (map-style.ts), and their makers' names. */
export const FAR = 2.2;
export const NEAR = 6.4;

export type Lens = "leads" | "customers" | "ads" | "others" | "market";
export const LENS_WORDS: Readonly<Record<Lens, string>> = {
  leads: "Leads",
  customers: "Customers",
  ads: "Ads",
  others: "Rivals",
  market: "People",
};

const WHOLE = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
export const count = (value: number) => WHOLE.format(value);
export const many = (value: number, one: string, more = `${one}s`) =>
  `${count(value)} ${value === 1 ? one : more}`;

/** "19.9 crore", "3.4 lakh", "64,473". */
export function crowd(value: number): string {
  for (const [size, word] of [
    [10_000_000, "crore"],
    [100_000, "lakh"],
  ] as const)
    if (value >= size) {
      const figure = value / size;
      return `${figure >= 100 ? count(Math.round(figure)) : Number(figure.toFixed(1))} ${word}`;
    }
  return count(value);
}

export const ofLens = (place: Place, lens: Lens): number =>
  lens === "customers"
    ? place.customers
    : lens === "ads"
      ? (place.meta ?? 0) + (place.google ?? 0)
      : lens === "leads"
        ? place.leads
        : place.leads + place.customers;

export type StateRow = Readonly<{
  state: number;
  name: string;
  n: number;
  leads: number;
  customers: number;
  places: readonly Place[];
}>;

/** The states with anything in them, the fullest first. */
export function byState(places: readonly Place[], lens: Lens): StateRow[] {
  const found = new Map<number, Place[]>();
  for (const place of places)
    if (place.state) {
      const here = found.get(place.state);
      if (here) here.push(place);
      else found.set(place.state, [place]);
    }
  return [...found]
    .map(([state, here]) => ({
      state,
      name: STATES[state]?.name ?? "",
      n: here.reduce((sum, place) => sum + ofLens(place, lens), 0),
      leads: here.reduce((sum, place) => sum + place.leads, 0),
      customers: here.reduce((sum, place) => sum + place.customers, 0),
      places: here,
    }))
    .filter((row) => row.n > 0)
    .sort((one, two) => two.n - one.n || one.name.localeCompare(two.name));
}

/** The places a lens has, the fullest first. */
export const inLens = (places: readonly Place[], lens: Lens): Place[] =>
  places
    .filter((place) => ofLens(place, lens) > 0)
    .sort(
      (one, two) =>
        ofLens(two, lens) - ofLens(one, lens) ||
        one.name.localeCompare(two.name),
    );

/** A few beside a few hundred still show: the root, from a fifth up. */
function shares(rows: readonly (readonly [number, number])[]) {
  const most = Math.max(1, ...rows.map(([, n]) => n));
  return Object.fromEntries(
    rows.map(([state, n]) => [state, n ? 0.2 + 0.8 * Math.sqrt(n / most) : 0]),
  );
}

const pointOf = (place: Place, lens: Lens): Point => ({
  key: place.key,
  name: place.name,
  n: ofLens(place, lens),
  lat: place.lat,
  lon: place.lon,
});

export function tagsOf(market: MarketOn): Tag[] {
  const ours = market.asks?.price ?? null;
  const unit = countedBy(market.rivals, ours);
  const priced = market.rivals.filter((one) => one.price?.unit === unit);
  const most = Math.max(1, ...priced.map((one) => middle(one.price!)));
  return market.rivals.flatMap((one) =>
    one.spot
      ? [
          {
            id: one.id,
            name: one.name,
            words: one.price ? shortFigure(one.price) : one.name,
            lat: one.spot.lat,
            lon: one.spot.lon,
            tall:
              one.price && one.price.unit === unit
                ? middle(one.price) / most
                : null,
            strong: against(one, ours) === "less",
          },
        ]
      : [],
  );
}

const TONE: Readonly<Record<Lens, Colour>> = {
  leads: "leads",
  customers: "customers",
  ads: "ads",
  others: "others",
  market: "market",
};

export function shownOf(
  map: LeadMap,
  market: MarketOn | null,
  lens: Lens,
): Shown {
  const own = inLens(map.places, "market");
  const home = market?.home ?? null;
  if (lens === "others")
    return {
      tone: TONE.others,
      points: [],
      glow: own.map((place) => pointOf(place, "market")),
      tags: market ? tagsOf(market) : [],
      home,
      heat: {},
    };
  if (lens === "market")
    return {
      tone: TONE.market,
      points: own.map((place) => pointOf(place, "market")),
      glow: [],
      tags: [],
      home,
      heat: shares(
        Object.entries(STATES).map(([state, facts]) => [
          Number(state),
          facts.people,
        ]),
      ),
    };
  return {
    tone: TONE[lens],
    points: inLens(map.places, lens).map((place) => pointOf(place, lens)),
    glow: [],
    tags: [],
    home,
    heat: shares(byState(map.places, lens).map((row) => [row.state, row.n])),
  };
}

/** Which list of people a lens opens in a place. */
export const kindOf = (lens: Lens, place: Place): PeopleKind =>
  lens === "customers" || lens === "ads"
    ? lens
    : place.leads || !place.customers
      ? "leads"
      : "customers";

/** How exactly we know where another company is. */
export const spotWords = (rival: Rival): string =>
  rival.spot?.exact
    ? `Shown at the middle of ${rival.area}`
    : rival.spot
      ? `${rival.area ? `We can’t place ${rival.area}` : "Its area isn’t known"}, so it stands in the middle of ${rival.spot.city}`
      : "Not on the map: its place isn’t known";

export const STAGE_WORDS: Readonly<Record<string, string>> = {
  new: "New",
  not_connected: "Not connected",
  follow_up: "Follow-up",
  interested: "Interested",
  won: "Won",
};
