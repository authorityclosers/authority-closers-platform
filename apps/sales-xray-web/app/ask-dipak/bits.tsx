"use client";

/** Small parts Ask Dipak's screens share: links that move in place, the breadcrumb, saving. */

import type { MouseEvent, ReactNode } from "react";

import { notify } from "../notice-center";
import { usePhoneHead } from "../shell/phone-head";
import styles from "./ask-dipak.module.css";
import { AskIcon } from "./icons";
import { viewHref, type AskView } from "./nav";
import { setItem } from "./progress";

export type Open = (view: AskView) => void;

/** A row or card that opens a screen: a real link, moved in place. */
export function ScreenButton({
  view,
  open,
  className,
  children,
  label,
}: {
  view: AskView;
  open: Open;
  className: string;
  children: ReactNode;
  label?: string;
}) {
  return (
    <a
      data-sx-feature="askdipak_bits_link_open"
      className={className}
      href={viewHref(view)}
      aria-label={label}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        open(view);
      }}
    >
      {children}
    </a>
  );
}

/**
 * An inner screen's way back. On a phone the top bar shows it with the
 * screen's name, as on every other page of the app, so it takes no row of its
 * own there; a computer keeps it above the page.
 */
export function Breadcrumb({
  onBack,
  title,
  children,
}: {
  onBack: () => void;
  /** This screen's name, for the phone's bar. */
  title: string;
  children: ReactNode;
}) {
  usePhoneHead({
    title,
    from: typeof children === "string" ? children : undefined,
    feature: "askdipak_bits_back",
    onBack,
  });
  return (
    <button
      data-sx-feature="askdipak_bits_back"
      type="button"
      className={styles.breadcrumb}
      onClick={onBack}
    >
      <AskIcon name="left" size={19} />
      {children}
    </button>
  );
}

export function saveFailed(retry: () => void) {
  notify({
    id: "ask-dipak-save",
    tone: "error",
    title: "Couldn’t save that",
    message: "Check your connection, then try again.",
    action: { label: "Try again", run: retry },
  });
}

export function toggle(
  id: string,
  item: "saved" | "mission",
  on: boolean,
  retry?: () => void,
): Promise<boolean> {
  return setItem(id, item, on).then((done) => {
    if (!done) saveFailed(retry ?? (() => void toggle(id, item, on)));
    return done;
  });
}
