/**
 * Asks the phone for its contacts and always gives an answer back. The phone
 * opens its own list over the page; when it opens nothing, or says no, the
 * page would otherwise stand still after the tap.
 */
import { pickContacts, type PickedContact } from "./leads-client";

/** How long the phone has to open its list before the page speaks. */
export const CONTACTS_WAIT_MS = 2500;
/** An empty answer this quick is the phone's no, not somebody's Cancel. */
const TOO_QUICK_MS = 700;

export const CONTACTS_SILENT =
  "Your phone didn't open its contacts. Type the name and number instead.";

/** The phone's list stands over the page: the page is hidden or behind. */
const listIsOver = () =>
  document.visibilityState === "hidden" || !document.hasFocus();

/** Who was picked. `onSilent` runs at most once, when nothing opened. */
export function askContacts(
  onPicked: (people: PickedContact[]) => void,
  onSilent: () => void,
  pick: () => Promise<PickedContact[]> = pickContacts,
): void {
  const began = Date.now();
  let said = false;
  let settled = false;
  const silent = () => {
    if (said) return;
    said = true;
    onSilent();
  };
  window.setTimeout(() => {
    if (!settled && !listIsOver()) silent();
  }, CONTACTS_WAIT_MS);
  pick().then(
    (people) => {
      settled = true;
      if (people.length) onPicked(people);
      else if (Date.now() - began < TOO_QUICK_MS) silent();
    },
    () => {
      settled = true;
      silent();
    },
  );
}
