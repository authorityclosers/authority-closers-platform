import type { Desk, LeadPage, SideNumbers } from "./leads-client";
import { OPENING_STAGE, OPENING_WORK } from "./opening";

/** The normal API's first answers for this document, bound to its identity. */
export type ServerLeads = {
  identity: string;
  desk: Desk;
  firstPage: { scope: "team" | "mine"; page: LeadPage } | null;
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
    opening(ask.more)
    ? seed.firstPage.page
    : null;
}

/** Exactly the opening list's side and view, no other filter. */
function opening(more: object | null | undefined): boolean {
  const on = Object.entries(more ?? {}).filter(([, value]) => !!value);
  return (
    on.length === Object.keys(OPENING_WORK).length &&
    on.every(([key, value]) => OPENING_WORK[key] === value)
  );
}
