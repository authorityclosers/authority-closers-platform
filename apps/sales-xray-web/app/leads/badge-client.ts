/**
 * The Leads badge's one read (route splitting, 23 Oct 2026): its own module, so
 * the tab bar on every page doesn't load the whole Lead Desk client for it.
 */

export type Badge = { overdue: number; to_call: number };

/** The badge; null when it couldn't be read; "off" where Leads doesn't apply
 *  (not signed in, not an organisation workspace). */
export async function readBadge(
  signal?: AbortSignal,
  fresh = false,
): Promise<Badge | null | "off"> {
  try {
    const response = await fetch(
      fresh ? "/v1/lead-desk/badge?fresh=1" : "/v1/lead-desk/badge",
      {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { accept: "application/json" },
        signal,
      },
    );
    if ([401, 403, 404].includes(response.status)) return "off";
    if (!response.ok) return null;
    const badge = (await response.json()) as Partial<Badge>;
    return typeof badge.overdue === "number" &&
      typeof badge.to_call === "number"
      ? { overdue: badge.overdue, to_call: badge.to_call }
      : null;
  } catch {
    return null;
  }
}
