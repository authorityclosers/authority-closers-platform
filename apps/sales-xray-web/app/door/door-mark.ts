import { EARLY_CONVERSATION_KEY } from "../early-reads";
import { LAST_ACCESS_KEY } from "../last-access";

/**
 * Whether the last answer on this device was "signed out". The app then opens
 * on the sign-in page itself, from the first paint, instead of on the outline
 * of a signed-in page that goes away a moment later. A hint for what to draw
 * first, never a permission: the server still answers every read.
 */
export const DOOR_KEY = "sx.door";
/** On <html> from before the first paint until the app has started. */
export const DOOR_ATTRIBUTE = "data-sx-door";
/** On <html> in the iPhone app, which may offer the email ways alone. */
export const FEW_WAYS_ATTRIBUTE = "data-sx-few-ways";

/** The pages inside the app's frame that anyone may open signed out: the
 *  sample report, and a call of their own to choose. That file waits on the
 *  device while they sign in. */
const OPEN_PAGES = ["/analysis/sample", "/analysis/new"];

export function openSignedOut(pathname: string): boolean {
  return OPEN_PAGES.includes(pathname.replace(/\/$/, "") || "/");
}

export function rememberDoor(answer: "in" | "out"): void {
  try {
    window.localStorage.setItem(DOOR_KEY, answer);
  } catch {
    // Without storage the app opens on its outline and asks the server.
  }
}

/** Open on the sign-in page before the server has answered. */
export function doorFirst(): boolean {
  try {
    return (
      window.localStorage.getItem(DOOR_KEY) === "out" &&
      window.localStorage.getItem(LAST_ACCESS_KEY) === null
    );
  } catch {
    return false;
  }
}

/**
 * For the root layout, before the page paints. A device with no trace of a
 * sign-in counts as signed out from its very first visit.
 */
export function doorInitScript(): string {
  const names = JSON.stringify({
    key: DOOR_KEY,
    door: DOOR_ATTRIBUTE,
    few: FEW_WAYS_ATTRIBUTE,
    last: LAST_ACCESS_KEY,
    early: EARLY_CONVERSATION_KEY,
    open: OPEN_PAGES,
  });
  return `(function(){try{var n=${names},d=document.documentElement,s=localStorage;if(s.getItem("sx.pending-logout")==="1")d.setAttribute("data-sx-wait-logout","");var u=navigator.userAgent,v=s.getItem(n.key);if(/\\bSalesXrayApp\\/\\d/.test(u)&&/\\b(?:iPhone|iPad|iPod)\\b/.test(u))d.setAttribute(n.few,"");if(s.getItem(n.last)!==null)return;if(v===null&&s.getItem(n.early)===null)s.setItem(n.key,v="out");if(v==="out"&&n.open.indexOf(location.pathname.replace(/\\/$/,""))<0)d.setAttribute(n.door,"")}catch(e){}})();`;
}
