"use client";

/**
 * The desktop layout, picked like a theme (owner, 11 Dec 2026). One read per
 * workspace (/v1/lead-desk/layout) is kept here for the You menus, Settings
 * and the one-time invite, and mirrored into the first-paint cookies
 * (calm/desktop-ui.ts): the person's own pick and the company default. This
 * is the client-side wiring of rememberWorkspaceDesktopUi() that S0 left open:
 * leads-client.ts cannot call it, as server code imports that file.
 *
 * Resolution stays global kill → the person's own pick → company default →
 * classic (a `?ui=` testing cookie sits before the person's pick; picking
 * clears it). Nothing here runs below 900 px: the phone never changes.
 */
import { useSyncExternalStore } from "react";

import { notify } from "../../notice-center";
import { track } from "../../telemetry";
import {
  chooseDesktopUi,
  readDesktopUiCookies,
  rememberPersonDesktopUi,
  rememberWorkspaceDesktopUi,
} from "../calm/desktop-ui";
import {
  answerLayoutInvite,
  LayoutError,
  localLayoutView,
  readLayout,
  saveMyLayout,
  saveTeamLayout,
  teamLayout,
  type Layout,
  type LayoutView,
  type TeamLayout,
} from "./layout-client";

export type LayoutFeature =
  | "layout_new"
  | "layout_classic"
  | "layout_banner_shown"
  | "layout_banner_dismissed";

export type LayoutState = Readonly<{
  tenantId: string | null;
  /** The workspace is an organisation: the pick is kept on the person's settings. */
  organisation: boolean;
  view: LayoutView | null;
  status: "idle" | "loading" | "ready" | "error";
}>;

const EMPTY: LayoutState = {
  tenantId: null,
  organisation: false,
  view: null,
  status: "idle",
};
let state: LayoutState = EMPTY;
const listeners = new Set<() => void>();

function update(next: Partial<LayoutState>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLayoutState(): LayoutState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => EMPTY,
  );
}

/** sx.feature_used, the existing pattern; telemetry never stops the choice. */
export function layoutFeature(feature: LayoutFeature) {
  try {
    track("sx.feature_used", { feature });
  } catch {
    // The layout still changes.
  }
}

const personCookie = (): Layout | null =>
  typeof document === "undefined"
    ? null
    : readDesktopUiCookies(document.cookie).person;

/** The next first paint follows what the server keeps. */
function mirror(view: LayoutView) {
  if (view.local) return;
  rememberWorkspaceDesktopUi(teamLayout(view.team));
  rememberPersonDesktopUi(view.mine);
}

let loading: {
  tenantId: string;
  promise: Promise<void>;
  controller: AbortController;
} | null = null;

/**
 * Read the layout for this workspace once (again with `force`). A personal
 * workspace has no company: the pick this computer remembers, no read.
 */
export function loadLayout(
  tenantId: string,
  organisation: boolean,
  { force = false }: { force?: boolean } = {},
): Promise<void> {
  if (!organisation) {
    loading?.controller.abort();
    loading = null;
    // No company default here (a workspace switched from may have had one).
    rememberWorkspaceDesktopUi(null);
    update({
      tenantId,
      organisation: false,
      view: localLayoutView(personCookie()),
      status: "ready",
    });
    return Promise.resolve();
  }
  if (
    !force &&
    state.tenantId === tenantId &&
    state.organisation &&
    state.status === "ready"
  )
    return Promise.resolve();
  if (loading?.tenantId === tenantId) return loading.promise;
  loading?.controller.abort();
  const controller = new AbortController();
  if (state.tenantId !== tenantId || !state.organisation)
    update({ tenantId, organisation: true, view: null, status: "loading" });
  const promise = readLayout(controller.signal)
    .then(
      (view) => {
        if (controller.signal.aborted) return;
        mirror(view);
        update({ tenantId, organisation: true, view, status: "ready" });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        // No lead desk here after all: the pick stays on this computer.
        if (
          error instanceof LayoutError &&
          (error.status === 403 || error.status === 404)
        ) {
          update({
            tenantId,
            organisation: false,
            view: localLayoutView(personCookie()),
            status: "ready",
          });
          return;
        }
        // The cookies keep the last layout meanwhile.
        update({ tenantId, status: "error" });
      },
    )
    .finally(() => {
      if (loading?.controller === controller) loading = null;
    });
  loading = { tenantId, promise, controller };
  return promise;
}

async function keepMine(ui: Layout, tenantId: string): Promise<void> {
  try {
    const saved = await saveMyLayout(ui);
    if (state.tenantId !== tenantId) return;
    mirror(saved);
    update({ view: saved, status: "ready" });
  } catch {
    if (state.tenantId !== tenantId) return;
    notify({
      id: "layout-save",
      tone: "error",
      title: "Your layout wasn’t saved",
      message:
        "It’s on for this computer. Try again to keep it on your other computers too.",
      action: { label: "Try again", run: () => void keepMine(ui, tenantId) },
      noReport: true,
    });
  }
}

/**
 * The person picks Classic or New: it applies at once on this computer and
 * is kept on their settings, so their other computers follow.
 */
export function chooseLayout(ui: Layout): Promise<void> {
  layoutFeature(ui === "calm" ? "layout_new" : "layout_classic");
  chooseDesktopUi(ui);
  const { tenantId, organisation, view } = state;
  if (!tenantId || !organisation) {
    if (tenantId) update({ view: localLayoutView(ui) });
    return Promise.resolve();
  }
  if (view) update({ view: { ...view, mine: ui, invite: false } });
  return keepMine(ui, tenantId);
}

/**
 * "Not now" on the invite: kept on the server, so it never shows again. A
 * failure rejects, so the card says so and stays (notice-center onDismiss).
 */
export async function answerInviteNotNow(): Promise<void> {
  layoutFeature("layout_banner_dismissed");
  const { tenantId } = state;
  const saved = await answerLayoutInvite();
  if (state.tenantId === tenantId) update({ view: saved, status: "ready" });
}

/** The company default (owners and admins); people's own picks stay. */
export async function setTeamLayout(ui: TeamLayout): Promise<void> {
  const { tenantId } = state;
  const saved = await saveTeamLayout(ui);
  if (state.tenantId !== tenantId) return;
  mirror(saved);
  update({ view: saved, status: "ready" });
}

/** Tests only. */
export function forgetLayout() {
  loading?.controller.abort();
  loading = null;
  state = EMPTY;
  listeners.forEach((listener) => listener());
}
