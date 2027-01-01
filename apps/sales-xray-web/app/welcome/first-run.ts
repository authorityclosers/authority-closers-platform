import { readCanonicalSession } from "../account-auth-client";
import { readAccountProfile } from "../account-profile-client";
import { readCallSummary } from "../dashboard/dashboard-data";
import { readSalesXrayWorkspaces } from "../sales-xray-workspaces";
import { profileDetails } from "../settings/profile-details-client";
import {
  ABOUT_PATH,
  forgetFreshSignIn,
  markSetup,
  needsAbout,
  needsPick,
  needsSetup,
  PICK_PATH,
  readSetupMark,
  WELCOME_PATH,
} from "./setup-state";

/**
 * Where a first run leads right after a sign-in: the question where to work,
 * their role and photo, or the set-up. Null when they go on as they are.
 * Rejects while it can't be known.
 */
export async function firstRunPage(
  {
    personId,
    organisations,
    places,
  }: Readonly<{ personId: string; organisations: number; places: number }>,
  signal: AbortSignal,
): Promise<string | null> {
  if (needsPick(places)) return PICK_PATH;
  if (readSetupMark(personId) !== null) return null;
  if (organisations > 0) {
    // Unread: nothing is asked, and the app opens as before.
    const profile = await readAccountProfile(signal).catch(() => null);
    signal.throwIfAborted();
    if (profile && needsAbout(profileDetails(profile))) return ABOUT_PATH;
    markSetup(personId, "not-needed");
    return null;
  }
  const calls = (await readCallSummary(signal))?.total ?? null;
  signal.throwIfAborted();
  if (needsSetup({ organisations, calls })) return WELCOME_PATH;
  if (calls !== null) markSetup(personId, "not-needed");
  return null;
}

/** A sign-in never waits longer than this for its first page. */
const FIRST_PAGE_MS = 2000;

/**
 * The page a sign-in opens that may have a first run (mayOpenFirstRun): Home
 * came for a moment and went away again for the first question (23 Dec 2026).
 * When it can't be known in time they go on, and Home asks (first-run-gate.tsx).
 */
export async function pageAfterSignIn(path: string): Promise<string> {
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), FIRST_PAGE_MS);
  try {
    const [session, { workspaces, companiesOnly }] = await Promise.all([
      readCanonicalSession(late.signal),
      readSalesXrayWorkspaces(late.signal),
    ]);
    if (companiesOnly) {
      forgetFreshSignIn();
      return path.startsWith("/welcome") ? "/dashboard" : path;
    }
    const companies = workspaces.filter((item) => item.kind === "organisation");
    const page = await firstRunPage(
      {
        personId: session.personId,
        organisations: companies.length,
        places: companies.filter((item) => item.sales_xray_enabled).length,
      },
      late.signal,
    );
    forgetFreshSignIn();
    return page ?? path;
  } catch {
    return path;
  } finally {
    clearTimeout(timer);
  }
}
