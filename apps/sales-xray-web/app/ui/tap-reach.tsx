"use client";

import { watchTapReach } from "@ac/ui/kit/tap-reach";
import { useEffect } from "react";

/** React marks each element it owns; one the server drew has no mark until
 *  its part of the page has been taken over (parts are, one after another). */
export const ownedByApp = (control: Element): boolean =>
  Object.keys(control).some((key) => key.startsWith("__reactProps$"));

/** Every control answers a 48 px tap on a touch screen (kit/tap-reach.ts); mounted once in the root layout. */
export function TapReach() {
  useEffect(() => watchTapReach(document.body, ownedByApp), []);
  return null;
}
