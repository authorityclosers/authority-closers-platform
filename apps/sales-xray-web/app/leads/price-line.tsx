"use client";

/**
 * The price on a lead: "Quoted ₹2.5 lakh · 24 Dec · You". A tap corrects it or
 * takes it off, for whoever may change the lead; its history keeps every
 * earlier one. It is what was said, never what was won.
 */

import { IndianRupee } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { readLeadFacts, type Fact } from "../call-engine/call-data-client";
import { notify } from "../notice-center";
import { PersonAvatar } from "../people/person-avatar";
import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import {
  commandId,
  LeadsError,
  savePrice,
  type LeadDetail,
} from "./leads-client";
import { PriceAsk } from "./price-ask";
import now from "./lead-now.module.css";
import styles from "./price-ask.module.css";
import {
  heardPrices,
  NO_PRICE,
  priceLine,
  priceOf,
  priceWords,
  type HeardPrice,
  type PriceDraft,
} from "./price-talk";

const NONE: readonly HeardPrice[] = [];

/** What the calls' report heard about a price, read beside the page: nothing
 *  waits for it, and without it the question simply offers nothing. */
export function usePriceHeard(
  leadId: string,
  /** One recorded call, or every call of the lead; null reads nothing. */
  of: string | "all" | null,
): readonly HeardPrice[] {
  const [read, setRead] = useState<{ key: string; facts: Fact[] } | null>(null);
  const key = of === null ? null : leadId;
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    readLeadFacts(key, controller.signal).then(
      (found) => {
        if (!controller.signal.aborted && Array.isArray(found?.facts))
          setRead({ key, facts: found.facts });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [key]);
  if (of === null || !read || read.key !== key) return NONE;
  return heardPrices(read.facts, of === "all" ? undefined : of);
}

const DAY = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
});

export function PriceLine({
  detail,
  me,
  onOpen,
}: {
  detail: LeadDetail;
  me?: string | null;
  onOpen: () => void;
}) {
  const price = detail.price;
  const line = priceLine(price);
  // A Won lead says what it was worth instead.
  if (!price || !line || detail.lead.stage === "won") return null;
  const mine = !!me && price.by_person_id === me;
  const name = mine ? "You" : price.by_name;
  const said = (
    <>
      <IndianRupee size={16} aria-hidden="true" />
      <strong>{line}</strong>
      <span>{DAY.format(new Date(price.at))}</span>
      {name ? (
        <span className={styles.by}>
          <PersonAvatar
            personId={price.by_person_id ?? null}
            name={price.by_name ?? "You"}
            photoUrl={price.by_photo_url}
            size={20}
          />
          {name}
        </span>
      ) : null}
    </>
  );
  return detail.can_edit && detail.takes_price ? (
    <button
      type="button"
      className={styles.line}
      aria-haspopup="dialog"
      data-sx-feature="lead_price"
      onClick={onOpen}
    >
      {said}
      <span className={now.readerOnly}>Change the price</span>
    </button>
  ) : (
    <p className={styles.line}>{said}</p>
  );
}

function draftOf(price: LeadDetail["price"]): PriceDraft {
  if (!price || !["budget", "quoted"].includes(price.said)) return NO_PRICE;
  return {
    said: price.said as "budget" | "quoted",
    text: price.amount ? priceWords(price.amount) : (price.words ?? ""),
  };
}

export function PriceSheet({
  detail,
  onClose,
  onSaved,
}: {
  detail: LeadDetail;
  onClose: () => void;
  onSaved: (next: LeadDetail) => void;
}) {
  const leadId = detail.lead.lead_id;
  const was = draftOf(detail.price);
  const [draft, setDraft] = useState(was);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const heard = usePriceHeard(
    leadId,
    detail.events.some((event) => event.submission_id) ? "all" : null,
  );
  // The same change sent again after a lost answer is one change.
  const sent = useRef<{ what: string; command: string } | null>(null);
  const answer = priceOf(draft);
  const ready =
    answer !== null &&
    answer.said !== "none" &&
    (answer.amount !== undefined || answer.words !== undefined);
  const same = JSON.stringify(answer) === JSON.stringify(priceOf(was));
  const send = async (price: Parameters<typeof savePrice>[1]) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const what = JSON.stringify(price);
    if (sent.current?.what !== what)
      sent.current = { what, command: commandId() };
    try {
      const saved = await savePrice(leadId, price, sent.current.command);
      onSaved(saved);
      onClose();
    } catch (failure) {
      if (failure instanceof LeadsError && failure.kept) {
        // Safe on this phone and sent by itself: done, as after a save.
        notify({
          id: `price-${leadId}`,
          tone: "info",
          title:
            price.said === "removed" ? "Price taken off" : "Price written down",
          message: failure.message,
        });
        onClose();
        return;
      }
      setError(
        failure instanceof LeadsError
          ? failure.message
          : "Not saved. Try again.",
      );
      setBusy(false);
    }
  };
  return (
    <Sheet open onClose={onClose} title="Price">
      <div className={styles.sheet}>
        <PriceAsk
          correcting
          value={draft}
          heard={heard}
          onChange={(next) => {
            setDraft(next);
            setError(null);
          }}
        />
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <div className={styles.acts}>
          {was.said ? (
            <button
              type="button"
              className={styles.off}
              data-sx-feature="lead_price_remove"
              disabled={busy}
              onClick={() => void send({ said: "removed" })}
            >
              Take it off
            </button>
          ) : (
            <span />
          )}
          <Button
            variant="primary"
            data-sx-feature="lead_price_save"
            disabled={busy || !ready}
            onClick={() => (same || !answer ? onClose() : void send(answer))}
          >
            {busy ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
