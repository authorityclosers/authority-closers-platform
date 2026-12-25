/**
 * App updates (owner, 24 Dec 2026: "updates must come the normal way, by
 * themselves, whatever the reason"): what this phone or computer runs, what
 * waits for it, and which way it takes the new version. Pure.
 *
 * Two parts can be new. The pages: the website and the iPhone app read them
 * from the server, the Android app keeps a signed copy and downloads the next
 * one by itself. The app from the store: only the store can change it.
 */
import type { WebShell } from "../leads/native-phone";

/** Where this page runs. */
export type Place = "android" | "iphone" | "website";

/** How the waiting pages are taken:
 *  - reload: the page loads again (website, iPhone app, Android on live pages);
 *  - swap: the Android app changes the pages itself, on the same screen;
 *  - close: the Android app closes, its next opening has them;
 *  - hand: only the person can close the app. */
export type Way = "reload" | "swap" | "close" | "hand";

export type Facts = Readonly<{
  place: Place;
  /** The release of the pages on screen; null while that is not known. */
  own: string | null;
  /** The release this place can get: the website's own, or for the Android
   *  app's copy the one its signed manifest names. Null while not known. */
  served: string | null;
  /** When the manifest's release was made (ms), for the Android app's copy. */
  servedAt?: number | null;
  /** The Android app's own copy of the pages; null where there is none. */
  shell: WebShell | null;
  /** This app may close itself (exitApp). */
  closes: boolean;
  /** The store's newer version of the app, when the server names one. */
  storeVersion: string | null;
  checking: boolean;
  /** The last check got no answer it can stand on. */
  failed: boolean;
  /** Nothing answered at all: the internet, not the server. */
  offline?: boolean;
  /** Where the app itself came from; null where it doesn't say. */
  from?: "direct" | "play" | null;
  /** When a check last got an answer (ms); null for never. */
  checkedAt: number | null;
}>;

export type Kind =
  | "checking"
  | "newest"
  | "waiting"
  | "downloading"
  | "store"
  | "old"
  | "held"
  | "failed";

const same = (a: string | null, b: string | null) =>
  a !== null && b !== null && (a.startsWith(b) || b.startsWith(a));

/** The Android app draws its own copy of the pages. */
const ownCopy = (facts: Facts) => facts.shell?.on === true;

/** The pages come only with the app: an Android app that has its own copy and
 *  no way to download a newer one. */
const fixedCopy = (facts: Facts) =>
  ownCopy(facts) && facts.shell?.live?.enabled !== true;

/**
 * The store's newer version, for an app that store can update. The Android app
 * from the download link has another key: Google Play never updates it. So an
 * Android app hears of one only once it said that it came from Google Play.
 */
export function storeNews(
  version: string | null,
  place: Place,
  app: Readonly<{ store: "direct" | "play" | null }> | null,
): string | null {
  if (place === "website") return null;
  return place === "iphone" || app?.store === "play" ? version : null;
}

/** The version that waits to be taken, by a name of its own; null for none. */
export function waitingId(facts: Facts): string | null {
  if (ownCopy(facts)) {
    const pending = facts.shell?.live?.pending;
    // While the app tries a new copy, that copy is still named as waiting.
    if (!pending || same(pending.sha, facts.own)) return null;
    return pending.version || pending.sha;
  }
  if (!facts.own || !facts.served || same(facts.own, facts.served)) return null;
  return facts.served;
}

export function wayOf(facts: Facts): Way {
  if (!ownCopy(facts)) return "reload";
  if (facts.shell?.can.restart) return "swap";
  return facts.closes ? "close" : "hand";
}

/** The app read this release's manifest and can't use it. No internet and a
 *  broken download are not among them: the app tries those again by itself. */
const BROKEN = /^(?:older|refused_(?!before$).+)$/;

export function kindOf(facts: Facts): Kind {
  if (facts.storeVersion) return "store";
  if (waitingId(facts)) return "waiting";
  if (facts.failed) return "failed";
  // Nothing is claimed before one answer.
  if (!facts.served)
    return facts.checking || facts.checkedAt === null ? "checking" : "failed";
  if (same(facts.own, facts.served)) return "newest";
  // These pages don't say which they are: nothing to compare.
  if (!ownCopy(facts) || !facts.own) return "failed";
  if (fixedCopy(facts)) return "old";
  const last = facts.shell?.live?.lastResult ?? "";
  if (last === "needs_native") return "old";
  if (last === "rolled_back" || last === "refused_before") return "held";
  if (last === "carried") {
    // The app brought newer pages than the server's release, unless that
    // release was made after the app.
    const { builtAt } = facts.shell!;
    if (builtAt && facts.servedAt && facts.servedAt <= builtAt) return "newest";
  }
  return BROKEN.test(last) ? "failed" : "downloading";
}

export type Said = Readonly<{
  title: string;
  line: string;
  /** What the button does; null shows none. */
  action: { label: string; does: "take" | "store" | "check" } | null;
}>;

const STORE: Record<Place, string> = {
  android: "Google Play",
  iphone: "the App Store",
  website: "",
};

/** The one state of the page, in large words, with its one line and button. */
export function say(kind: Kind, facts: Facts): Said {
  const way = wayOf(facts);
  switch (kind) {
    case "store":
      return {
        title:
          facts.place === "iphone"
            ? "A new app is on the App Store"
            : "A new app is on Google Play",
        line: `It takes a minute on ${STORE[facts.place] || "your phone"}. You stay signed in.`,
        action: { label: "Update", does: "store" },
      };
    case "waiting":
      return {
        title: "New version is ready",
        line:
          way === "hand"
            ? "Close the app fully, then open it again."
            : way === "close"
              ? "The app closes. Open it again and the new version is there."
              : "It takes a few seconds. You stay on this screen.",
        action: way === "hand" ? null : { label: "Update now", does: "take" },
      };
    case "downloading":
      return {
        title: "A new version is on its way",
        line: "The app downloads it by itself. Keep using it.",
        action: { label: "Check now", does: "check" },
      };
    case "old":
      return facts.from === "play"
        ? {
            title: "Your app is out of date",
            line: "The newest version needs a newer app. Look for an update on Google Play.",
            action: { label: "Open Google Play", does: "store" },
          }
        : {
            title: "Your app is out of date",
            line: "The newest version needs a newer app. Ask your company for it.",
            action: { label: "Check now", does: "check" },
          };
    case "held":
      return {
        title: "You have the last good version",
        line: "A newer one didn’t start well here, so the app went back. The next one comes by itself.",
        action: { label: "Check now", does: "check" },
      };
    case "failed":
      return {
        title: "Couldn’t check",
        line: facts.offline
          ? "Look at your internet, then try again."
          : "Try again in a few minutes. The app works as it is.",
        action: { label: "Try again", does: "check" },
      };
    case "checking":
      return {
        title: "Checking for updates",
        line: "This takes a moment.",
        action: null,
      };
    case "newest":
      return {
        title: "You have the newest version",
        line: "New versions come by themselves.",
        action: { label: "Check now", does: "check" },
      };
  }
}

/** "Checked just now", "Checked 12 min ago", "Checked yesterday". */
export function checkedWords(at: number | null, now: number): string | null {
  if (at === null) return null;
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "Checked just now";
  if (minutes < 60) return `Checked ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Checked ${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "Checked yesterday" : `Checked ${days} days ago`;
}
