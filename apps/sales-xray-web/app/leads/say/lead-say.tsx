"use client";

/** On a lead: the way to the founder's words, and the special price as it
 * stands. Nothing of it is there until the owner switches it on. */

import { ChevronRight, Tag } from "lucide-react";
import { useState } from "react";

import type { LeadDetail } from "../leads-client";
import { priceLine } from "./price-words";
import { PriceSheet } from "./price-sheet";
import { SayDoor } from "./say-door";
import { useRoleHere } from "./use-role-here";
import styles from "./say.module.css";

export function LeadSay({
  detail,
  onChanged,
}: {
  detail: LeadDetail;
  /** Its history and its price changed: read it again. */
  onChanged: () => void;
}) {
  const [opened, setOpened] = useState({ open: false, round: 0 });
  const role = useRoleHere();
  if (!detail.say) return null;
  const { price } = detail.say;
  const open = () =>
    setOpened(({ round }) => ({ open: true, round: round + 1 }));
  // The owner is asked; he asks nobody.
  const asks = detail.can_edit && role !== "owner";
  return (
    <div className={styles.lead}>
      {price ? (
        <button
          type="button"
          className={styles.stands}
          data-state={price.state}
          aria-haspopup="dialog"
          data-sx-feature="say_price"
          onClick={open}
        >
          <Tag size={20} aria-hidden="true" />
          <strong>{priceLine(price)}</strong>
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      ) : null}
      <SayDoor lead={detail.lead.lead_id} on />
      {!price && asks ? (
        <button
          type="button"
          className={styles.quiet}
          aria-haspopup="dialog"
          data-sx-feature="say_price_open"
          onClick={open}
        >
          <Tag size={17} aria-hidden="true" />
          Special price
        </button>
      ) : null}
      {opened.round ? (
        <PriceSheet
          key={opened.round}
          lead={detail.lead.lead_id}
          open={opened.open}
          onClose={() => setOpened((now) => ({ ...now, open: false }))}
          onSaved={onChanged}
        />
      ) : null}
    </div>
  );
}
