"use client";

/**
 * One long talk, for minutes: the phone's own speech to text, started again by
 * itself each time it ends after a pause, until he stops. In Chrome and Safari
 * the words show while he speaks; Android's app gives each stretch once he
 * pauses. Our code sends and keeps no audio, and the words stay on this phone
 * until he keeps them.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  microphoneOn,
  speechAvailable,
  speechOf,
  type Recognition,
} from "./use-dictation";

/** Ten minutes or about two thousand words are one talk. */
export const MOST_SECONDS = 600;
export const MOST_LETTERS = 12_000;
/** Nothing said for this long, and it waits for him. */
export const QUIET_MS = 25_000;
/** An end this soon with nothing heard is a microphone that does not work. */
const DEAD_MS = 1_200;
const DEAD_ENDS = 3;
/** Words still on their way after Stop have this long. */
const LAST_WORDS_MS = 1_500;

/** Why it stopped by itself. */
export type Paused =
  | "quiet"
  | "offline"
  | "blocked"
  | "failed"
  | "language"
  | "away"
  | "full";

type Result = ArrayLike<{ transcript: string }> & { isFinal?: boolean };

const joined = (lines: readonly string[]) =>
  lines.reduce((sum, line) => sum + line.length + 1, 0);
const tidy = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * What one stretch of listening heard. Android repeats a result and lengthens
 * it ("we", "we sell", "we sell chairs"): only the longest stays.
 */
export function heardOf(results: ArrayLike<Result>): {
  lines: string[];
  live: string;
} {
  const lines: string[] = [];
  let live = "";
  for (const result of Array.from(results)) {
    const words = tidy(result[0]?.transcript ?? "");
    if (!words) continue;
    // No word on it (the app's own bridge): what it gives is final.
    if (result.isFinal === false) {
      live = words.startsWith(live) ? words : `${live} ${words}`;
      continue;
    }
    const last = lines.at(-1);
    if (last !== undefined && words.startsWith(last))
      lines[lines.length - 1] = words;
    else if (last === undefined || !last.startsWith(words)) lines.push(words);
  }
  return { lines, live };
}

/** The app's own microphone gives words after each pause, never before. */
const inApp = () => "__sxSpeech" in window;
const onAndroid = () => /android/i.test(navigator.userAgent);

export function useLongTalk({
  language,
  begins,
  onWords,
}: {
  language: string;
  /** What was said before, on this phone. */
  begins: readonly string[];
  /** Every new word, to keep it at once. */
  onWords: (lines: readonly string[]) => void;
}) {
  const supported = useSyncExternalStore(
    () => () => {},
    speechAvailable,
    () => false,
  );
  const live = useSyncExternalStore(
    () => () => {},
    () => !inApp(),
    () => true,
  );
  const [lines, setLines] = useState<readonly string[]>(begins);
  /** Being said now: it may still change. */
  const [saying, setSaying] = useState("");
  const [on, setOn] = useState(false);
  const [open, setOpen] = useState(false);
  const [paused, setPaused] = useState<Paused | null>(null);
  const [seconds, setSeconds] = useState(0);

  const tell = useRef(onWords);
  useEffect(() => {
    tell.current = onWords;
  }, [onWords]);
  const run = useRef({
    active: null as Recognition | null,
    wants: false,
    /** Kept before this stretch, and what this stretch adds. */
    before: begins as readonly string[],
    stretch: [] as string[],
    live: "",
    heardAt: 0,
    beganAt: 0,
    dead: 0,
    left: MOST_SECONDS,
    done: [] as ((lines: readonly string[]) => void)[],
    last: 0,
    again: 0,
    /** Listens once more, in the language of now. */
    listen: () => {},
  });

  const show = useCallback(() => {
    const now = run.current;
    const all = [...now.before, ...now.stretch];
    setLines(all);
    setSaying(now.live);
    tell.current(now.live ? [...all, now.live] : all);
  }, []);

  /** This stretch is over: its words are his, also those never made final. */
  const close = useCallback(() => {
    const now = run.current;
    if (now.live) now.stretch.push(now.live);
    now.before = [...now.before, ...now.stretch];
    now.stretch = [];
    now.live = "";
    now.active = null;
    show();
  }, [show]);

  const finish = useCallback(() => {
    const now = run.current;
    window.clearTimeout(now.last);
    window.clearTimeout(now.again);
    const active = now.active;
    if (active) {
      active.onresult = active.onerror = active.onend = active.onstart = null;
      try {
        active.abort();
      } catch {
        // Some WebViews are stopped already.
      }
    }
    now.wants = false;
    close();
    setOn(false);
    setOpen(false);
    for (const done of now.done.splice(0)) done(run.current.before);
  }, [close]);

  /** Ends it once the last words are in; gives back all he said. */
  const stop = useCallback(
    (why: Paused | null = null) =>
      new Promise<readonly string[]>((done) => {
        const now = run.current;
        setPaused(why);
        now.done.push(done);
        now.wants = false;
        if (!now.active) {
          finish();
          return;
        }
        window.clearTimeout(now.last);
        now.last = window.setTimeout(finish, LAST_WORDS_MS);
        try {
          if (now.active.stop) now.active.stop();
          else finish();
        } catch {
          finish();
        }
      }),
    [finish],
  );

  const listen = useCallback(() => {
    const now = run.current;
    const Speech = speechOf();
    if (!Speech) {
      setPaused("failed");
      finish();
      return;
    }
    try {
      const active = new Speech();
      now.active = active;
      now.beganAt = Date.now();
      active.lang = language;
      // Android hears one stretch at a time; asked for more it repeats itself.
      active.continuous = !inApp() && !onAndroid();
      active.interimResults = true;
      active.onresult = (event) => {
        if (now.active !== active) return;
        const heard = heardOf(event.results as ArrayLike<Result>);
        now.stretch = heard.lines;
        now.live = heard.live;
        now.heardAt = Date.now();
        now.dead = 0;
        setOpen(true);
        show();
        if (
          now.wants &&
          joined(now.before) + joined(now.stretch) + now.live.length >=
            MOST_LETTERS
        )
          void stop("full");
      };
      active.onstart = () => {
        if (now.active === active) setOpen(true);
      };
      active.onerror = ((event?: { error?: string }) => {
        if (now.active !== active) return;
        const code = event?.error;
        const why: Paused | null =
          code === "network"
            ? "offline"
            : code === "not-allowed" || code === "service-not-allowed"
              ? "blocked"
              : code === "language-not-supported"
                ? "language"
                : code === "audio-capture"
                  ? "failed"
                  : null;
        // "No speech" and the like: its end follows, and it listens on.
        if (!why) return;
        setPaused(
          why === "offline" || navigator.onLine !== false ? why : "offline",
        );
        finish();
      }) as Recognition["onerror"];
      active.onend = () => {
        if (now.active !== active) return;
        const heard = now.stretch.length > 0 || Boolean(now.live);
        now.dead =
          heard || Date.now() - now.beganAt > DEAD_MS ? 0 : now.dead + 1;
        close();
        if (!now.wants) finish();
        else if (now.dead >= DEAD_ENDS) {
          setPaused(navigator.onLine === false ? "offline" : "failed");
          finish();
        } else now.again = window.setTimeout(() => now.listen(), 60);
      };
      active.start();
    } catch {
      now.active = null;
      setPaused("failed");
      finish();
    }
  }, [language, close, finish, show, stop]);
  useEffect(() => {
    run.current.listen = listen;
  }, [listen]);

  const start = useCallback(() => {
    const now = run.current;
    if (now.wants || now.active) return;
    now.wants = true;
    now.dead = 0;
    now.heardAt = Date.now();
    setPaused(null);
    setOn(true);
    setOpen(false);
    listen();
  }, [listen]);

  /** Typed or changed by hand, while nothing is being said. */
  const write = useCallback(
    (next: readonly string[]) => {
      const now = run.current;
      if (now.active) return;
      now.before = next;
      now.stretch = [];
      show();
    },
    [show],
  );

  // The clock, the quiet and the longest talk.
  useEffect(() => {
    if (!on) return;
    const release = microphoneOn();
    const now = run.current;
    const clock = window.setInterval(() => {
      now.left -= 1;
      setSeconds(MOST_SECONDS - now.left);
      if (!now.wants) return;
      if (now.left <= 0) void stop("full");
      else if (Date.now() - now.heardAt > QUIET_MS) void stop("quiet");
    }, 1000);
    // Another app, or a locked phone, hears nothing: he goes on with a tap.
    const away = () => {
      if (document.hidden && now.wants) void stop("away");
    };
    document.addEventListener("visibilitychange", away);
    // The screen stays on while he talks, where the browser can do that.
    let awake: { release: () => Promise<void> } | null = null;
    let over = false;
    (
      navigator as Navigator & {
        wakeLock?: { request: (kind: "screen") => Promise<typeof awake> };
      }
    ).wakeLock
      ?.request("screen")
      .then((lock) => {
        if (over) void lock?.release();
        else awake = lock;
      })
      .catch(() => {});
    return () => {
      over = true;
      release();
      window.clearInterval(clock);
      document.removeEventListener("visibilitychange", away);
      void awake?.release().catch(() => {});
    };
  }, [on, stop]);

  // Leaving the page: nothing listens on, and no word is lost.
  useEffect(() => {
    const now = run.current;
    return () => {
      window.clearTimeout(now.last);
      window.clearTimeout(now.again);
      now.wants = false;
      const active = now.active;
      now.active = null;
      if (!active) return;
      active.onresult = active.onerror = active.onend = active.onstart = null;
      try {
        active.abort();
      } catch {
        // Stopped already.
      }
    };
  }, []);

  return {
    supported,
    /** Words show while he speaks, not only after a pause. */
    live,
    lines,
    saying,
    on,
    open,
    paused,
    seconds,
    start,
    stop,
    write,
  };
}
