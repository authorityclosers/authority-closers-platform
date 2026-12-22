/**
 * Which Settings screens are open on a phone, bottom to top, and which way the
 * next move goes. Pure; settings-stack.tsx draws and moves them.
 */
export const SETTINGS_ROOT = "/settings";

/** One spelling for an address: the static preview's end in a slash. */
export const plain = (path: string | null): string =>
  path?.replace(/(.)\/$/, "$1") ?? SETTINGS_ROOT;

export type Entry = {
  key: number;
  path: string;
  /** Drawn from the code here, never from the router (opened by a tap). */
  own: boolean;
};

export type Stack = {
  /** Open screens; the last is on top. */
  entries: readonly Entry[];
  /** Screens left a moment ago, asleep: they open again as they were. */
  kept: readonly Entry[];
  motion: {
    kind: "push" | "pop";
    /** Leaving for good: not kept. */
    forget: boolean;
  } | null;
};

/** How many closed screens stay ready. */
export const KEEP = 5;

/**
 * The profile draws its own head and hides the app's bar while it is in the
 * page (its owner's rule, 18 Dec 2026), so it never stays behind asleep.
 */
const NEVER_KEPT: ReadonlySet<string> = new Set(["/settings/profile"]);

let nextKey = 1;

/** The first screen always has key 0: the same element on every width. */
export function oneScreen(path: string): Stack {
  return { entries: [{ key: 0, path, own: false }], kept: [], motion: null };
}

export const top = (stack: Stack): Entry =>
  stack.entries[stack.entries.length - 1];

/** The screen that will be on top once the move ends. */
export function aim(stack: Stack): Entry {
  return stack.motion?.kind === "pop"
    ? stack.entries[stack.entries.length - 2]
    : top(stack);
}

/** The move is over: a screen that slid away is closed, and kept asleep. */
export function settle(stack: Stack): Stack {
  if (!stack.motion) return stack;
  if (stack.motion.kind === "push") return { ...stack, motion: null };
  const gone = top(stack);
  const kept =
    stack.motion.forget || NEVER_KEPT.has(gone.path)
      ? stack.kept
      : [gone, ...stack.kept.filter((entry) => entry.path !== gone.path)];
  return {
    entries: stack.entries.slice(0, -1),
    kept: kept.slice(0, KEEP),
    motion: null,
  };
}

/** Opens `path` over the screen on top, or goes back to it. */
export function moveTo(
  stack: Stack,
  path: string,
  { forget = false }: { forget?: boolean } = {},
): Stack {
  const now = settle(stack);
  const leaving = top(now);
  if (leaving.path === path) return now;
  const at = now.entries.findIndex((entry) => entry.path === path);
  if (at >= 0)
    return {
      entries: [...now.entries.slice(0, at + 1), leaving],
      kept: now.kept,
      motion: { kind: "pop", forget },
    };
  const again = now.kept.find((entry) => entry.path === path);
  const entry = again ?? { key: nextKey++, path, own: true };
  const kept = now.kept.filter((item) => item !== again);
  // Settings is under every screen, and a section under the screens inside it:
  // going there is always back.
  if (leaving.path.startsWith(`${path}/`))
    return {
      entries: [entry, leaving],
      kept,
      motion: { kind: "pop", forget },
    };
  return {
    entries: [...now.entries, entry],
    kept,
    motion: { kind: "push", forget: false },
  };
}
