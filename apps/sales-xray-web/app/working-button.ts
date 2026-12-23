/**
 * The button that was tapped shows it is working (24 Dec 2026). Buttons that
 * wait for the server turned grey and stood still: on a slow phone that read as
 * "nothing happened". Now the tapped one keeps its colour and its size, and a
 * light passes over it until its answer is there (styles.css,
 * [data-sx-working]); the others of its group stay dim.
 *
 * One rule for the whole app, read from what a button already says of itself:
 * it was tapped, it can't be tapped again, and it says it is busy (aria-busy,
 * or words such as "Saving…"), or a request its tap began is still running.
 * A stepper that reached its end is disabled too, and shows nothing.
 * A link that leaves through the server (Connect Facebook) works from its tap
 * until the other page is there: the phone app has no browser bar to say so.
 *
 * Left alone: the call report, and signing in, deleting an account, plans and
 * agreeing to terms, which keep their own look. Switches, tabs and choices show
 * their new state at once and need no more.
 */
import { callIdFromPath } from "./analysis-routes";
import { plainPath } from "./plain-path";

export const WORKING = "data-sx-working";

const BUTTON = 'button, a[href], [role="button"], [role="menuitem"]';
const CHOICE = '[role="switch"], [role="tab"], [role="radio"], [role="option"]';
/** By name, wherever they stand: Settings has its own sign out and plan, and
 *  each screen that asks for a yes its own words. */
const OWN_LOOK =
  /^(account_delete|account_settings|billing|plans|settings_plan_overview)_|(^|_)(sign_?in|sign_?out|consent|i_agree)(_|$)/;
const OWN_PAGE = /^\/(login|signup|auth|plans|account|billing)(\/|$)/;

/** Answered by the server with another site's page. */
const LEAVES = 'a[href^="/v1/"]:not([target]):not([download])';
/** A link that leaves gives up saying so after this long. */
const LEAVES_MS = 8_000;

/** How long after its tap a button may begin to work. */
const BEGINS_MS = 2_000;
/** A request that ended has this long to give the button back. */
const ENDS_MS = 400;

/* Requests on their way, counted where the app already watches every fetch
   (telemetry-auto.tsx). */
let began = 0;
const running = new Set<number>();
const waiting = new Set<() => void>();

/** A request left the app; call what it returns when its answer is there. */
export function requestBegan(): () => void {
  const id = ++began;
  running.add(id);
  return () => {
    if (!running.delete(id)) return;
    waiting.forEach((look) => look());
  };
}

const runningSince = (mark: number) => [...running].some((id) => id > mark);

const drawn = (value: string) =>
  !!value && value !== "none" && value !== "normal";
const placed = (style: CSSStyleDeclaration) =>
  style.position === "absolute" || style.position === "fixed";

/** "light": a light passes over it. "breathe": a button that draws its own
 *  ::after, or holds parts placed outside it, only fades to and fro. */
function lookFor(button: HTMLElement): "light" | "breathe" {
  if (getComputedStyle(button).display === "inline") return "breathe";
  if (
    !button.hasAttribute("data-reach") &&
    drawn(getComputedStyle(button, "::after").content)
  )
    return "breathe";
  for (const part of button.querySelectorAll("*"))
    if (placed(getComputedStyle(part))) return "breathe";
  return "light";
}

const stopped = (button: HTMLElement) =>
  (button as HTMLButtonElement).disabled === true ||
  button.getAttribute("aria-disabled") === "true";

const says = (button: HTMLElement) =>
  (button.hasAttribute("aria-busy") &&
    button.getAttribute("aria-busy") !== "false") ||
  (stopped(button) && /…\s*$/.test(button.textContent ?? ""));

function leftAlone(button: HTMLElement): boolean {
  const path = plainPath(window.location.pathname);
  return (
    callIdFromPath(path) !== null ||
    OWN_PAGE.test(path) ||
    button.matches(CHOICE) ||
    OWN_LOOK.test(button.getAttribute("data-sx-feature") ?? "")
  );
}

/** Installs it on a document; returns how to remove it. */
export function watchWorking(doc: Document): () => void {
  const watched = new Map<HTMLElement, () => void>();

  const follow = (button: HTMLElement) => {
    watched.get(button)?.();
    const mark = began;
    const width = button.offsetWidth;
    const had = button.style.minWidth;
    let shown = false;
    let timer: number | undefined;

    const show = () => {
      if (shown) return;
      shown = true;
      window.clearTimeout(timer);
      // "Save" to "Saving" and back moves nothing beside it.
      if (width) button.style.minWidth = `${width}px`;
      button.setAttribute(WORKING, lookFor(button));
    };
    const end = () => {
      window.clearTimeout(timer);
      changes.disconnect();
      waiting.delete(look);
      watched.delete(button);
      if (!shown) return;
      button.style.minWidth = had;
      button.removeAttribute(WORKING);
    };
    const look = () => {
      if (!button.isConnected) return end();
      if (says(button) || (stopped(button) && runningSince(mark)))
        return show();
      if (!shown) return;
      if (!stopped(button)) return end();
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!says(button) && !runningSince(mark)) end();
      }, ENDS_MS);
    };
    const changes = new MutationObserver(look);
    changes.observe(button, {
      attributes: true,
      attributeFilter: ["disabled", "aria-disabled", "aria-busy"],
      childList: true,
      characterData: true,
      subtree: true,
    });
    waiting.add(look);
    watched.set(button, end);
    timer = window.setTimeout(end, BEGINS_MS);
  };

  const leave = (link: HTMLElement) => {
    const end = () => {
      window.clearTimeout(timer);
      // The other page is there, or this one was come back to.
      doc.removeEventListener("visibilitychange", end);
      window.removeEventListener("pageshow", end);
      watched.delete(link);
      link.removeAttribute(WORKING);
    };
    const timer = window.setTimeout(end, LEAVES_MS);
    doc.addEventListener("visibilitychange", end);
    window.addEventListener("pageshow", end);
    watched.set(link, end);
    link.setAttribute(WORKING, lookFor(link));
  };

  const onTap = (event: Event) => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest<HTMLElement>(BUTTON);
    if (!button || stopped(button) || leftAlone(button)) return;
    // Already at work: a second tap changes nothing.
    if (button.hasAttribute(WORKING)) return;
    if (button.matches(LEAVES)) {
      if (event.type === "click") leave(button);
      return;
    }
    // A touch's pointerup and its click are one tap.
    if (event.type === "click" && watched.has(button)) return;
    follow(button);
  };

  const options = { capture: true, passive: true } as const;
  // Some buttons act as the finger lifts (leads/first-tap.ts).
  doc.addEventListener("pointerup", onTap, options);
  doc.addEventListener("click", onTap, options);
  return () => {
    doc.removeEventListener("pointerup", onTap, options);
    doc.removeEventListener("click", onTap, options);
    [...watched.values()].forEach((end) => end());
  };
}
