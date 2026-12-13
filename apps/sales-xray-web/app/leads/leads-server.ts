import { withDisplayNames } from "../display-name";
import {
  SERVER_READ_BUDGET_MS,
  serverApiOrigin,
  serverReads,
  SESSION_PATHS,
} from "../server-reads";
import type { Desk, LeadPage, SideNumbers } from "./leads-client";
import type { ServerLeads } from "./leads-seed";
import { listScope, OPENING_QUERY, OPENING_WORK } from "./opening";

const DESK = "/v1/lead-desk";
const NAMES = new Set(["name", "owner_name", "actor_name"]);
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

/**
 * The ordinary desk and first list page before browser startup. Full document
 * requests only; the existing server reader forwards this request's own cookie,
 * limits the wait and never caches private answers. Other filters use the client.
 */
export async function serverLeads(
  searchParams: Promise<Record<string, string | string[] | undefined>>,
): Promise<ServerLeads | null> {
  if (!serverApiOrigin()) return null;
  const params = await searchParams;
  // To call may remember a pipeline in this browser. Keep that existing path;
  // this seed covers only the unfiltered All leads entry reported in #67.
  if (
    (params.tab !== undefined && params.tab !== "all") ||
    Object.entries(params).some(
      ([key, value]) =>
        key !== "theme" && key !== "tab" && OPENING_WORK[key] !== value,
    )
  )
    return null;
  // Both reads share one budget: the page never waits longer for them.
  const deadline = Date.now() + SERVER_READ_BUDGET_MS;
  const reads = await serverReads(
    [...SESSION_PATHS, DESK],
    SERVER_READ_BUDGET_MS,
  );
  if (
    SESSION_PATHS.some((path) => reads?.[path]?.status !== 200) ||
    reads?.[DESK]?.status !== 200
  )
    return null;
  const person = record(reads[SESSION_PATHS[0]]?.body);
  const directory = record(reads[SESSION_PATHS[1]]?.body);
  const desk = reads[DESK]!.body as Desk;
  const tenant = directory.selected_tenant_id;
  if (
    typeof person.person_id !== "string" ||
    typeof person.session_id !== "string" ||
    typeof tenant !== "string" ||
    person.selected_tenant_id !== tenant ||
    desk?.me?.person_id !== person.person_id ||
    !Array.isArray(desk.queue) ||
    typeof desk.counts?.open !== "number" ||
    typeof desk.numbers?.calls !== "number"
  )
    return null;
  const identity = JSON.stringify([
    person.person_id,
    person.session_id,
    tenant,
  ]);
  const scope = listScope(desk.me);
  const path = `/v1/lead-desk/leads?scope=${scope}&${OPENING_QUERY}`;
  // The sides' numbers beside the list: the rows wait for them, so without
  // them the server drew only the page's outline (13 Dec 2026).
  const sidesPath = `/v1/lead-desk/sides?scope=${scope}`;
  const left = deadline - Date.now();
  // None left: the desk comes with the page and the browser reads the list.
  const list = left > 0 ? await serverReads([path, sidesPath], left) : null;
  const answer = list?.[path];
  const page = answer?.body as LeadPage | null;
  const numbers = sideNumbers(list?.[sidesPath]);
  return {
    identity,
    desk: withDisplayNames(desk, NAMES),
    firstPage:
      answer?.status === 200 &&
      Array.isArray(page?.leads) &&
      typeof page.total === "number"
        ? { scope, page: withDisplayNames(page, NAMES) }
        : null,
    sides: numbers ? { scope, numbers } : null,
  };
}

const counted = (value: unknown, keys: readonly string[]) =>
  keys.every((key) => typeof record(value)[key] === "number");

/**
 * Both sides' numbers as the browser's read takes them, or null: not a 200,
 * not their shape, or carrying bell lines ("<name> is your lead now"), which
 * the browser's own read raises in the same draw as the rows, as before.
 */
function sideNumbers(
  answer: { status: number; body: unknown } | null | undefined,
): SideNumbers | null {
  if (answer?.status !== 200) return null;
  const body = record(answer.body);
  if (
    !counted(body.inbound, ["leads", "new", "to_call", "follow_ups"]) ||
    !counted(body.cold, ["imported", "unworked", "attempted"]) ||
    (Array.isArray(body.bell_lines) && body.bell_lines.length > 0)
  )
    return null;
  return body as SideNumbers;
}
