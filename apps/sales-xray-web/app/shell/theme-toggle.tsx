"use client";

import { Moon, Sun } from "lucide-react";

import { applyTheme, type ThemePreference } from "../lightbox/theme";
import { useTheme } from "../lightbox/theme-provider";
import styles from "./theme-toggle.module.css";

// Light and Dark only (owner, 26 Oct 2026); an old System reads as Light.
const NEXT: Record<ThemePreference, ThemePreference> = {
  system: "dark",
  light: "dark",
  dark: "light",
};

const LABEL: Record<ThemePreference, string> = {
  system: "Light",
  light: "Light",
  dark: "Dark",
};

/** The New layout on a computer, with motion allowed. */
function calmDesktop(): boolean {
  try {
    return (
      document.documentElement.dataset.ui === "calm" &&
      window.matchMedia("(min-width: 900px)").matches &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  } catch {
    return false;
  }
}

/** Which spread is the latest: a quick second press keeps its own circle. */
let spreads = 0;

/**
 * Top-bar theme switch: Light and Dark. It renders only where the theme
 * control is enabled, so production stays light until the theme matrix passes.
 */
export function ThemeToggle() {
  const theme = useTheme();
  if (!theme) return null;
  const Icon = theme.preference === "dark" ? Moon : Sun;
  const next = NEXT[theme.preference];
  const label = `Theme: ${LABEL[theme.preference]}. Switch to ${LABEL[next]}.`;
  return (
    <button
      data-sx-feature="shell_theme_toggle"
      type="button"
      className={styles.toggle}
      onClick={(event) => {
        const flip = () => theme.setPreference(next);
        if (!calmDesktop()) {
          flip();
          return;
        }
        // The New layout on a computer (owner, 15 Dec 2026: "respond
        // instantly … the theme switch itself animated"): the page takes the
        // new theme at once and it spreads from the button in a circle.
        const box = event.currentTarget.getBoundingClientRect();
        const root = document.documentElement;
        root.style.setProperty("--theme-x", `${box.left + box.width / 2}px`);
        root.style.setProperty("--theme-y", `${box.top + box.height / 2}px`);
        const now = () => {
          applyTheme(root, next, next === "dark" ? "dark" : "light");
          flip();
        };
        const start = (
          document as Document & {
            startViewTransition?: (
              update: () => void,
            ) => { finished?: Promise<unknown> } | undefined;
          }
        ).startViewTransition;
        if (typeof start !== "function") {
          now();
          return;
        }
        // The circle belongs to the theme: a page that changes for another
        // reason (a call is chosen or sent) doesn't spread from a corner.
        const mine = ++spreads;
        const over = () => {
          if (mine === spreads) root.removeAttribute("data-theme-spread");
        };
        root.setAttribute("data-theme-spread", "");
        const spread = start.call(document, now);
        void Promise.resolve(spread?.finished).then(over, over);
      }}
      aria-label={label}
      title={label}
    >
      <Icon
        key={theme.preference}
        className={styles.icon}
        size={18}
        aria-hidden="true"
      />
    </button>
  );
}
