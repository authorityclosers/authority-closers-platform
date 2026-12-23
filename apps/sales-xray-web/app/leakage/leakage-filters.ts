"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";

import { herePath } from "../plain-path";
import { OVERLAY_DEPTH_KEY } from "../ui/back-close";
import {
  filtersFrom,
  LEAKAGE_PATH,
  leakageQuery,
  putFilters,
  type LeakageFilterValues,
} from "./leakage-client";

/**
 * The filters on screen, and how one is chosen. The address holds them. An open
 * sheet stands on an entry of its own above the page's (back-close.ts), which
 * Back takes away with whatever was written on it: so a choice made there shows
 * at once, and the page's entry gets its address when the sheet has closed.
 */
export function useLeakageFilters(): [
  LeakageFilterValues,
  (next: LeakageFilterValues) => void,
] {
  const here = useSearchParams().toString();
  const asked = useMemo(() => filtersFrom(new URLSearchParams(here)), [here]);
  const [picked, setPicked] = useState<{
    at: string;
    filters: LeakageFilterValues;
  } | null>(null);
  // The address has moved on: it says again what shows.
  if (picked && picked.at !== here) setPicked(null);
  useEffect(() => {
    if (!picked) return;
    const write = () => {
      const depth = (
        window.history.state as Record<string, unknown> | null | undefined
      )?.[OVERLAY_DEPTH_KEY];
      if (typeof depth === "number" && depth > 0) return;
      // Only on the page it was chosen on, never on the one Back went to.
      const { search } = window.location;
      if (
        herePath() === LEAKAGE_PATH &&
        new URLSearchParams(search).toString() === picked.at
      )
        putFilters(picked.filters);
    };
    write();
    let timer = 0;
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(write, 0);
    };
    window.addEventListener("popstate", later);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("popstate", later);
    };
  }, [picked]);
  const choose = useCallback(
    (filters: LeakageFilterValues) =>
      setPicked(
        leakageQuery(filters) === leakageQuery(asked)
          ? null
          : { at: here, filters },
      ),
    [asked, here],
  );
  return [picked?.at === here ? picked.filters : asked, choose];
}
