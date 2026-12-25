"use client";

/**
 * The price question after a call in the company's own words ("What budget did
 * they say?"): the server knows them once the company said what it sells. Read
 * beside the page and kept with what this device showed last, so the question
 * opens with them; until then, and where nothing is known, it is the usual one.
 */
import { useEffect } from "react";

import { identityOf } from "../calls-cache";
import { keepData, useKept } from "../shell/kept-data";
import { useWorkspaceAccess } from "../workspace-access";
import { deskRequest } from "./leads-client";

export type TradeWords = {
  ask: string;
  /** The answer that fits the trade first; null: none does. */
  said: "budget" | "quoted" | null;
};

const NAME = "trade-words";
/** The words change when the owner answers again, which is rare. */
const AGAIN_MS = 5 * 60_000;
let last: { owner: string; at: number } | null = null;

type Kept = { words: TradeWords | null };

function wordsOf(raw: unknown): TradeWords | null {
  const { ask, said } = (raw ?? {}) as Record<string, unknown>;
  if (typeof ask !== "string" || !ask.trim() || ask.length > 80) return null;
  return {
    ask: ask.trim(),
    said: said === "budget" || said === "quoted" ? said : null,
  };
}

/** The words known now, or null. `asked`: the question can come up here. */
export function useTradeWords(asked: boolean): TradeWords | null {
  const owner = identityOf(useWorkspaceAccess()?.context);
  const kept = useKept<Kept>(asked ? owner : null, NAME);
  useEffect(() => {
    if (!asked || !owner) return;
    if (last?.owner === owner && Date.now() - last.at < AGAIN_MS) return;
    const mine = { owner, at: Date.now() };
    last = mine;
    // Not stopped with the page: the next question has the words then.
    deskRequest<unknown>("/company-profile/words").then(
      (answer) => {
        // Another company or person meanwhile: theirs are not these.
        if (last === mine)
          keepData<Kept>(owner, NAME, { words: wordsOf(answer) });
      },
      () => {
        // Asked again with the next lead; the usual words stand.
        if (last === mine) last = null;
      },
    );
  }, [asked, owner]);
  return kept?.words ?? null;
}

/** Tests only: nothing was asked yet. */
export function forgetTradeWords() {
  last = null;
}
