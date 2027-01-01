"use client";

/**
 * Which list Leads shows. A tap on the switch is remembered for this person in
 * this company on this device. A link that names a list shows it and changes
 * nothing; one that names a sales list or only filters is about Sales.
 */

import { useCallback, useState } from "react";

import { listWords } from "../list-address";
import { NUDGE_PARAM } from "../nudge-card";
import { NO_LISTS, otherLists, type ListCount } from "./lists";

const STORE = "sx:leads-list:";

export function rememberedList(person: string): string | null {
  try {
    return window.localStorage.getItem(STORE + person) || null;
  } catch {
    return null;
  }
}

function remember(person: string, key: string | null) {
  try {
    if (key) window.localStorage.setItem(STORE + person, key);
    else window.localStorage.removeItem(STORE + person);
  } catch {
    // Storage blocked: the choice lasts for this visit.
  }
}

/** The list an address asks for: a key, null for Sales, undefined when it says
 *  nothing and the person's own choice stands. */
export function listAsked(address: string): string | null | undefined {
  const params = new URLSearchParams(address);
  const named = params.get("pipeline");
  if (named) return named;
  return listWords(address) || params.has(NUDGE_PARAM) ? null : undefined;
}

export type OpenList = {
  /** Every list this person may open, Sales first; [] with only sales. */
  lists: readonly ListCount[];
  /** The one on screen; null is Sales. */
  list: (ListCount & { key: string }) | null;
  /** One was asked for, and whether it is there is not known yet. */
  waits: boolean;
};

export function useOpenList({
  person,
  address,
  picked,
}: {
  /** Person and company: another one opens its own list. */
  person: string;
  address: string;
  /** Picked on screen, before the address says it; undefined: nothing was. */
  picked: string | null | undefined;
}): OpenList & {
  /** The lists as the server says them; null while it has not answered. */
  know: (lists: readonly ListCount[] | null) => void;
  keep: (key: string | null) => void;
} {
  const [known, setKnown] = useState<{
    person: string;
    said: readonly ListCount[];
  } | null>(null);
  const [own, setOwn] = useState(() => ({
    person,
    key: rememberedList(person),
  }));
  if (own.person !== person) setOwn({ person, key: rememberedList(person) });
  const mine = own.person === person ? own.key : null;
  const lists = known?.person === person ? known.said : null;
  const asked = picked === undefined ? listAsked(address) : picked;
  const wanted = asked === undefined ? mine : asked;
  const list = wanted
    ? (otherLists(lists).find((item) => item.key === wanted) ?? null)
    : null;
  const know = (next: readonly ListCount[] | null) => {
    if (next && (known?.person !== person || known.said !== next))
      setKnown({ person, said: next });
  };
  const keep = useCallback(
    (key: string | null) => {
      remember(person, key);
      setOwn({ person, key });
    },
    [person],
  );
  return {
    lists: otherLists(lists).length ? (lists ?? NO_LISTS) : NO_LISTS,
    list,
    waits: !!wanted && lists === null,
    know,
    keep,
  };
}
