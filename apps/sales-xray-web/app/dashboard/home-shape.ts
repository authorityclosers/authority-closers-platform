/**
 * The shape Home had last on this device, for the outline it opens with. A day
 * without calls is one line where the day's numbers would stand; Needs you now
 * is its title alone, one job, or a job and a row of them. With the right
 * outline nothing below it moves when the numbers come (23 Dec 2026: on a
 * morning without calls the whole page jumped up). Who looked last decides
 * which Home is outlined at all: the phone apps' first screen can't know, and
 * an owner's opened on a seller's. The root layout puts it on <html> before
 * the first paint. Shapes only: never a number or a name.
 */

const KEY = "sx:home-shape";
const ROLE_KEY = "sx:home-role";
/** Kept while "What do you sell?" stands on Home (what-you-sell.tsx). */
export const ASKS_KEY = "sx:what-you-sell";
/** Kept while the AI's own strip stands in that place (teach-ai.tsx). */
export const TEACH_KEY = "sx:teach-ai";
export const QUIET_ATTRIBUTE = "data-home-quiet";
export const NEEDS_ATTRIBUTE = "data-home-needs";
export const ROLE_ATTRIBUTE = "data-home-role";
export const TASKS_ATTRIBUTE = "data-home-tasks";
export const ASKS_ATTRIBUTE = "data-home-asks";
export const SHORT_ATTRIBUTE = "data-home-short";
const NEEDS_ROW = "--home-needs-row";
/** The day's first opening before this hour expects no calls yet. */
const MORNING_ENDS = 11;

export type NeedsShape = "clear" | "one" | "row";
/** Whose Home: none where it last saw no organisation. */
export type HomeRole = "manager" | "seller" | "none";
/** d: the day `q` (no calls yet) is about; n, h: Needs you now, its row's height;
 *  t: a seller's Tasks tile showed the day's boxes; s: their company has neither
 *  of the two stages nearest a sale, so their Home has no tiles for them. Not
 *  known yet: the four tiles every Home has. */
type Shape = {
  d?: string;
  q?: boolean;
  n?: NeedsShape;
  h?: number;
  t?: boolean;
  s?: boolean;
};

const today = (now: Date) =>
  `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;

/** For the root layout, before the page paints. */
export function homeShapeInitScript(): string {
  const names = JSON.stringify({
    key: KEY,
    quiet: QUIET_ATTRIBUTE,
    needs: NEEDS_ATTRIBUTE,
    row: NEEDS_ROW,
    noon: MORNING_ENDS,
    who: ROLE_KEY,
    role: ROLE_ATTRIBUTE,
    tasks: TASKS_ATTRIBUTE,
    ask: ASKS_KEY,
    teach: TEACH_KEY,
    asks: ASKS_ATTRIBUTE,
    short: SHORT_ATTRIBUTE,
  });
  return `(function(){try{var n=${names},d=document.documentElement,t=new Date(),s=JSON.parse(localStorage.getItem(n.key)||"{}")||{},r=localStorage.getItem(n.who);if(/^(manager|seller|none)$/.test(r))d.setAttribute(n.role,r);if(localStorage.getItem(n.ask)||localStorage.getItem(n.teach))d.setAttribute(n.asks,"");if(s.d===t.getFullYear()+"-"+(t.getMonth()+1)+"-"+t.getDate()?s.q:t.getHours()<n.noon)d.setAttribute(n.quiet,"");if(/^(clear|one|row)$/.test(s.n))d.setAttribute(n.needs,s.n);if(s.h>0&&s.h<200)d.style.setProperty(n.row,s.h+"px");if(s.t===true)d.setAttribute(n.tasks,"");if(s.s!==false)d.setAttribute(n.short,"")}catch(e){}})();`;
}

function keep(next: Shape) {
  try {
    const kept = JSON.parse(
      window.localStorage.getItem(KEY) || "{}",
    ) as Shape | null;
    window.localStorage.setItem(KEY, JSON.stringify({ ...kept, ...next }));
  } catch {
    // Not kept this time: the next opening guesses.
  }
}

/** Today's numbers are here: whether the day has no calls yet. */
export function noteHomeQuiet(quiet: boolean, now = new Date()) {
  document.documentElement.toggleAttribute(QUIET_ATTRIBUTE, quiet);
  keep({ d: today(now), q: quiet });
}

/** Needs you now is here, and how high its row stands. */
export function noteHomeNeeds(shape: NeedsShape, row = 0) {
  const root = document.documentElement;
  root.setAttribute(NEEDS_ATTRIBUTE, shape);
  if (row) root.style.setProperty(NEEDS_ROW, `${row}px`);
  keep(row ? { n: shape, h: row } : { n: shape });
}

/** A seller's tasks are here: whether their tile shows a box for each. */
export function noteHomeTasks(boxes: boolean) {
  document.documentElement.toggleAttribute(TASKS_ATTRIBUTE, boxes);
  keep({ t: boxes });
}

/** A seller's numbers are here: whether the two stage tiles are missing. */
export function noteHomeShort(short: boolean) {
  document.documentElement.toggleAttribute(SHORT_ATTRIBUTE, short);
  keep({ s: short });
}

/** The role this device saw last, null until it has seen one. */
export function keptHomeRole(): string | null {
  try {
    return window.localStorage.getItem(ROLE_KEY);
  } catch {
    return null;
  }
}

/** The workspace list says who is looking: the next opening outlines theirs. */
export function noteHomeRole(role: HomeRole) {
  document.documentElement.setAttribute(ROLE_ATTRIBUTE, role);
  try {
    window.localStorage.setItem(ROLE_KEY, role);
  } catch {
    // Not kept this time; the next visit outlines a seller's Home.
  }
}
