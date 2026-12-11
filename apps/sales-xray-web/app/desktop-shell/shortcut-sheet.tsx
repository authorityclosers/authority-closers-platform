"use client";

import { X } from "lucide-react";
import { FindDialog } from "./find-dialog";
import styles from "./find.module.css";

const SHORTCUTS = [
  ["Search Sales X-Ray", "Ctrl / ⌘ K"],
  ["Open search outside a field", "/"],
  ["Toggle the side panel", "["],
  ["Switch workspace", "Ctrl Shift O"],
  ["Open the New menu", "N"],
  ["Report a problem", "Ctrl / ⌘ B"],
  ["Show keyboard shortcuts", "?"],
];

export function ShortcutSheet({ close }: { close: () => void }) {
  return (
    <FindDialog
      label="Keyboard shortcuts"
      close={close}
      className={styles.shortcuts}
    >
      <header className={styles.launcherHead}>
        <h2>Keyboard shortcuts</h2>
        <button
          type="button"
          data-find-focus=""
          aria-label="Close keyboard shortcuts"
          onClick={close}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <dl>
        {SHORTCUTS.map(([name, keys]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>
              <kbd>{keys}</kbd>
            </dd>
          </div>
        ))}
      </dl>
    </FindDialog>
  );
}
