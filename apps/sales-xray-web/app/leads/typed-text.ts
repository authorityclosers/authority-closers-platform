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
const KEYS = ["sx:task-titles", "sx-after-call-state:v1", "sx.recents"];
/** Whose text this device holds: a person's id. */
const OWNER = "sx:typed-by";

/** Log out: nothing typed here stays for the next person. */
export function forgetTyped() {
  try {
    const drafts = Object.keys(window.localStorage).filter((key) =>
      key.startsWith(DRAFTS),
    );
    for (const key of [...drafts, ...KEYS, OWNER])
      window.localStorage.removeItem(key);
  } catch {
    // Storage refused: nothing was kept.
  }
}

/** Signed in as `person`: another person's text goes before a page shows it. */
export function claimTyped(person: string | null | undefined) {
  if (!person) return;
  try {
    const owner = window.localStorage.getItem(OWNER);
    if (owner === person) return;
    if (owner !== null) forgetTyped();
    window.localStorage.setItem(OWNER, person);
  } catch {
    // Storage refused: nothing is kept for anyone.
  }
}
