"use client";

/**
 * The small pop-up of a new version: it rises like Home's explain sheet, says
 * one thing in large words and at most three short lines, and goes with a tap.
 */
import { ArrowDownToLine, Check, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../ui/kit";
import { oneGreen } from "../ui/one/one";
import { Sheet } from "../ui/sheet";
import styles from "./update-sheet.module.css";

export type Popup =
  | { kind: "arrived"; lines: readonly string[] }
  | { kind: "ready"; line: string; takes: boolean }
  | { kind: "store"; title: string; line: string };

const TITLE = {
  arrived: "Sales XRay is updated",
  ready: "New version is ready",
};

export function UpdateSheet({
  popup,
  open,
  onClose,
  onGo,
}: {
  popup: Popup;
  open: boolean;
  onClose: () => void;
  /** See it, Update now, Update. */
  onGo: () => void;
}) {
  const title = popup.kind === "store" ? popup.title : TITLE[popup.kind];
  const Icon =
    popup.kind === "arrived"
      ? Check
      : popup.kind === "ready"
        ? RefreshCw
        : ArrowDownToLine;
  let words: ReactNode;
  if (popup.kind === "arrived")
    words = (
      <ul className={styles.lines}>
        {popup.lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    );
  else words = <p className={styles.line}>{popup.line}</p>;
  const go =
    popup.kind === "arrived"
      ? "See it"
      : popup.kind === "store"
        ? "Update"
        : popup.takes
          ? "Update now"
          : null;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      hideTitle
      closeButton={false}
      wide="center"
      {...oneGreen(styles.sheet)}
      data-sx-feature="updates_popup"
    >
      <div className={styles.body} data-update-popup={popup.kind}>
        <span className={styles.haze} aria-hidden="true" />
        <span className={styles.mark} aria-hidden="true">
          <Icon size={24} strokeWidth={2.4} />
        </span>
        <h2 className={styles.title} aria-hidden="true">
          {title}
        </h2>
        {words}
        <div className={styles.buttons}>
          {go ? (
            <Button
              variant="primary"
              className={styles.button}
              data-sx-feature={`updates_popup_${popup.kind}_go`}
              onClick={onGo}
            >
              {go}
            </Button>
          ) : null}
          <Button
            className={styles.button}
            data-sx-feature={`updates_popup_${popup.kind}_close`}
            onClick={onClose}
          >
            {popup.kind === "arrived" || !go ? "OK" : "Later"}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
