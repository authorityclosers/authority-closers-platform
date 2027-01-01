"use client";

import { useSyncExternalStore } from "react";
import { isCompanyApp, keepInAppMark } from "./in-app";

export { isCompanyApp, isCompanyAppUserAgent } from "./in-app";

const subscribe = (listener: () => void) => keepInAppMark(window, listener);

export function useCompanyApp(): boolean {
  return useSyncExternalStore(subscribe, isCompanyApp, () => false);
}
