"use client";

/** The lead's one line to what its last call agreed ("3 things from your
 *  call"), under the next step; gone once they are answered. */

import { ChevronRight, ListChecks } from "lucide-react";

import styles from "./call-things.module.css";
import type { OpenThings } from "./call-agreed";

export function CallDoor({
  things,
  onOpen,
}: {
  things: OpenThings | null;
  onOpen: (things: OpenThings) => void;
}) {
  if (!things) return null;
  return (
    <button
      type="button"
      className={styles.door}
      aria-haspopup="dialog"
      data-sx-feature="lead_call_things"
      onClick={() => onOpen(things)}
    >
      <ListChecks size={20} aria-hidden="true" />
      <span>
        {things.count === 1 ? "1 thing" : `${things.count} things`} from{" "}
        {things.own ? "your" : "the last"} call
      </span>
      <ChevronRight size={18} aria-hidden="true" />
    </button>
  );
}
