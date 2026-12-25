/**
 * What a link to Leads says after "#": /leads#lead=<id>, and beside it &call=1,
 * &report=<call> or &after_call=<call>. Ids only. Leads reads it here, and each
 * link acts once.
 *
 * A page that loads and the phone app's pushes have it in the address. A move
 * inside the app writes the address without a word to the page (no hashchange),
 * and Leads may be there from before; so a notice opened inside the app hands
 * the words over in memory, and the address stays plain. The same link opened
 * again is a new one.
 */

import { lastHash, tidyHash } from "../last-hash";
import { SCREEN_GOING_EVENT } from "../shell/screen-transition";
import { HANDED_FOR_MS, leadWaits } from "./lead-handoff";

const LEAD = /^#(?:[^#]*&)?lead=[0-9a-f-]{36}(?:&|$)/i;

let words: string | null = null;
let last = "";
let turn = 0;
/** When a link was handed over to a Leads that had yet to come; 0: none. */
let handedAt = 0;
const readers = new Set<() => void>();

/** What Leads has to act on, or "". */
export function linkWords(): string {
  // Leads never came for them: the person has moved on (lead-handoff.ts).
  if (handedAt && Date.now() - handedAt > HANDED_FOR_MS) forget();
  if (words === null) {
    words = lastHash(window.location.hash);
    if (words) last = words;
  }
  return words;
}

function bring(next: string) {
  last = next;
  turn += 1;
  words = LEAD.test(next) ? `${next}&turn=${turn}` : next;
  readers.forEach((reader) => reader());
}

const heard = () => bring(tidyHash());

function taken() {
  handedAt = 0;
  window.removeEventListener(SCREEN_GOING_EVENT, elsewhere);
}

function forget() {
  words = null;
  taken();
}

/** Another page was asked for before Leads came. */
function elsewhere(event: Event) {
  const { to } = (event as CustomEvent<{ to: string }>).detail;
  if (!/^\/leads\/?($|[?#])/.test(to)) forget();
}

/** Tells the reader of each new link while it is on screen. */
export function onLinkWords(reader: () => void): () => void {
  if (!readers.size) window.addEventListener("hashchange", heard);
  readers.add(reader);
  // A link or a lead handed over goes to the plain address: a "#..." there is
  // the one this page was first opened with, for another lead.
  const handed = handedAt > 0 || leadWaits();
  taken();
  // The router writes the address as this page comes on screen, after it was
  // drawn. The words it has read already are not a new link.
  const here = tidyHash();
  if (handed && LEAD.test(here)) {
    window.history.replaceState(
      window.history.state,
      "",
      window.location.pathname + window.location.search,
    );
    reader();
  } else if (here && here !== last) bring(here);
  else reader();
  return () => {
    readers.delete(reader);
    if (readers.size) return;
    window.removeEventListener("hashchange", heard);
    // Left for good, not only taken off and put back: the next visit has its
    // own address.
    window.setTimeout(() => {
      if (!readers.size) words = null;
    });
  };
}

/**
 * A link to a lead opened inside the app: its words go over to Leads, and this
 * is the address to go to. Null: another link.
 */
export function handOverLink(href: string): string | null {
  const [path, hash = ""] = href.split(/(?=#)/, 2);
  if (path.replace(/\/$/, "") !== "/leads" || !LEAD.test(hash)) return null;
  bring(hash);
  if (!readers.size) {
    handedAt = Date.now();
    window.addEventListener(SCREEN_GOING_EVENT, elsewhere);
  }
  return "/leads";
}
