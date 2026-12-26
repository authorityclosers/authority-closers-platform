import type { Desk, LeadPage, SideNumbers } from "./leads-client";
import type { Opening } from "./opening-cookie";
import { OPENING_STAGE, OPENING_WORK } from "./opening";

/** The normal API's first answers for this document, bound to its identity. */
export type ServerLeads = {
  identity: string;
  desk: Desk;
  /** `ask`: the side and view it answers; without it, the opening list's. */
  firstPage: {
    scope: "team" | "mine";
    page: LeadPage;
    ask?: Opening;
  } | null;
  /**
   * The side and view this person's Leads opens on, as their browser said it
   * (opening-cookie.ts). Without it the server draws the page's outline: a
   * guess here was one list first and another a moment later.
   */
  kept?: Opening | null;
  /**
   * `kept` is the address's own list (a Home tile, a link), not what this
   * person's Leads opens on: drawn the same, never remembered.
   */
  linked?: boolean;
  /**
   * Inbound and Cold numbers for the same scope (GET /v1/lead-desk/sides).
   * The rows wait for them (side-numbers.ts), so without them the server
   * could only draw the page's outline. Only an answer without bell lines:
   * those are raised by the browser's own read, as before.
   */
  sides?: { scope: "team" | "mine"; numbers: SideNumbers } | null;
};

/** The server's side numbers, for this identity and scope only. */
export function sidesFor(
  seed: ServerLeads | null | undefined,
  identity: string | null | undefined,
  scope: string,
): SideNumbers | null {
  return seed?.sides && seed.identity === identity && seed.sides.scope === scope
    ? seed.sides.numbers
    : null;
}

/** A server seed never answers a different person, session, workspace or filter. */
export function firstPageFor(
  seed: ServerLeads | null | undefined,
  identity: string | null | undefined,
  ask: {
    scope: string;
    stage: string;
    query: string;
    pipeline?: string | null;
    owner?: string | null;
    more?: object | null;
  },
): LeadPage | null {
  return seed?.firstPage &&
    seed.identity === identity &&
    seed.firstPage?.scope === ask.scope &&
    ask.stage === OPENING_STAGE &&
    !ask.query &&
    !ask.pipeline &&
    !ask.owner &&
    asks(ask.more, seed.firstPage.ask ?? OPENING_WORK)
    ? seed.firstPage.page
    : null;
}

/** Exactly this side and view, no other filter. */
function asks(
  more: object | null | undefined,
  list: Readonly<Record<string, string>>,
): boolean {
  const on = Object.entries(more ?? {}).filter(([, value]) => !!value);
  return (
    on.length === Object.keys(list).length &&
    on.every(([key, value]) => list[key] === value)
  );
}
