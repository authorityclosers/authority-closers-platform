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

const LEAD = /^#(?:[^#]*&)?lead=[0-9a-f-]{36}(?:&|$)/i;

let words: string | null = null;
let last = "";
let turn = 0;
const readers = new Set<() => void>();

/** What Leads has to act on, or "". */
export function linkWords(): string {
  if (words === null) {
    words = window.location.hash;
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

const heard = () => bring(window.location.hash);

/** Tells the reader of each new link while it is on screen. */
export function onLinkWords(reader: () => void): () => void {
  if (!readers.size) window.addEventListener("hashchange", heard);
  readers.add(reader);
  // The router writes the address as this page comes on screen, after it was
  // drawn. The words it has read already are not a new link.
  const here = window.location.hash;
  if (here && here !== last) bring(here);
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
  return "/leads";
}
