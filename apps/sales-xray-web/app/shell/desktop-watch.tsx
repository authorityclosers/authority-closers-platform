"use client";

/**
 * Keeps the Mac and Windows app told: the number on its icon, who waits, the
 * next follow-up and a chat that needs this person; and opens what the app asks
 * for. It reads on while the window is put away, for that is what the app is
 * for. Only that app loads this file (desktop-link.tsx).
 */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { useSeenMarks } from "../chats/chats-badge";
import { CHATS_PATH } from "../chats/chats-client";
import { refreshChats, useChats } from "../chats/chats-store";
import { readMyDay, type MyDay } from "../dashboard/my-day-client";
import { LeadsError } from "../leads/leads-client";
import { THEME_CHANGE_EVENT, readThemePreference } from "../lightbox/theme";
import { readNotify, type NotifyPrefs } from "../settings/notifications-client";
import { onWorkspaceChange, workspaceGeneration } from "../workspace-change";
import { DESKTOP_EVENT, desktopApp, type DesktopWord } from "./desktop-app";
import {
  insideHours,
  nothingTold,
  noticesOf,
  panelState,
} from "./desktop-news";

export const CHATS_EVERY_MS = 30_000;
export const DAY_EVERY_MS = 3 * 60_000;

export type DesktopLinkProps = Readonly<{
  /** Null while nobody knows yet: the app keeps what it shows. */
  signedIn: boolean | null;
  /** Signed in and inside an organisation: there are chats and follow-ups. */
  live: boolean;
  personId: string | null;
  openPlace: (href: string) => void;
  openSearch: () => void;
}>;

const followTheme = (listener: () => void) => {
  window.addEventListener(THEME_CHANGE_EVENT, listener);
  return () => window.removeEventListener(THEME_CHANGE_EVENT, listener);
};

/** `read` now and every `every` ms, also while the window is put away. An answer
 *  for a workspace the page has left is dropped. */
function useSteady<T>(
  live: boolean,
  every: number,
  read: () => Promise<T>,
): T | null {
  const [kept, setKept] = useState<{ of: number; value: T } | null>(null);
  const [workspace, setWorkspace] = useState(workspaceGeneration);
  useEffect(
    () => onWorkspaceChange(() => setWorkspace(workspaceGeneration())),
    [],
  );
  useEffect(() => {
    if (!live) return;
    let on = true;
    const look = () =>
      void read().then(
        (value) =>
          on &&
          workspace === workspaceGeneration() &&
          setKept({ of: workspace, value }),
        () => undefined,
      );
    look();
    const timer = window.setInterval(look, every);
    return () => {
      on = false;
      window.clearInterval(timer);
    };
  }, [live, every, read, workspace]);
  return live && kept?.of === workspace ? kept.value : null;
}

/** On the Chats page only the chat changes, and that is after the "#": a move
 *  inside the app would write it without a word to the page (last-hash.ts). */
function openHere(href: string, openPlace: (href: string) => void) {
  const { pathname, hash } = window.location;
  if (pathname !== CHATS_PATH || href.split("#")[0] !== CHATS_PATH)
    return openPlace(href);
  const chat = href.slice(CHATS_PATH.length);
  if (hash === chat) return;
  // The router's own words stay with the entry (without them Back loads the
  // whole page again); one chat takes the other's place, over the same list.
  const kept = window.history.state;
  if (hash) window.history.replaceState(kept, "", href);
  else window.history.pushState({ ...kept, sxChatOverList: true }, "", href);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

const readDay = (): Promise<MyDay> => readMyDay();
const readChoices = (): Promise<NotifyPrefs> => readNotify();

export function DesktopWatch({
  signedIn,
  live,
  personId,
  openPlace,
  openSearch,
}: DesktopLinkProps) {
  const dark =
    useSyncExternalStore(followTheme, readThemePreference, () => "light") ===
    "dark";
  const { list, error } = useChats({ live });
  const marks = useSeenMarks(live ? personId : null);
  const myDay = useSteady(live, DAY_EVERY_MS, readDay);
  const choices = useSteady(live, DAY_EVERY_MS, readChoices);
  const told = useRef(nothingTold());

  // The one reader rests while a page is hidden; the app's number may not.
  const closed = error instanceof LeadsError && error.status === 403;
  useEffect(() => {
    if (!live || closed) return;
    const timer = window.setInterval(
      () => void refreshChats({ force: true }),
      CHATS_EVERY_MS,
    );
    return () => window.clearInterval(timer);
  }, [live, closed]);

  // Another workspace: its chats are not news.
  useEffect(
    () =>
      onWorkspaceChange(() => {
        told.current = nothingTold();
      }),
    [],
  );

  // "4 min" grows by itself, so the panel is told again with every look.
  useEffect(() => {
    if (signedIn === null) return;
    const now = signedIn
      ? panelState(live && list ? list.threads : null, marks, myDay, dark)
      : { signedIn: false, dark };
    void desktopApp()
      ?.state(now)
      .catch(() => undefined);
  }, [signedIn, live, list, marks, myDay, dark]);

  useEffect(() => {
    if (!live || !list || !personId || !choices) return;
    const may =
      choices.chats !== false &&
      // Outside the hours it is quiet only for who asked for that (notify_prefs.allows).
      (!choices.quiet || insideHours(choices.working_hours, new Date()));
    for (const notice of noticesOf(list.threads, told.current, {
      personId,
      manager: choices.manager,
      may,
    }))
      void desktopApp()
        ?.notice(notice)
        .catch(() => undefined);
  }, [live, list, personId, choices]);

  const does = useRef({ openPlace, openSearch });
  useEffect(() => {
    does.current = { openPlace, openSearch };
  });
  useEffect(() => {
    const hear = (event: Event) => {
      const word = (event as CustomEvent<DesktopWord>).detail;
      if (typeof word?.open === "string")
        openHere(word.open, does.current.openPlace);
      else if (word?.search && signedIn) does.current.openSearch();
      else return;
      event.preventDefault();
    };
    window.addEventListener(DESKTOP_EVENT, hear);
    return () => window.removeEventListener(DESKTOP_EVENT, hear);
  }, [signedIn]);
  return null;
}
