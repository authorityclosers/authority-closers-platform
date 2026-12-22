/**
 * What a person typed or opened on this device and hasn't saved: drafts (notes,
 * quick add, a task), half-filled after-call answers, task words used before
 * and the computer's Recent list. It belongs to that person: logging out
 * forgets it, and so does another person signing in here. Changes already made
 * and waiting for the internet are not text in a box: they stay, per person
 * (sync/write-queue.ts).
 *
 * Small and on its own, so signing out never loads Leads.
 */
const DRAFTS = "sx-draft:";
/** What was opened last (shell/calm/recents.ts), and other companies' lists. */
const RECENTS = "sx.recents";
const KEYS = ["sx:task-titles", "sx-after-call-state:v1", RECENTS];
/** Whose text this device holds: a person's id. */
const OWNER = "sx:typed-by";
/** The company whose Recent list is shown now. */
const COMPANY = "sx:recents-of";

/** Log out: nothing typed here stays for the next person. */
export function forgetTyped() {
  try {
    const drafts = Object.keys(window.localStorage).filter(
      (key) => key.startsWith(DRAFTS) || key.startsWith(`${RECENTS}:`),
    );
    for (const key of [...drafts, ...KEYS, OWNER, COMPANY])
      window.localStorage.removeItem(key);
  } catch {
    // Storage refused: nothing was kept.
  }
}

/** Recent names one company's leads and calls: each company has its own list,
 *  there again when the person comes back to it. */
function recentsOf(company: string) {
  const store = window.localStorage;
  const before = store.getItem(COMPANY);
  if (before === company) return;
  // The first time, the list here is taken as this company's.
  if (before !== null) {
    const list = store.getItem(RECENTS);
    const own = store.getItem(`${RECENTS}:${company}`);
    if (list) store.setItem(`${RECENTS}:${before}`, list);
    if (own) store.setItem(RECENTS, own);
    else store.removeItem(RECENTS);
    store.removeItem(`${RECENTS}:${company}`);
  }
  store.setItem(COMPANY, company);
}

/** Signed in as `person`, in `company`: another person's text goes before a
 *  page shows it, and Recent is that company's. */
export function claimTyped(
  person: string | null | undefined,
  company?: string | null,
) {
  if (!person) return;
  try {
    const owner = window.localStorage.getItem(OWNER);
    if (owner !== person) {
      if (owner !== null) forgetTyped();
      window.localStorage.setItem(OWNER, person);
    }
    if (company) recentsOf(company);
  } catch {
    // Storage refused: nothing is kept for anyone.
  }
}
