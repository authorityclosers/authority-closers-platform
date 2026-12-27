"use client";

/**
 * Sales XRay's own window on a Mac or a Windows computer (apps repo,
 * apps/desktop). That app gives the page `window.SXComputer`: four words and
 * nothing of the computer. This file is all the site knows of it; in a browser
 * and in the phone app every part of it does nothing.
 */

export type DesktopState = {
  signedIn: boolean;
  /** Null: the list is not read yet, which is not the same as nobody. */
  waiting?: number | null;
  chats?: { name: string; said: string; since: string; open: string }[];
  next?: {
    name: string;
    what: string;
    due: string;
    late: boolean;
    open: string;
  } | null;
  dark: boolean;
};
export type DesktopNotice = {
  /** The same key is told once. */
  key: string;
  title: string;
  body: string;
  open: string;
};
export type DesktopApp = Readonly<{
  state: (now: DesktopState) => Promise<unknown>;
  notice: (notice: DesktopNotice) => Promise<unknown>;
  /** Opens a provider's sign-in in the person's own browser. */
  signIn: (url: string) => Promise<unknown>;
  about: () => Promise<{ version: string; system: string; front: boolean }>;
}>;
/** What the app says to the page; the page answers with preventDefault(). */
export type DesktopWord = { front?: boolean; open?: string; search?: true };
export const DESKTOP_EVENT = "sx-computer";

export function desktopApp(): DesktopApp | null {
  if (typeof window === "undefined") return null;
  return (window as { SXComputer?: DesktopApp }).SXComputer ?? null;
}

/* ---------- In front, or behind other windows ---------- */

// Put away, the window still counts as visible to its page on some computers,
// so the app says it. Without the app this is always true.
let front = true;
const frontListeners = new Set<() => void>();
const setFront = (now: boolean) => {
  if (front === now) return;
  front = now;
  frontListeners.forEach((listener) => listener());
};
export const desktopInFront = () => front;
export function onDesktopFront(listener: () => void): () => void {
  frontListeners.add(listener);
  return () => {
    frontListeners.delete(listener);
  };
}

/** From the first line of the page on; the returned stop is for tests. */
export function followFront(): () => void {
  const app = desktopApp();
  if (!app) return () => undefined;
  let heard = false;
  const hear = (event: Event) => {
    const said = (event as CustomEvent<DesktopWord>).detail?.front;
    if (typeof said !== "boolean") return;
    heard = true;
    setFront(said);
  };
  window.addEventListener(DESKTOP_EVENT, hear);
  app.about().then(
    (about) => {
      if (!heard) setFront(about.front !== false);
    },
    () => undefined,
  );
  return () => {
    window.removeEventListener(DESKTOP_EVENT, hear);
    setFront(true);
  };
}
followFront();
