/**
 * What the company really has right now (GET /v1/lead-desk/home/now, for those
 * who see the team): the few numbers no other read of Home has. hero-rule.ts
 * decides from them which picture Home opens on.
 */
import { deskRequest } from "../leads/leads-client";

export type HeroSale = {
  lead_id: string;
  name: string;
  /** India's day: "2026-12-17". */
  day: string;
  amount: number;
};

export type HeroDay = {
  day: string;
  calls: number;
  connected: number;
  won: number;
  leads: number;
};

export type HomeNow = {
  /** The day the company began here. */
  since: string | null;
  /** The kind of business it told us: an id of company_profile/trades.json. */
  trade: string | null;
  /** Who works leads. */
  sellers: number;
  leads: number;
  open: number;
  /** Nobody has called them yet. */
  waiting: number;
  /** Somebody has ever called here. */
  called: boolean;
  /** Interested, in Follow-up or Won; and all that are Won. */
  warm: number;
  sold: number;
  /** The month's sales with an amount, the first one first; none with more
   *  than six of them. */
  sales: readonly HeroSale[];
  /** Seven days, today last; none where a week has too many calls to count. */
  week: readonly HeroDay[];
};

export const readHomeNow = (signal?: AbortSignal) =>
  deskRequest<HomeNow>("/home/now", { signal });
