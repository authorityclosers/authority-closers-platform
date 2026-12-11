"use client";

import { useEffect, useState } from "react";

import { fetchProspectsList } from "../../prospects-client";
import { OLDER_CHANGED } from "../../shell/calm/older/older-client";
import { onLeadMoved } from "../lead-moves";
import { LEAD_ADDED_EVENT } from "../lead-handoff";
import { readLeads, readSides, type LeadSide } from "../leads-client";
import { SHELF_CHANGED, UNDONE_EVENT } from "../manage-bar";
import { readShelf } from "../shelf-client";

type Counts = Record<string, number | undefined>;
const EMPTY: Counts = {};

export function useCalmLeadCounts({
  identity,
  scope,
  side,
  canTest,
  canBin,
}: {
  identity: string | null;
  scope: "mine" | "team";
  side: LeadSide | null;
  canTest: boolean;
  canBin: boolean;
}): Counts {
  const key = identity
    ? JSON.stringify([identity, scope, side, canTest, canBin])
    : null;
  const [answer, setAnswer] = useState<{ key: string; counts: Counts } | null>(
    null,
  );

  useEffect(() => {
    if (!key) return;
    let controller: AbortController | undefined;
    const load = () => {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      const sides = readSides(scope, signal, true);
      const work = sides
        .catch(() => null)
        .then((counts) =>
          readLeads(
            {
              scope,
              more: {
                fresh: "1",
                side:
                  side ??
                  (counts &&
                  counts.inbound.leads === 0 &&
                  counts.cold.imported > 0
                    ? "cold"
                    : "inbound"),
                view: "all",
              },
            },
            signal,
          ),
        );
      void Promise.allSettled([
        sides,
        work,
        canTest ? readLeads({ scope, test: true }, signal) : null,
        scope === "team" ? readShelf("archived", 0, signal) : null,
        canBin ? readShelf("bin", 0, signal) : null,
        fetchProspectsList({ signal }),
      ]).then(([sides, work, test, archived, bin, found]) => {
        if (signal.aborted) return;
        const counts =
          work.status === "fulfilled" ? work.value.view_counts : undefined;
        setAnswer({
          key,
          counts: {
            older: sides.status === "fulfilled" ? sides.value.older : undefined,
            "to-call": counts?.to_call,
            never: counts?.never_called,
            "follow-ups": counts?.follow_ups_today,
            all: counts?.all,
            test: test.status === "fulfilled" ? test.value?.total : undefined,
            archived:
              archived.status === "fulfilled"
                ? archived.value?.total
                : undefined,
            bin: bin.status === "fulfilled" ? bin.value?.total : undefined,
            found: found.status === "fulfilled" ? found.value.total : undefined,
          },
        });
      });
    };
    load();
    const stop = onLeadMoved(load);
    const events = [
      OLDER_CHANGED,
      UNDONE_EVENT,
      LEAD_ADDED_EVENT,
      SHELF_CHANGED,
    ];
    events.forEach((event) => window.addEventListener(event, load));
    return () => {
      controller?.abort();
      stop();
      events.forEach((event) => window.removeEventListener(event, load));
    };
  }, [key, scope, side, canTest, canBin]);
  return answer && key === answer.key ? answer.counts : EMPTY;
}
