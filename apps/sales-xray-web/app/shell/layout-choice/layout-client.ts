/**
 * The desktop layout, Classic or New (owner, 11 Dec 2026), kept by the
 * server per person (/v1/lead-desk/layout, lead_desk/layout_prefs.py): each
 * person's own pick, the company default (owners and admins), and whether
 * the one-time invite shows. Outside an organisation (a personal workspace)
 * there is no company: the pick stays on this computer.
 */
export type Layout = "classic" | "calm";
/** The company default: "choose" is classic until each person picks. */
export type TeamLayout = Layout | "choose";

export type LayoutView = Readonly<{
  /** The person's own pick, or null while they follow the company default. */
  mine: Layout | null;
  team: TeamLayout;
  /** Show the one-time invite ("Try the new layout") now. */
  invite: boolean;
  /** Owners and admins set the company default. */
  can_set_team: boolean;
  /** Kept on this computer only: a personal workspace has no company. */
  local?: true;
}>;

export class LayoutError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const BASE = "/v1/lead-desk";
const LAYOUTS: readonly Layout[] = ["classic", "calm"];
const TEAM_LAYOUTS: readonly TeamLayout[] = ["classic", "calm", "choose"];

const asLayout = (value: unknown): Layout | null =>
  LAYOUTS.includes(value as Layout) ? (value as Layout) : null;

/** The server's answer, strictly: anything odd is classic and no invite. */
export function parseLayoutView(value: unknown): LayoutView {
  const body =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  return {
    mine: asLayout(body.mine),
    team: TEAM_LAYOUTS.includes(body.team as TeamLayout)
      ? (body.team as TeamLayout)
      : "classic",
    invite: body.invite === true,
    can_set_team: body.can_set_team === true,
  };
}

/** A personal workspace: no company, the pick this computer remembers. */
export function localLayoutView(mine: Layout | null): LayoutView {
  return {
    mine,
    team: "classic",
    invite: false,
    can_set_team: false,
    local: true,
  };
}

/** The layout the company default gives someone with no pick of their own. */
export function teamLayout(team: TeamLayout): Layout {
  return team === "calm" ? "calm" : "classic";
}

async function call(path: string, init: RequestInit = {}): Promise<LayoutView> {
  const response = await fetch(`${BASE}${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    ...init,
    headers: {
      accept: "application/json",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (!response.ok) {
    let detail = "That didn’t work. Try again.";
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      // The plain words stay.
    }
    throw new LayoutError(detail, response.status);
  }
  return parseLayoutView(await response.json());
}

export const readLayout = (signal?: AbortSignal) => call("/layout", { signal });

/** The person's own pick; it answers the invite too. */
export const saveMyLayout = (ui: Layout) =>
  call("/layout", { method: "PUT", body: JSON.stringify({ ui }) });

/** "Not now": the invite never shows to this person again. */
export const answerLayoutInvite = () =>
  call("/layout/invite", {
    method: "PUT",
    body: JSON.stringify({ answer: "not_now" }),
  });

/** The company default (owners and admins). */
export const saveTeamLayout = (ui: TeamLayout) =>
  call("/settings/layout", { method: "PUT", body: JSON.stringify({ ui }) });
