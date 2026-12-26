/**
 * Where Leads opens for a person in a company, said to the server too: a small
 * cookie for this site's own page, so a full load of /leads draws the list the
 * person works on and not a guess. Side and view only, under a short mark of
 * the person and company; no name, no id, no filter. A list with more to it
 * than that is not said, and the server then draws the page's outline.
 */
import type { WorkView } from "./leads-client";

/** All, Inbound or Cold. */
export type ListSide = "all" | "inbound" | "cold";
export type Opening = { side: ListSide; view: WorkView };

export const OPENING_COOKIE = "sx-leads-open";
const MOST = 8;
const SIDES: Readonly<Record<string, ListSide>> = {
  a: "all",
  i: "inbound",
  c: "cold",
};
const VIEWS: Readonly<Record<string, WorkView>> = {
  t: "to_call",
  f: "follow_ups",
  n: "interested",
  a: "all",
};
const ENTRY = /^([0-9a-z]{1,7})_([aic])([tfna])$/;

/** `person`: "<person id>:<company id>", as Leads keeps the last view. */
function markOf(person: string): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < person.length; at++)
    hash = Math.imul(hash ^ person.charCodeAt(at), 0x01000193);
  return (hash >>> 0).toString(36);
}

function entries(cookies: string): string[] {
  const value = new RegExp(`(?:^|;\\s*)${OPENING_COOKIE}=([^;]*)`).exec(
    cookies,
  )?.[1];
  return (value ?? "").split(".").filter((entry) => ENTRY.test(entry));
}

export function openingFrom(cookies: string, person: string): Opening | null {
  const mark = markOf(person);
  for (const entry of entries(cookies)) {
    const [, whose, side, view] = ENTRY.exec(entry)!;
    if (whose === mark) return { side: SIDES[side], view: VIEWS[view] };
  }
  return null;
}

const letter = (letters: Readonly<Record<string, string>>, word: string) =>
  Object.keys(letters).find((key) => letters[key] === word);

/** The cookie's value with this person's opening in it, or without one. */
export function withOpening(
  cookies: string,
  person: string,
  opening: Opening | null,
): string {
  const mark = markOf(person);
  const others = entries(cookies).filter(
    (entry) => !entry.startsWith(`${mark}_`),
  );
  const own = opening
    ? [`${mark}_${letter(SIDES, opening.side)}${letter(VIEWS, opening.view)}`]
    : [];
  return [...own, ...others].slice(0, MOST).join(".");
}
