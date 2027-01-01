"use client";

/**
 * What to practise next, from one's own reports (GET /v1/me/coaching). It
 * changes with a new report only, and the read goes through all of them: once
 * read it stands for the day, until there is one more.
 */
import { useEffect, useState } from "react";

import {
  isCallCoaching,
  isTeamCoaching,
  readCoaching,
} from "../coaching/coaching-read";
import { onWorkspaceChange } from "../workspace-change";
import { keepHome, useHomeKept } from "./home-load";

export type OwnPractice = {
  /** So many reports there were. */
  ready: number;
  /** What it is about and what to do; null: the reports don't show one yet. */
  focus: { label: string; todo: string } | null;
};

const KEY = "panel:practice";
/** The page's own reads go first, and what this device kept is here by then. */
const AFTER_MS = 500;

/** Null while it is read; "failed" where nothing was kept either. */
export function useOwnPractice(ready: number): OwnPractice | "failed" | null {
  const before = useHomeKept<OwnPractice>(KEY);
  const [answer, setAnswer] = useState<OwnPractice | "failed" | null>(null);
  const known = answer && answer !== "failed" ? answer : before;
  const fresh = known?.ready === ready;
  useEffect(() => {
    if (fresh) return;
    const gone = new AbortController();
    const forget = onWorkspaceChange(() => gone.abort());
    const timer = window.setTimeout(() => {
      void readCoaching(null, { signal: gone.signal }).then(({ data }) => {
        if (gone.signal.aborted) return;
        if (!data || isCallCoaching(data) || isTeamCoaching(data))
          return setAnswer("failed");
        const practice: OwnPractice = {
          ready,
          focus: data.focus && {
            label: data.focus.label,
            todo: data.mission?.behavior ?? data.focus.explanation,
          },
        };
        setAnswer(practice);
        keepHome(KEY, practice);
      });
    }, AFTER_MS);
    return () => {
      window.clearTimeout(timer);
      forget();
      gone.abort();
    };
  }, [fresh, ready]);
  return known ?? answer;
}
