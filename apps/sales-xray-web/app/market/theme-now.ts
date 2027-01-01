import { useSyncExternalStore } from "react";

const read = () =>
  document.documentElement.dataset.theme === "dark" ? "dark" : "light";
const watch = (told: () => void) => {
  const seen = new MutationObserver(told);
  seen.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => seen.disconnect();
};

/** The theme the page shows, as it changes. */
export const useThemeNow = (): "dark" | "light" =>
  useSyncExternalStore(watch, read, () => "dark");
