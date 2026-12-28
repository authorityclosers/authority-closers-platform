"use client";

/**
 * Somebody in a list that does not sell asks the price or to buy: said on
 * their page and beside their chat, with one way to Sales. It is offered,
 * never done by itself.
 */

import { ShoppingBag } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "../../ui/kit";
import { readAsksToBuy, type LeadDetail } from "../leads-client";
import styles from "./asks-to-buy.module.css";
import type { LeadList } from "./lists";
import { MoveListSheet } from "./move-sheet";

/** The last answer, so a page that asked while it loaded draws the line with
 *  the rest and nothing moves. Read again once it is a few seconds old. */
const heard = new Map<string, { asks: boolean; at: number }>();
const FRESH = 8_000;
const fresh = (leadId: string) => {
  const last = heard.get(leadId);
  return last && Date.now() - last.at < FRESH ? last : null;
};

/** A lead's page waits a moment for this answer, only outside Sales. */
export async function withAsk<T extends { lead: AskedLead }>(
  detail: T,
  signal?: AbortSignal,
  patience = 700,
): Promise<T> {
  const { lead_id: leadId, list } = detail.lead;
  if (!list) return detail;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    readAsksToBuy(leadId, signal).then(
      (answer) => {
        heard.set(leadId, {
          asks: answer.asks_to_buy === true,
          at: Date.now(),
        });
      },
      () => undefined,
    ),
    new Promise((done) => {
      timer = setTimeout(done, patience);
    }),
  ]);
  clearTimeout(timer);
  return detail;
}

type AskedLead = { lead_id: string; name: string; list?: LeadList | null };

export function AsksToBuy({
  detail,
  onMoved,
}: {
  detail: Pick<LeadDetail, "can_assign"> & { lead: AskedLead };
  onMoved: () => void;
}) {
  const { lead_id: leadId, name, list } = detail.lead;
  const outside = !!list;
  const [asks, setAsks] = useState<string | null>(() =>
    fresh(leadId)?.asks ? leadId : null,
  );
  const [moving, setMoving] = useState({ open: false, round: 0 });
  useEffect(() => {
    if (!outside || fresh(leadId)) return;
    const controller = new AbortController();
    readAsksToBuy(leadId, controller.signal).then(
      (answer) => setAsks(answer.asks_to_buy === true ? leadId : null),
      () => undefined,
    );
    return () => controller.abort();
  }, [leadId, outside]);
  if (!list || asks !== leadId) return null;
  return (
    <div className={styles.line} role="status">
      <ShoppingBag size={18} aria-hidden="true" />
      <strong>Asks to buy</strong>
      {detail.can_assign ? (
        <Button
          variant="primary"
          data-sx-feature="lists_asks_to_buy_move"
          onClick={() =>
            setMoving((now) => ({ open: true, round: now.round + 1 }))
          }
        >
          Move to Sales
        </Button>
      ) : null}
      {moving.round ? (
        <MoveListSheet
          key={moving.round}
          open={moving.open}
          selection={{ kind: "ids", ids: [leadId] }}
          who={name}
          lists={[
            { key: null, name: "Sales" },
            { key: list.key, name: list.name },
          ]}
          from={list.key}
          onClose={() => setMoving((now) => ({ ...now, open: false }))}
          onDone={() => {
            setMoving((now) => ({ ...now, open: false }));
            onMoved();
          }}
        />
      ) : null}
    </div>
  );
}
