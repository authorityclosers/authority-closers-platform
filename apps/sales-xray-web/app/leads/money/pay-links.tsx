"use client";

/**
 * The payment links of the company's own Razorpay, in Money to collect: who got
 * one and how it stands, newest first. A tap opens that person's links. The
 * iPhone app shows none.
 */

import { useEffect, useState } from "react";

import { displayName } from "../../display-name";
import { SlideText } from "../../report-library/call-parts";
import { readLead } from "../leads-client";
import { readPay, type PayPage } from "../products/pay-client";
import { PaySheet } from "../products/pay-sheet";
import { linkAbout, linkWords } from "../products/pay-words";
import type { LeadSales } from "../products/products-client";
import styles from "./money.module.css";
import { sayFailed } from "./person-sheet";

type Links = PayPage["links"];
export type LinkFor = {
  lead: string;
  who: string;
  ask?: { amount: number; words: string };
};
const FEW = 5;

export function usePayLinks(shown: boolean) {
  const [links, setLinks] = useState<Links>([]);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!shown) return;
    const controller = new AbortController();
    readPay(controller.signal).then(
      (page) => setLinks(page.links),
      // The money itself is all there; what was read before stays.
      () => undefined,
    );
    return () => controller.abort();
  }, [shown, round]);
  return { links, again: () => setRound((now) => now + 1) };
}

export function PayLinks({
  links,
  onOpen,
}: {
  links: Links;
  onOpen: (one: LinkFor) => void;
}) {
  const [all, setAll] = useState(false);
  if (!links.length) return null;
  return (
    <section className={styles.came} aria-label="Payment links">
      <h2>Payment links</h2>
      <ul className={styles.rows}>
        {(all ? links : links.slice(0, FEW)).map(
          ({ lead_id, lead_name, link, place }) => {
            const who =
              place === "gone"
                ? "Lead was deleted"
                : displayName(lead_name) || "A lead";
            const inside = (
              <span className={styles.name}>
                <strong>
                  <SlideText>{who}</SlideText>
                </strong>
                <small>
                  <span
                    data-tone={
                      link.test
                        ? undefined
                        : link.state === "paid"
                          ? "came"
                          : link.state === "open" || link.state === "part"
                            ? "late"
                            : undefined
                    }
                  >
                    {linkWords(link)}
                  </span>
                </small>
                <small>
                  {[place === "bin" ? "In the Bin" : null, linkAbout(link)]
                    .filter(Boolean)
                    .join(", ")}
                </small>
              </span>
            );
            return (
              <li key={link.link_id}>
                {place === "bin" || place === "gone" ? (
                  <p className={styles.still}>{inside}</p>
                ) : (
                  <button
                    type="button"
                    data-sx-feature="money_link_open"
                    onClick={() => onOpen({ lead: lead_id, who })}
                  >
                    {inside}
                  </button>
                )}
              </li>
            );
          },
        )}
      </ul>
      {links.length > FEW && !all ? (
        <button
          type="button"
          className={styles.pill}
          data-sx-feature="money_links_all"
          onClick={() => setAll(true)}
        >
          Show all {links.length}
        </button>
      ) : null}
    </section>
  );
}

/** One person's links, and a new one for what they still owe. */
export function MoneyLinkSheet({
  of,
  open,
  onClose,
  onChanged,
}: {
  of: LinkFor;
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [read, setRead] = useState<{
    sales: LeadSales;
    phone: string | null;
    canEdit: boolean;
  } | null>(null);
  const { lead } = of;
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    readLead(lead, controller.signal, true).then(
      (detail) =>
        setRead({
          sales: detail.sales ?? {
            products: false,
            pay: false,
            wants: [],
            total: null,
            links: [],
          },
          phone: detail.phone?.includes("*") ? null : (detail.phone ?? null),
          canEdit: Boolean(detail.can_edit),
        }),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        sayFailed("It didn’t load", error);
        onClose();
      },
    );
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once each time it opens
  }, [open, lead]);
  return (
    <PaySheet
      lead={lead}
      who={of.who}
      phone={read?.phone}
      sales={read?.sales ?? null}
      ask={of.ask}
      canEdit={read?.canEdit ?? true}
      open={open}
      onClose={onClose}
      onSales={(sales) => {
        // An open link is looked at every few seconds: only news is news.
        if (JSON.stringify(sales.links) !== JSON.stringify(read?.sales.links))
          onChanged();
        setRead((now) => now && { ...now, sales });
      }}
    />
  );
}
