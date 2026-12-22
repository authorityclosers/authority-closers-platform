import { displayName } from "../display-name";
import { notify } from "../notice-center";

/** A new lead without internet: it is safe on this phone (sync/write-queue.ts)
 *  and added by itself, so the form it came from empties and says so. */
export function keptLead(name: string) {
  notify({
    id: "kept-lead",
    tone: "info",
    title: `${displayName(name)} is kept on this phone`,
    message: "The lead is added as soon as there is internet.",
    timeout: 6000,
  });
}
