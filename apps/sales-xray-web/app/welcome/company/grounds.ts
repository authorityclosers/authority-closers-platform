/** The trades of the server, on the grounds the table model has. */
import { TRADES, type Trade, type World } from "../model/trades";

/** The two whose ground has another name there. */
const NAMED: Readonly<Record<string, Trade>> = {
  agency: "marketing",
  b2b_supply: "factory",
};

/** A trade with its own ground and button picture. */
export const TILE_OF: Readonly<Record<string, Trade | undefined>> = {
  ...Object.fromEntries(TRADES.map((trade) => [trade, trade])),
  ...NAMED,
};

/** The ground of a trade; a shop for every kind without one of its own. */
export const worldOf = (scene: string | null | undefined): World =>
  (scene ? TILE_OF[scene] : undefined) ?? "neutral";
