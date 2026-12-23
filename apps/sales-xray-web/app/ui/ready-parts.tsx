"use client";

import { useEffect } from "react";

import { useQuiet } from "../shell/quiet";
import { savingData } from "../shell/route-prefetch";
import type { Loads } from "./late";

/**
 * Fetches the parts a tap on this page asks for before the tap: draw it once
 * the page itself is on screen. It waits until the page is quiet, and leaves a
 * device that saves data alone. `parts` is one list for the life of the page.
 */
export function ReadyParts({ parts }: { parts: readonly Loads[] }) {
  const quiet = useQuiet();
  useEffect(() => {
    if (!quiet || process.env.NODE_ENV === "test" || savingData()) return;
    for (const part of parts) void part.load();
  }, [quiet, parts]);
  return null;
}
