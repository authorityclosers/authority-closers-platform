"use client";

/**
 * Whose words stand in a reply box. What AI (or a ready answer) put there belongs
 * to the message it answers: a newer draft takes its place, and it leaves when
 * they write again, change that message, or somebody else has answered. The
 * moment a person changes it, it is theirs: nothing ever takes it away, and the
 * box only says that it was written for their earlier message. The same box
 * stands in Chats and on the lead's page, kept on this device under one key.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { keepDraft, readDraft, wordsLeft } from "../leads/drafts";
import type { ChatMessage } from "./chats-client";
import { askedWith, type Said as Words } from "./said";

type Said = Words &
  Partial<Pick<ChatMessage, "what" | "status" | "auto" | "commandId">>;

/** The message an answer is for, as it stood when the answer was written. */
export type About = {
  id: string;
  /** Its words (said.ts); null: this screen hasn't shown it yet. */
  asked: string | null;
  /** Our newest message after it: a later one answers it. */
  out: string | null;
};
export type Box = {
  text: string;
  /** The words that aren't a person's, and what they answer. */
  ai: (About & { words: string }) | null;
};

const EMPTY: Box = { text: "", ai: null };

/** What WhatsApp only hints at (an edit alone, a new number, something it
 *  doesn't pass on) is no message of theirs that waits. */
const HINTS = new Set(["edit", "number", "unshown", "revoked"]);

/** One of theirs that still stands: it can wait for an answer. */
export const asks = (one: Said) =>
  one.direction === "in" && !one.deleted && !HINTS.has(one.what ?? "");

/** The newest message of theirs that asks for an answer. */
const newestOf = (messages: readonly Said[]) => messages.findLast(asks);

/** Our newest answer after that message: not one that failed, nor an automatic
 *  greeting. `mine` are still on their way from here. */
function answerAfter(
  messages: readonly Said[],
  id: string,
  mine: ReadonlySet<string>,
): string | null {
  const from = messages.findIndex((one) => one.id === id);
  return (
    messages
      .slice(from + 1)
      .findLast(
        (one) =>
          one.direction === "out" &&
          one.status !== "failed" &&
          (!one.auto || one.auto.startsWith("ai")) &&
          !mine.has(one.commandId ?? ""),
      )?.id ?? null
  );
}

const NONE: ReadonlySet<string> = new Set();

/** What an answer written now is for; `id` where the server named the message. */
export function aboutNow(
  messages: readonly Said[],
  id: string | undefined = newestOf(messages)?.id,
  mine: ReadonlySet<string> = NONE,
): About | null {
  if (!id) return null;
  const here = messages.some((one) => one.id === id);
  return {
    id,
    asked: here ? askedWith(messages, id) : null,
    out: here ? answerAfter(messages, id, mine) : null,
  };
}

/** Why an answer is old: they wrote again (or other words), or it was answered. */
export type Late = "wrote" | "answered" | null;
/** Where a draft went: into the box, or above it to be looked at ("beside"); or
 *  why it stays out. */
export type Put = Late | "beside";
/** Said in place of a draft that came for a message that doesn't wait now. */
export const LATE_WORDS: Record<NonNullable<Late>, string> = {
  wrote: "They wrote again. Tap Suggest for a new answer.",
  answered: "They have an answer already, so the draft was left out.",
};
export function outdated(
  about: About,
  messages: readonly Said[],
  mine: ReadonlySet<string> = NONE,
): Late {
  const there = messages.find((one) => one.id === about.id);
  // Not on this screen yet: nothing to say about it.
  if (!there && about.asked === null) return null;
  const newest = newestOf(messages);
  if (newest ? newest.id !== about.id : there?.deleted) return "wrote";
  if (
    there &&
    about.asked !== null &&
    askedWith(messages, about.id) !== about.asked
  )
    return "wrote";
  const out = there ? answerAfter(messages, about.id, mine) : null;
  return about.asked !== null && out && out !== about.out ? "answered" : null;
}

/** The box holds AI's words as they came, alone. */
export const untouched = ({ text, ai }: Box): boolean =>
  !!ai && text.trim() === ai.words.trim();

/** What a person wrote before AI's words, where those still stand as they came;
 *  null: they are not there any more, or somebody went on with them. */
function before({ text, ai }: Box): string | null {
  if (!ai) return null;
  if (text.trim() === ai.words.trim()) return "";
  const end = `\n${ai.words}`;
  return text.endsWith(end) ? text.slice(0, -end.length) : null;
}

/** The box holds an answer from AI that somebody changed: another draft would say
 *  nearly the same twice there, so it is shown above the box first. The same
 *  words again are no other draft. */
export const standsBeside = (box: Box, words: string): boolean =>
  !!box.ai &&
  !!box.text.trim() &&
  before(box) === null &&
  box.ai.words.trim() !== words.trim() &&
  !box.text.includes(words.trim());

/** A draft for the box: in place of the last one, under a person's own words. */
export function withDraft(box: Box, words: string, about: About | null): Box {
  const head = before(box) ?? box.text;
  const ai = about && { ...about, words };
  if (!head.trim()) return { text: words, ai };
  // Asked again, the same words come back: they stand there already, as they
  // came or with a word changed.
  if (head.includes(words.trim()) || box.ai?.words.trim() === words.trim())
    return { text: box.text, ai };
  return { text: `${head.trimEnd()}\n${words}`, ai };
}

/** At least a third of AI's words are still there: an answer somebody changed,
 *  not one of their own. */
function stillFrom(text: string, words: string): boolean {
  const have = new Set(text.toLowerCase().split(/\s+/));
  const were = words.toLowerCase().split(/\s+/).filter(Boolean);
  return were.filter((word) => have.has(word)).length * 3 >= were.length;
}

/** The box as somebody left it with the keyboard. */
export const typed = ({ ai }: Box, text: string): Box => ({
  text,
  ai: ai && text.trim() && stillFrom(text, ai.words) ? ai : null,
});

/** The box once the chat has moved on; the same one while nothing changed. */
export function settled(
  box: Box,
  messages: readonly Said[],
  mine: ReadonlySet<string> = NONE,
): Box {
  const { ai } = box;
  if (!ai) return box;
  if (!outdated(ai, messages, mine)) {
    if (ai.asked !== null) return box;
    // The message it answers is on the screen now.
    const now = aboutNow(messages, ai.id, mine);
    return now?.asked ? { ...box, ai: { ...ai, ...now } } : box;
  }
  const head = before(box);
  return head === null ? box : head.trim() ? { text: head, ai: null } : EMPTY;
}

const ABOUT = ":ai";

function readBox(key: string, oldKey?: string): Box {
  const text = readDraft(key) || (oldKey ? readDraft(oldKey) : "");
  if (!text) return EMPTY;
  try {
    const ai = JSON.parse(readDraft(key + ABOUT) || "null") as Box["ai"];
    return {
      text,
      ai:
        typeof ai?.words === "string" && typeof ai.id === "string"
          ? {
              words: ai.words,
              id: ai.id,
              asked: ai.asked ?? null,
              out: ai.out ?? null,
            }
          : null,
    };
  } catch {
    return { text, ai: null };
  }
}

const never = () => () => undefined;

/**
 * The reply box of one chat. `messages` are the server's, oldest first (none
 * while they load); `mine` the ids of sends still on their way from here.
 */
export function useReplyBox(
  key: string,
  messages: readonly Said[] | null | undefined,
  { oldKey, mine = NONE }: { oldKey?: string; mine?: ReadonlySet<string> } = {},
) {
  const hydrated = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  const [held, setHeld] = useState<{ key: string | null; box: Box }>({
    key: null,
    box: EMPTY,
  });
  // Told to whoever asks for a draft: what stood there has left by itself.
  const [left, setLeft] = useState(0);
  // A newer draft beside words somebody changed (other-draft.tsx).
  const [other, setOther] = useState<{
    key: string;
    words: string;
    about: About | null;
  } | null>(null);
  if (hydrated && held.key !== key) setHeld({ key, box: readBox(key, oldKey) });
  else if (held.key === key && messages) {
    const next = settled(held.box, messages, mine);
    if (next !== held.box) {
      setHeld({ key, box: next });
      if (!next.ai) setLeft(left + 1);
    }
  }
  const { box } = held;
  // It goes with the words it stood beside, and with the message it answers.
  if (
    other &&
    (other.key !== key ||
      !box.text.trim() ||
      (other.about && messages && outdated(other.about, messages, mine)))
  )
    setOther(null);
  useEffect(() => {
    if (held.key !== key) return;
    keepDraft(key, box.text);
    keepDraft(
      key + ABOUT,
      box.ai && box.text.trim() ? JSON.stringify(box.ai) : "",
    );
    if (oldKey && oldKey !== key) keepDraft(oldKey, "");
  }, [key, oldKey, held.key, box]);
  const latest = useRef({ messages, mine, box });
  useEffect(() => {
    latest.current = { messages, mine, box };
  });
  const change = useCallback(
    (next: (now: Box) => Box) =>
      setHeld((now) => ({ ...now, box: next(now.box) })),
    [],
  );
  const late = useCallback((about: About | null) => {
    const { messages: now, mine: going } = latest.current;
    return about && now ? outdated(about, now, going) : null;
  }, []);
  return {
    text: box.text,
    /** Nobody has touched what stands there: it is AI's, as it came. */
    untouched: untouched(box),
    /** Some of it came from AI. */
    fromAi: box.ai !== null,
    /** A person's changed answer, and they have written again since. */
    earlier:
      !!box.ai && !!messages && outdated(box.ai, messages, mine) === "wrote",
    /** Counts up each time an answer left by itself. */
    left,
    write: useCallback(
      (text: string) => change((now) => typed(now, text)),
      [change],
    ),
    /** A ready message joins what is there; it never replaces it. */
    join: useCallback(
      (words: string) =>
        change((now) =>
          typed(
            now,
            now.text.trim() ? `${now.text.trimEnd()}\n${words}` : words,
          ),
        ),
      [change],
    ),
    /** Why an answer that was asked for comes too late; null: it doesn't. */
    late,
    /** Puts it in, or beside an answer somebody changed; not at all where it
     *  comes too late: the reason then. */
    draft: useCallback(
      (words: string, about: About | null): Put => {
        const reason = late(about);
        if (reason) return reason;
        if (standsBeside(latest.current.box, words)) {
          setOther({ key, words, about });
          return "beside";
        }
        setOther(null);
        change((was) => withDraft(was, words, about));
        return null;
      },
      [change, late, key],
    ),
    /** The newer draft beside the words in the box. */
    other: other?.words ?? null,
    /** It takes their place. */
    useOther: () => {
      if (!other) return;
      const { words, about } = other;
      change(() => ({ text: words, ai: about && { ...about, words } }));
      setOther(null);
    },
    dropOther: () => setOther(null),
    /** Sent: what was typed on in the meantime stays. */
    sent: useCallback(
      (words: string) =>
        change((now) => ({ text: wordsLeft(now.text, words), ai: null })),
      [change],
    ),
    /** One of ours went from here: it is no answer of somebody else's. */
    went: useCallback(
      (chat: readonly Said[]) =>
        change((now) =>
          now.ai
            ? {
                ...now,
                ai: { ...now.ai, out: answerAfter(chat, now.ai.id, NONE) },
              }
            : now,
        ),
      [change],
    ),
  };
}
