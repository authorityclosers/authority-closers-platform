/**
 * Where the keyboard goes when a sheet closes: back to what opened it. The
 * browser does it for a <dialog> that is closed; not for one its page takes
 * away while open, nor when what opened it was itself in a sheet that has
 * closed since (Add task, opened from More): then focus fell to the page's top.
 */

/** What had focus as each dialog opened, then what had opened the one it was in. */
const openers = new WeakMap<Element, HTMLElement[]>();

/** Just before the dialog opens. */
export function rememberOpener(dialog: HTMLElement) {
  const active = document.activeElement;
  // Opened by nothing on screen: not back to what opened it another time.
  openers.delete(dialog);
  if (!(active instanceof HTMLElement) || active === document.body) return;
  const around = active.closest("dialog");
  openers.set(dialog, [
    active,
    ...((around && around !== dialog && openers.get(around)) || []),
  ]);
}

/** Closes the dialog, and focus goes back; where the next sheet has already
 *  taken over (the + sheet into Add lead), it stays there, keyboard up. */
export function closeToOpener(dialog: HTMLDialogElement) {
  const active = document.activeElement;
  const handedOn =
    active instanceof HTMLElement &&
    !dialog.contains(active) &&
    active.closest("dialog[open]")
      ? active
      : null;
  if (typeof dialog.close === "function") dialog.close();
  else dialog.removeAttribute("open");
  if (handedOn) {
    handedOn.focus({ preventScroll: true });
    return;
  }
  const now = document.activeElement;
  if (now && now !== document.body && !dialog.contains(now)) return;
  // The nearest one that can take it: a button may be off or out of sight now.
  for (const item of openers.get(dialog) ?? []) {
    if (!item.isConnected || dialog.contains(item)) continue;
    item.focus({ preventScroll: true });
    if (document.activeElement === item) return;
  }
}
