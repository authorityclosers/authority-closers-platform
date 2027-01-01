"use client";

/** What a seller has to get and what it is made of: drawn alike for the seller
 *  and for the owner who pays. */

import { useState } from "react";

import { displayName } from "../../../display-name";
import { MoneyNumber } from "../money-number";
import { dayWords, today } from "../money-words";
import money from "../money.module.css";
import { sayFailed } from "../person-sheet";
import sheet from "../person-sheet.module.css";
import {
  readSeller,
  turnOrder,
  type Line,
  type Seller,
  type SellerRow,
} from "./commission-client";
import { percent, signed } from "./commission-words";
import { CostForm } from "./profit-asks";
import { speech } from "./profit-words";
import styles from "./commission.module.css";

/** One amount: huge on the page, plain in a sheet or below zero. */
export function Amount({ amount, hero }: { amount: number; hero: boolean }) {
  return hero && amount >= 0 ? (
    <>
      <span className={money.heard}>{signed(amount)}</span>
      <div className={`${money.number} ${styles.number}`}>
        <MoneyNumber text={signed(amount)} done={1} />
      </div>
    </>
  ) : (
    <b className={styles.big} data-tone={amount > 0 ? "came" : undefined}>
      {signed(amount)}
    </b>
  );
}

/** What is open, when it comes, and the two sums beside it. */
export function SumOf({
  seller,
  own,
  hero = false,
}: {
  seller: SellerRow;
  own: boolean;
  /** On the page: the huge number Money to collect has. */
  hero?: boolean;
}) {
  return (
    <section className={styles.sum} aria-label={own ? "You get" : "To pay"}>
      <h2>{own ? "You get" : "To pay"}</h2>
      <Amount amount={seller.to_pay} hero={hero} />
      {seller.to_pay > 0 && seller.next_pay_day ? (
        <p>
          {seller.next_pay_day === today()
            ? "today"
            : `on ${dayWords(seller.next_pay_day)}`}
        </p>
      ) : seller.to_pay < 0 ? (
        <p>taken off the next one</p>
      ) : null}
      <dl className={styles.halves}>
        {seller.waiting ? (
          <div>
            <dt>{signed(seller.waiting)}</dt>
            <dd>more when customers pay</dd>
          </div>
        ) : null}
        {seller.paid ? (
          <div>
            <dt>{signed(seller.paid)}</dt>
            <dd>{own ? "paid to you" : "paid so far"}</dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}

/** Each payment's own line. The owner's open one says whether it was for a first
 *  or a repeat order, to put it right. */
export function Lines({
  seller,
  own,
  onChanged,
}: {
  seller: Seller;
  own: boolean;
  onChanged?: (next: Seller) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const turn = async (line: Line) => {
    setBusy(true);
    try {
      onChanged?.(
        await turnOrder(line, line.order === "first" ? "repeat" : "first"),
      );
      setOpen(null);
    } catch (error) {
      sayFailed("Not changed", error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {seller.waits?.length ? (
        <section className={styles.paid} aria-label={speech().waitsTitle}>
          <h2>{speech().waitsTitle}</h2>
          <ul className={sheet.list}>
            {seller.waits.map((one, at) => (
              <li key={`${one.lead_id}:${at}`}>
                <div className={sheet.row}>
                  <span>
                    <strong>{displayName(one.name)}</strong>
                    <small>
                      <span>{speech().cameIn(signed(one.received))}</span>
                      <span>{own ? speech().waits : speech().needs}</span>
                    </small>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {seller.lines.length ? (
        <ul className={sheet.list} aria-label="What it is made of">
          {seller.lines.map((line) => {
            const turns =
              !!onChanged && line.state !== "back" && line.commission >= 0;
            const said = (
              <>
                <span>
                  <strong>{displayName(line.name)}</strong>
                  <small>
                    <span>
                      {line.percent === null
                        ? speech().cameIn(signed(Math.abs(line.received)))
                        : (line.of === "profit"
                            ? speech().line
                            : (part: string, money: string) =>
                                `${part} of ${money}`)(
                            percent(line.percent),
                            signed(Math.abs(line.received)),
                          )}
                    </span>
                    <span>
                      {line.order === "first" ? "first order" : "repeat order"}
                    </span>
                    <span>
                      {line.commission < 0
                        ? `taken back ${dayWords(line.day)}`
                        : line.state === "paid" && line.paid_on
                          ? `paid ${dayWords(line.paid_on)}`
                          : `came in ${dayWords(line.day)}`}
                    </span>
                  </small>
                </span>
                <b data-tone={line.commission < 0 ? "late" : undefined}>
                  {signed(line.commission)}
                </b>
              </>
            );
            return (
              <li key={line.line_id}>
                {turns ? (
                  <button
                    type="button"
                    className={sheet.row}
                    aria-expanded={open === line.line_id}
                    data-sx-feature="commission_line_open"
                    onClick={() =>
                      setOpen(open === line.line_id ? null : line.line_id)
                    }
                  >
                    {said}
                  </button>
                ) : (
                  <div className={sheet.row}>{said}</div>
                )}
                {turns && open === line.line_id ? (
                  <button
                    type="button"
                    className={`${sheet.quiet} ${styles.turn}`}
                    disabled={busy}
                    aria-busy={busy || undefined}
                    data-sx-feature="commission_line_turn"
                    onClick={() => void turn(line)}
                  >
                    {line.order === "first"
                      ? "It was a repeat order"
                      : "It was their first order"}
                  </button>
                ) : null}
                {turns && open === line.line_id && line.of === "profit" ? (
                  <Recost
                    line={line}
                    onChanged={() => {
                      setOpen(null);
                      void readSeller(seller.person_id).then(
                        onChanged,
                        () => undefined,
                      );
                    }}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={sheet.note}>
          {own
            ? "Each payment from your customers shows here."
            : "Each payment from their customers shows here."}
        </p>
      )}
      {seller.more ? (
        <p className={sheet.note}>And {seller.more} older ones.</p>
      ) : null}
    </>
  );
}

/** The owner puts an order's cost right: its lines are written anew. */
function Recost({ line, onChanged }: { line: Line; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  return open && line.due_id ? (
    <section className={styles.recost} aria-label={speech().ask}>
      <strong>{speech().ask}</strong>
      <CostForm
        order={{ lead_id: line.lead_id, due_id: line.due_id }}
        guess={null}
        onSaved={onChanged}
      />
    </section>
  ) : (
    <button
      type="button"
      className={`${sheet.quiet} ${styles.turn}`}
      data-sx-feature="commission_cost_change"
      onClick={() => setOpen(true)}
    >
      {speech().change}
    </button>
  );
}
