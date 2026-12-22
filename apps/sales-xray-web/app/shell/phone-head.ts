"use client";

/**
 * What a page tells the top bar about itself: a closer name than its address
 * gives (a person, the Bin), where one step up is, or, on a phone, its own
 * Back while it shows a view inside a tab (Leads' tasks and board). The bar
 * draws them (phone-lead.tsx); the last page to say so wins, and a page that
 * leaves takes its words with it.
 */
import {
  useId,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";

export type PhoneHead = {
  title?: string;
  /** One step up, for a page opened from outside the app. */
  up?: string;
  /** Where Back leads, in words ("Leads"), for a screen reader. */
  from?: string;
  /** Back's name in the feature list, where the page has one of its own. */
  feature?: string;
  /** The page's own Back, instead of a step in the history. */
  onBack?: () => void;
  /** One small control of the page, before Search (a view's settings). */
  tools?: ReactNode;
};

type Said = { id: string; head: PhoneHead };

let heads: readonly Said[] = [];
const listeners = new Set<() => void>();

function say(next: readonly Said[]) {
  heads = next;
  for (const run of [...listeners]) run();
}

const subscribe = (run: () => void) => {
  listeners.add(run);
  return () => {
    listeners.delete(run);
  };
};
/** What the page on screen says now (its tests ask, without the bar). */
export const headSaid = () => heads.at(-1)?.head ?? null;
const none = () => null;

/** The page's words for the bar while it shows; null says nothing. */
export function usePhoneHead(head: PhoneHead | null) {
  const id = useId();
  const back = useRef(head?.onBack);
  useLayoutEffect(() => {
    back.current = head?.onBack;
  });
  const shown = head !== null;
  const ownBack = Boolean(head?.onBack);
  const { title, up, from, feature, tools } = head ?? {};
  useLayoutEffect(() => {
    if (!shown) return;
    say([
      ...heads.filter((said) => said.id !== id),
      {
        id,
        head: {
          title,
          up,
          from,
          feature,
          tools,
          onBack: ownBack ? () => back.current?.() : undefined,
        },
      },
    ]);
    return () => say(heads.filter((said) => said.id !== id));
  }, [feature, from, id, ownBack, shown, title, tools, up]);
}

/** What the page on screen says; null on the server and the first paint. */
export function useSaidHead(): PhoneHead | null {
  return useSyncExternalStore(subscribe, headSaid, none);
}
