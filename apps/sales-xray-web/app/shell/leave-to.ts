import { handOverFix } from "../capture-setup/fix-recording-link";
import { handOverLink } from "../leads/lead-link";
import { leavingOverlay } from "../ui/back-close";

/**
 * Goes to another page from inside an overlay, as the command bar's results do:
 * the overlay closing must not pop the history entry the new page is about to
 * cover (simulation lab, 3 Nov 2026: a lead found in the search from Home closed
 * the search and stayed on Home). A link to a lead hands the lead over: Leads
 * opens it whether it is on screen, there from before, or still to come.
 */
export function leaveTo(
  href: string,
  router: { push: (href: string) => void } | null | undefined,
) {
  const leads = router ? (handOverLink(href) ?? handOverFix(href)) : null;
  if (leads && window.location.pathname.replace(/\/$/, "") === leads) return;
  leavingOverlay();
  if (router) router.push(leads ?? href);
  else window.location.assign(href);
}
