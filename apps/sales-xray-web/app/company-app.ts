import { useSyncExternalStore } from "react";
import { isCompanyAppUserAgent, keepInAppMark } from "./in-app";

export { isCompanyAppUserAgent };

export function isCompanyApp(): boolean {
  return (
    typeof window !== "undefined" &&
    isCompanyAppUserAgent(window.navigator.userAgent)
  );
}

const subscribe = (listener: () => void) => keepInAppMark(window, listener);

export function useCompanyApp(): boolean {
  return useSyncExternalStore(subscribe, isCompanyApp, () => false);
}
