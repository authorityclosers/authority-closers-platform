import { plainPath } from "./plain-path";

/**
 * Addresses of the analysis section. Calls are the first kind of analysis:
 * /analysis/new starts one, /analysis/calls lists them and
 * /analysis/calls/<id> opens one, /analysis/calls/<id>/story tells it step by
 * step. Embedded and preview hosts keep their query
 * links, so only the standalone app pages use these paths.
 */
export const NEW_ANALYSIS_PATH = "/analysis/new";
export const CALLS_PATH = "/analysis/calls";

const CALL_PATH =
  /^\/analysis\/calls\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

const APP_HOMES = new Set([
  "/",
  "/dashboard",
  "/analysis",
  NEW_ANALYSIS_PATH,
  CALLS_PATH,
]);

/** True for a standalone app page with no extra (preview or review) query. */
export function isAppHome(url: URL): boolean {
  return (
    APP_HOMES.has(plainPath(url.pathname)) &&
    url.search === "" &&
    url.hash === ""
  );
}

export function callPath(id: string): string {
  return `${CALLS_PATH}/${id}`;
}

const STORY_PATH =
  /^\/analysis\/calls\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/story\/?$/i;

/** The story of a call: its report, one step at a time. */
export function storyPath(id: string): string {
  return `${CALLS_PATH}/${id}/story`;
}

export function storyIdFromPath(pathname: string): string | null {
  return STORY_PATH.exec(pathname)?.[1] ?? null;
}

export function callIdFromPath(pathname: string): string | null {
  return CALL_PATH.exec(pathname)?.[1] ?? null;
}
