import { humanDetail } from "../ask-dipak/chat-state";

/**
 * Where a company's leads and customers are (/v1/lead-desk/map). A seller sees
 * his own, whoever sees the team sees the team's; which ad brought them only
 * who manages leads. A city nobody can place is counted, never put somewhere.
 */
const BASE = "/v1/lead-desk/map";

export type Place = Readonly<{
  key: string;
  name: string;
  /** The state's number in the government's directory; 0 abroad. */
  state: number;
  country: string;
  lat: number;
  lon: number;
  leads: number;
  interested: number;
  customers: number;
  /** Brought by an ad; null for who does not manage leads. */
  meta: number | null;
  google: number | null;
}>;
export type LeadMap = Readonly<{
  scope: "team" | "mine";
  leads: number;
  customers: number;
  without: number;
  unplaced: number;
  unplaced_most: readonly Readonly<{ typed: string; count: number }>[];
  shows_ads: boolean;
  places: readonly Place[];
  credit: string;
}>;
export type PeopleKind = "leads" | "customers" | "ads";
export type Person = Readonly<{
  lead_id: string;
  name: string;
  company: string | null;
  typed: string | null;
  stage: string;
  /** Only written to so far (an older server doesn't say). */
  no_reply?: boolean;
  owner_name: string | null;
  ad: "meta" | "google" | null;
}>;
export type People = Readonly<{
  key: string;
  name: string;
  total: number;
  people: readonly Person[];
  next_offset: number | null;
}>;

export class MapError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
    headers: { accept: "application/json" },
  });
  const body = (await response.json().catch(() => null)) as
    | (T & { detail?: unknown })
    | null;
  if (!response.ok || body === null)
    throw new MapError(
      response.status,
      humanDetail(body?.detail) ?? "Couldn’t reach Sales XRay just now.",
    );
  return body;
}

export const readDoor = () => call<Readonly<{ places: boolean }>>("/door");
export const readMap = (signal?: AbortSignal) => call<LeadMap>("", signal);
export const readPeople = (
  key: string,
  kind: PeopleKind,
  offset = 0,
  signal?: AbortSignal,
) =>
  call<People>(
    `/places/${encodeURIComponent(key)}?kind=${kind}&offset=${offset}`,
    signal,
  );
