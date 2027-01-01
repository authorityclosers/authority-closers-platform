/** What a payment link came to, as a drawn icon. */

import { Check, Link2, Undo2, X } from "lucide-react";

import styles from "./lead-sale.module.css";
import type { PayLink } from "./products-client";

export function LinkIcon({ link }: { link: PayLink }) {
  const Icon =
    link.state === "paid" || link.state === "part"
      ? Check
      : link.state === "back"
        ? Undo2
        : link.state === "ended"
          ? X
          : Link2;
  return (
    <span className={styles.icon} data-state={link.state}>
      <Icon size={18} strokeWidth={2.2} aria-hidden="true" />
    </span>
  );
}
