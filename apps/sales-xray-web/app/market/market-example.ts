/** A made-up interiors company in Pune, for tests and pictures. No name, page
 *  or price here is real: every address ends in .example. */
import type { LeadSays, MarketOn, Rival, Spot } from "./market-client";

const spot = (lat: number, lon: number, exact = true): Spot => ({
  lat,
  lon,
  exact,
  city: "Pune",
});

const SPOTS: Record<string, Spot> = {
  gokul: spot(18.5586, 73.7794),
  mohini: spot(18.5619, 73.8102),
  madhav: spot(18.4894, 73.8213),
  swara: spot(18.5704, 73.9133),
  tulsi: spot(18.5196, 73.8554, false),
  rangoli: spot(18.6022, 73.7644),
};

const page = (site: string, quote: string, on: string | null) => ({
  url: `https://${site}/rates`,
  title: "Rates",
  site,
  quote,
  on,
  seen: "2026-12-26",
});
const rival = (
  id: string,
  name: string,
  area: string,
  at: Rival["at"],
  price: number | null,
  more: Partial<Rival> = {},
): Rival => {
  const site = `${name.split(" ")[0].toLowerCase()}.example`;
  const source = page(
    site,
    price
      ? `Full home interiors from ₹${price.toLocaleString("en-IN")} per sq ft`
      : `${name}, home interiors in ${area}`,
    price && price % 100 ? "2026-12-20" : null,
  );
  return {
    id,
    name,
    area,
    at,
    by: "web",
    source,
    price: price
      ? { low: price, high: price, unit: "sq_ft", for: "Full home", source }
      : null,
    named: 0,
    spot: SPOTS[id],
    ...more,
  };
};

export const example: MarketOn = {
  enabled: true,
  can_edit: true,
  asks: {
    area: "Kothrud",
    city: "Pune",
    sells: "Home interiors",
    price: { low: 1600, high: 1600, unit: "sq_ft" },
    names: ["Gokul Interiors"],
  },
  suggested_sells: "Home interiors",
  rivals: [
    rival("gokul", "Gokul Interiors", "Baner", { km: 6.1, turn: 338 }, 1450, {
      named: 4,
    }),
    rival("mohini", "Mohini Decor", "Aundh", { km: 6.9, turn: 14 }, 1900),
    rival(
      "madhav",
      "Madhav Woodworks",
      "Karve Nagar",
      { km: 2.2, turn: 128 },
      1250,
    ),
    rival("swara", "Swara Spaces", "Viman Nagar", { km: 9.4, turn: 62 }, 2250),
    rival(
      "tulsi",
      "Tulsi Homes",
      "Sinhagad Road",
      { km: 4.8, turn: 166 },
      1380,
    ),
    rival("rangoli", "Rangoli Studio", "Wakad", { km: 9.1, turn: 318 }, null),
  ],
  rivals_on: "2026-12-26",
  news: [
    {
      id: "n1",
      line: "Tax on plywood falls from 18% to 12% on 1 January",
      means:
        "Some customers will wait for the new rate. Tell them before they ask, and offer a quote dated January.",
      source: page(
        "vartabazaar.example",
        "The tax on plywood goes from 18% to 12% on 1 January",
        "2026-12-22",
      ),
    },
    {
      id: "n2",
      line: "9,400 new flats in Pune get their keys by March",
      means:
        "Ask every lead for the month they get their keys, and call the nearest first.",
      source: page(
        "shaharnews.example",
        "9,400 new flats in Pune are due by March",
        "2026-12-24",
      ),
    },
    {
      id: "n3",
      line: "One more bank gives loans for interiors",
      means:
        "Ask people who find it too much at once if they want to pay by the month.",
      source: page(
        "arthsamachar.example",
        "The bank opened loans for interiors",
        "2026-12-25",
      ),
    },
  ],
  news_on: "2026-12-26",
  says: [
    {
      id: "gokul",
      who: "Gokul Interiors",
      say: "Gokul does good work. We give 10 years warranty in writing, and our own carpenters do the work. Shall I show you one home we finished in Kothrud?",
      by: "ai",
      state: "draft",
      on: "2026-12-26",
    },
    {
      id: "madhav",
      who: "Madhav Woodworks",
      say: "They are good with wood. We also do the lights, paint and false ceiling, so you speak to one person. Which of these do you need?",
      by: "you",
      state: "team",
      on: "2026-12-24",
    },
  ],
  also_named: [{ name: "Kalash Interiors", calls: 2 }],
  waiting: null,
  again_left: 2,
  map_credit: "OpenStreetMap contributors",
  home: spot(18.5074, 73.8077),
};

export const leadExample: LeadSays = {
  enabled: true,
  says: [
    { ...example.says[0], state: "team", named: true },
    { ...example.says[1], named: false },
  ],
};
