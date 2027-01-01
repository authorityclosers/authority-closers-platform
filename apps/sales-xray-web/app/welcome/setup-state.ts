/**
 * First-run setup (owner, 23 Oct 2026: "the login and adding and selecting
 * business type has a ugly and confusing UI, not progressive").
 *
 * After a first sign-in, /welcome asks one question per step: how the person
 * will use Sales X-Ray, then for a business its name, what it sells and who
 * sells with them, and last a first lead or call. Every step can be skipped and
 * nothing is a dead end. Whether this device has shown it is remembered per
 * person; an account that already has an organisation or a call never sees it.
 */

import { looksLikeApp } from "../in-app";

export type SetupPath =
  | "business"
  /** A business on the website: its name, then what it sells (company/). */
  | "company"
  | "solo"
  | "join"
  | "pick"
  | "about";
export type SetupStep =
  | "workspace"
  | "start"
  | "name"
  | "business"
  /** What it sells, one usual sale and its stages: company/ asks each. */
  | "company"
  | "role"
  | "photo"
  | "team"
  | "first";
export type SetupMark = "done" | "skipped" | "not-needed";

export const WELCOME_PATH = "/welcome";

/**
 * Right after a sign-in, someone with more than one workspace (organisations,
 * their own calls) is asked where to work, in the middle of the screen (owner,
 * 25 Oct 2026: a tester got lost between her organisation and her account).
 */
export const PICK_PATH = `${WELCOME_PATH}?pick=1`;

/** Set on the page while Home decides whether a first run opens. */
export const FIRST_RUN_ATTRIBUTE = "data-sx-first-run";

export function holdFirstRun(on: boolean) {
  if (on) document.documentElement.setAttribute(FIRST_RUN_ATTRIBUTE, "");
  else document.documentElement.removeAttribute(FIRST_RUN_ATTRIBUTE);
}

const SETUP_KEY = "sx-setup:";

export function setupKey(personId: string) {
  return `${SETUP_KEY}${personId}`;
}

/** Somebody's first run on this device is behind them. */
function anySetupMark(): boolean {
  try {
    for (let at = 0; at < window.localStorage.length; at += 1)
      if (window.localStorage.key(at)?.startsWith(SETUP_KEY)) return true;
    return false;
  } catch {
    // Without storage the flow is never forced on anyone.
    return true;
  }
}

/** What this device remembers for this person; null when never set or unreadable. */
export function readSetupMark(personId: string): SetupMark | null {
  try {
    const value = window.localStorage.getItem(setupKey(personId));
    return value === "done" || value === "skipped" || value === "not-needed"
      ? value
      : null;
  } catch {
    // Without storage the flow is never forced on anyone.
    return "not-needed";
  }
}

export function markSetup(personId: string, mark: SetupMark) {
  try {
    window.localStorage.setItem(setupKey(personId), mark);
  } catch {
    // Nothing kept: the next visit checks the account again.
  }
}

/**
 * Someone already in a business, right after their first sign-in: their role
 * and photo only (owner, 10 Dec 2026: capture company, role and photo at the
 * first login, and use them).
 */
export const ABOUT_PATH = `${WELCOME_PATH}?about=1`;

/** What the company sells, for one that is here already: the card on Home, or
 *  this page loaded again half way through a sign-up. */
export const SELL_PATH = `${WELCOME_PATH}?sell=1`;

/** Another company, for someone who is in one already. */
export const NEW_COMPANY_PATH = `${WELCOME_PATH}?company=new`;
/** The same, already told to be a test (Settings, Tests). */
export const NEW_TEST_PATH = `${NEW_COMPANY_PATH}&test=1`;

/** The domain of a work address: the company's website, as good as said. */
export function workDomain(email: string | null | undefined): string | null {
  const domain = email?.split("@")[1]?.trim().toLowerCase();
  return domain && !OPEN_MAIL.has(domain) ? domain : null;
}

/** A business is set up the same way on the website and in the phone apps.
 *  "business", the seven older questions, is still here to go back to. */
export const businessPath = (): SetupPath => "company";

/**
 * The steps a path shows, in order. Members who join say their role; their
 * photo is one tap from the last page. Nobody's team sees who works alone, so
 * they are asked neither.
 */
export function stepsFor(path: SetupPath): SetupStep[] {
  if (path === "pick") return ["workspace"];
  if (path === "about") return ["role", "photo"];
  if (path === "company") return ["start", "name", "company"];
  if (path === "solo") return ["start", "first"];
  return path === "business"
    ? ["start", "name", "business", "role", "photo", "team", "first"]
    : ["start", "role", "first", "photo"];
}

/** The roles offered, in plain words; "Something else" lets them write it. */
export const ROLE_CHOICES = [
  "Salesperson",
  "Telecaller",
  "Sales manager",
  "Owner or founder",
] as const;
export const OTHER_ROLE = "other";
export const ROLE_MAX = 80;

/** The job title a choice saves; null when there is nothing to save yet. */
export function roleTitle(choice: string | null, written: string) {
  const title = (choice === OTHER_ROLE ? written : (choice ?? ""))
    .trim()
    .replace(/\s+/g, " ");
  return title ? title.slice(0, ROLE_MAX) : null;
}

/** A saved title preselects its choice, or "Something else" with its words. */
export function roleChoiceOf(title: string | null | undefined): {
  choice: string | null;
  written: string;
} {
  const clean = title?.trim() ?? "";
  if (!clean) return { choice: null, written: "" };
  const known = ROLE_CHOICES.find(
    (item) => item.toLowerCase() === clean.toLowerCase(),
  );
  return known
    ? { choice: known, written: "" }
    : { choice: OTHER_ROLE, written: clean };
}

/**
 * Asked about themselves after a first sign-in: someone who has never added
 * a role or a photo of their own (or Google's). Everyone else is left alone.
 */
export function needsAbout(
  details: Readonly<{ title: string | null; avatarUrl: string | null }>,
) {
  return !details.title && !details.avatarUrl;
}

/** Where to work is asked when sign-in leaves two or more to choose from. */
export function needsPick(enabledWorkspaces: number) {
  return enabledWorkspaces >= 2;
}

/** A brand-new account: no organisation of its own or to join, and no calls yet. */
export function needsSetup({
  organisations,
  calls,
}: {
  organisations: number;
  calls: number | null;
}) {
  return organisations === 0 && calls === 0;
}

// Addresses anyone can get: their domain says nothing about a business.
const OPEN_MAIL = new Set([
  "aol.com",
  "gmail.com",
  "gmx.com",
  "googlemail.com",
  "hotmail.com",
  "icloud.com",
  "live.com",
  "mail.com",
  "me.com",
  "msn.com",
  "outlook.com",
  "outlook.in",
  "proton.me",
  "protonmail.com",
  "rediffmail.com",
  "yahoo.co.in",
  "yahoo.com",
  "yahoo.in",
  "yandex.com",
  "zoho.com",
  "zohomail.in",
]);

/** A starting name for the business from a work address ("sales@bright-homes.in" → "Bright Homes"). */
export function suggestedBusinessName(email: string | null | undefined) {
  const domain = email?.split("@")[1]?.trim().toLowerCase();
  if (!domain || OPEN_MAIL.has(domain)) return "";
  const label = domain.split(".")[0] ?? "";
  return label
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(" ")
    .slice(0, 80);
}

/** Emails typed into the invite field: split on commas, spaces or new lines. */
export function inviteEmails(text: string) {
  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    const email = raw.trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? valid : invalid).push(email);
  }
  return { valid, invalid };
}

// Set when the sign-in screen finishes without a call file waiting, so Home
// checks for a first run once, right after that sign-in, and never mid-upload.
// It holds the time: someone who went to work first is not taken out of it.
const FRESH_SIGN_IN_KEY = "sx-fresh-sign-in";
const FRESH_SIGN_IN_MS = 2 * 60_000;

export function noteFreshSignIn() {
  try {
    window.sessionStorage.setItem(FRESH_SIGN_IN_KEY, String(Date.now()));
  } catch {
    // Without storage no first run is offered; the app still opens.
  }
}

export function freshSignIn() {
  try {
    const at = Number(window.sessionStorage.getItem(FRESH_SIGN_IN_KEY));
    return at > 0 && Math.abs(Date.now() - at) < FRESH_SIGN_IN_MS;
  } catch {
    return false;
  }
}

export function forgetFreshSignIn() {
  try {
    window.sessionStorage.removeItem(FRESH_SIGN_IN_KEY);
  } catch {
    // Nothing kept.
  }
}

/**
 * Where a sign-in on the website leads. Only one that lands on Home offers the
 * first run; one that leads to a call, a lead or New analysis lets the person
 * work there, and Home stays Home when they come to it later. The phone apps
 * keep their own way for now.
 */
export function settleFreshSignIn(path: string) {
  if (/^\/(?:dashboard\/?)?(?:[?#]|$)/.test(path)) return;
  if (looksLikeApp(window.navigator.userAgent, window)) return;
  forgetFreshSignIn();
}

/**
 * A sign-in on the website that lands on Home and may have a first run to
 * open: nobody's is behind them on this device yet.
 */
export function mayOpenFirstRun() {
  return (
    freshSignIn() &&
    !anySetupMark() &&
    !looksLikeApp(window.navigator.userAgent, window)
  );
}
