"use client";

import { useEffect, useSyncExternalStore } from "react";

import { useFeatureEnabled } from "../../app-compatibility-provider";
import {
  DESKTOP_UI_ATTRIBUTE,
  DESKTOP_UI_COOKIE,
  DESKTOP_UI_COOKIE_DAYS,
  DESKTOP_UI_MEDIA,
  DESKTOP_UI_OFF_COOKIE,
  WORKSPACE_UI_COOKIE,
} from "../shell-store";

/**
 * The new desktop ("Calm Command", BUILD-PLAN S0), switch `desktop_calm`.
 * Every calm component mounts only where useDesktopUi() is true, and that is
 * false below 900 px whatever the switch says: the phone never changes.
 * The pre-paint half is desktopUiInitScript() in ../shell-store.
 */
export type DesktopUi = "classic" | "calm";

export type DesktopUiInputs = {
  /** desktop_calm is in the app's features_off (global kill). */
  killed: boolean;
  /** The viewer's own cookie (`?ui=calm|classic`), if any. */
  viewer: DesktopUi | null;
  /** The workspace's setting `desktop_ui` (or its cookie mirror), if known. */
  workspace: DesktopUi | null;
};

/** Global kill → viewer cookie → workspace setting → classic. */
export function resolveDesktopUi({
  killed,
  viewer,
  workspace,
}: DesktopUiInputs): DesktopUi {
  if (killed) return "classic";
  return viewer ?? workspace ?? "classic";
}

const asUi = (value: string | null | undefined): DesktopUi | null =>
  value === "calm" || value === "classic" ? value : null;

/** The viewer and workspace layouts a cookie header names. */
export function readDesktopUiCookies(
  cookie: string,
): Pick<DesktopUiInputs, "viewer" | "workspace"> & { off: boolean } {
  const read = (name: string) =>
    new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(cookie)?.[1] ?? null;
  return {
    viewer: asUi(read(DESKTOP_UI_COOKIE)),
    workspace: asUi(read(WORKSPACE_UI_COOKIE)),
    off: read(DESKTOP_UI_OFF_COOKIE) === "1",
  };
}

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

function writeCookie(name: string, value: string | null, days: number) {
  if (typeof document === "undefined") return;
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie =
    value === null
      ? `${name}=; Max-Age=0; Path=/; SameSite=Lax${secure}`
      : `${name}=${value}; Max-Age=${days * 86400}; Path=/; SameSite=Lax${secure}`;
  changed();
}

/** The viewer's own choice ("Use the classic layout", QA); null clears it. */
export function setViewerDesktopUi(ui: DesktopUi | null) {
  writeCookie(DESKTOP_UI_COOKIE, ui, DESKTOP_UI_COOKIE_DAYS);
}

/**
 * Mirror the workspace's `desktop_ui` (from the lead-desk settings) into a
 * cookie, so the next load paints the right chrome before the app reads it.
 */
export function rememberWorkspaceDesktopUi(ui: DesktopUi | null) {
  if (typeof document === "undefined") return;
  if (readDesktopUiCookies(document.cookie).workspace === ui) return;
  writeCookie(WORKSPACE_UI_COOKIE, ui, 30);
}

const media = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(DESKTOP_UI_MEDIA)
    : null;

function subscribeWide(change: () => void) {
  const list = media();
  list?.addEventListener?.("change", change);
  return () => list?.removeEventListener?.("change", change);
}

function subscribeCookies(change: () => void) {
  listeners.add(change);
  return () => {
    listeners.delete(change);
  };
}

/** Keep html[data-ui] in step (a resize across 900 px, a switch change). */
export function markDesktopUi(calm: boolean) {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute(
    DESKTOP_UI_ATTRIBUTE,
    calm ? "calm" : "classic",
  );
}

/**
 * True only when the switch resolves to calm AND the window is at least
 * 900 px wide. Without matchMedia it counts as narrow (the phone is safe);
 * on the server it is false.
 */
export function useDesktopUi(): boolean {
  const enabled = useFeatureEnabled("desktop_calm");
  const wide = useSyncExternalStore(
    subscribeWide,
    () => media()?.matches ?? false,
    () => false,
  );
  const cookie = useSyncExternalStore(
    subscribeCookies,
    () => document.cookie,
    () => "",
  );
  const { viewer, workspace, off } = readDesktopUiCookies(cookie);
  const calm =
    wide &&
    resolveDesktopUi({ killed: !enabled, viewer, workspace }) === "calm";
  useEffect(() => {
    // The kill is known only once the app config arrives: remember it, so
    // the next first paint is classic too.
    if (!enabled && !off) writeCookie(DESKTOP_UI_OFF_COOKIE, "1", 1);
    if (enabled && off) writeCookie(DESKTOP_UI_OFF_COOKIE, null, 1);
  }, [enabled, off]);
  useEffect(() => {
    markDesktopUi(calm);
  }, [calm]);
  return calm;
}
