"use client";

/**
 * Automatic replies that are on but reach nobody say so (24 Dec 2026): one line
 * at the top of WhatsApp's settings, with one button to the place that cures
 * it. The server names the cause (whatsapp/reach.py); the first is the one to
 * cure first, the next one shows once it is gone.
 */
import { TriangleAlert } from "lucide-react";
import Link from "next/link";

import type { WaNumber } from "./whatsapp-client";
import styles from "./whatsapp-reach.module.css";

/** Causes that hold back only one of the two automatic replies. */
const FIRST_ONLY = new Set(["template", "blanks"]);
const LATE_ONLY = new Set(["hours"]);

/** What the row to the automatic replies says while something holds them back;
 *  null when nothing does. */
export function repliesHeld({
  autoReplies,
  blocks,
}: Pick<WaNumber, "autoReplies" | "blocks">): string | null {
  const keys = (blocks ?? []).map((block) => block.key);
  if (!keys.length) return null;
  const goes = (on: boolean, others: Set<string>) =>
    on && keys.every((key) => others.has(key));
  if (goes(autoReplies.firstReply.on, LATE_ONLY))
    return "Only the first reply goes out";
  if (goes(autoReplies.outOfHours.on, FIRST_ONLY))
    return "Only after-hours replies go out";
  return "On, but not going out";
}

export function ReachLine({
  number,
  here,
}: {
  number: WaNumber;
  /** The screen it stands on: no button that leads nowhere. */
  here?: string;
}) {
  const block = number.blocks?.[0];
  if (!block) return null;
  const { page, action } = block;
  const away = page?.startsWith("https://");
  return (
    <section
      className={styles.line}
      aria-label="Messages that don’t go out"
      data-cause={block.key}
    >
      <p className={styles.words}>
        <TriangleAlert size={20} aria-hidden="true" />
        <span>
          {block.short}
          {/* Here is where it is cured: what to do, in the button's place. */}
          {page && page !== here ? null : ` ${block.fix}`}
        </span>
      </p>
      {!page || !action || page === here ? null : away ? (
        <a
          data-sx-feature="settings_whatsapp_cure"
          className={styles.cure}
          href={page}
          target="_blank"
          rel="noopener noreferrer"
        >
          {action}
        </a>
      ) : (
        <Link
          data-sx-feature="settings_whatsapp_cure"
          className={styles.cure}
          href={page}
        >
          {action}
        </Link>
      )}
    </section>
  );
}
