"use client";

/**
 * "Price differs": a company that sells one piece at one price and more of them
 * at a lower one says so where its usual sale is asked. A short list, "from 25,
 * ₹240 each"; a lead that wants so many pieces then counts at that. Its own
 * sheet, saved by itself, so every place that asks the usual sale can open it.
 *
 * A company with products has these prices on its usual product: then that
 * product opens instead, so they are changed in one place (27 Dec 2026).
 */

import { ChevronRight, Plus, X } from "lucide-react";
import { useState } from "react";

import { LeadsError } from "../leads/leads-client";
import { amountOf } from "../leads/pipeline/amount";
import {
  readProducts,
  type ProductsData,
} from "../leads/products/products-client";
import { notify } from "../notice-center";
import { Button } from "../ui/kit";
import { late } from "../ui/late";
import { Sheet } from "../ui/sheet";
import styles from "./price-list.module.css";
import {
  readRevenueTargets,
  REVENUE_CHANGED,
  savePrices,
  type PriceStep,
  type RevenueTargets,
} from "./revenue-client";

const ProductSheet = late(() =>
  import("../leads/products/product-sheet").then(
    (module) => module.ProductSheet,
  ),
);

const GROUPED = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
/** As many lines as the server keeps. */
const MOST = 8;
const MOST_PIECES = 1_000_000;

type Row = { key: number; from: string; price: string };

const piecesOf = (text: string) => {
  const plain = text.replace(/[\s,]/g, "");
  const value = /^\d{1,7}$/.test(plain) ? Number(plain) : 0;
  return value >= 1 && value <= MOST_PIECES ? value : null;
};

/** The list as it is typed, fewest first; null while a line can't be read. An
 *  empty line is no line. */
export function stepsOf(
  rows: readonly { from: string; price: string }[],
): PriceStep[] | null {
  const steps: PriceStep[] = [];
  for (const row of rows) {
    if (!row.from.trim() && !row.price.trim()) continue;
    const from = piecesOf(row.from);
    const price = amountOf(row.price);
    if (!from || !price || steps.some((step) => step.from === from))
      return null;
    steps.push({ from, price });
  }
  return steps.sort((a, b) => a.from - b.from);
}

/** "₹300, from 25 ₹240, from 100 ₹200". */
export const listWords = (prices: readonly PriceStep[]) =>
  prices
    .map(({ from, price }) =>
      from === 1
        ? `₹${GROUPED.format(price)}`
        : `from ${GROUPED.format(from)} ₹${GROUPED.format(price)}`,
    )
    .join(", ");

/** The product that carries the company's price list. */
const usualOf = (page: ProductsData) =>
  page.products.find((one) => one.usual && !one.out) ?? null;

/** The way in, beside where the usual sale is asked. Without `targets` it reads
 *  them itself once it is opened. */
export function PriceDiffers({
  targets,
  onSaved,
}: {
  targets?: RevenueTargets | null;
  onSaved?: (saved: RevenueTargets) => void;
}) {
  const [read, setRead] = useState<RevenueTargets | null>(null);
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<ProductsData | null>(null);
  const [onProduct, setOnProduct] = useState(false);
  const usual = page ? usualOf(page) : null;
  const now = targets ?? read;
  const prices = now?.prices ?? [];
  const show = async () => {
    // Without products, or where they can't be read, the list itself opens.
    const found = await readProducts().catch(() => null);
    if (found && usualOf(found)) {
      setPage(found);
      setOnProduct(true);
      return;
    }
    if (targets) return setOpen(true);
    try {
      setRead(await readRevenueTargets());
      setOpen(true);
    } catch (reason) {
      notify({
        id: "price-list",
        tone: "error",
        title: "Your prices didn't load",
        message: reason instanceof LeadsError ? reason.message : "Try again.",
      });
    }
  };
  return (
    <>
      <button
        type="button"
        className={styles.open}
        aria-haspopup="dialog"
        data-sx-feature="price_list_open"
        onClick={() => void show()}
      >
        <span>
          Price differs
          {prices.length ? <small>{listWords(prices)}</small> : null}
        </span>
        <ChevronRight size={18} strokeWidth={2.2} aria-hidden="true" />
      </button>
      {page ? (
        <ProductSheet
          product={onProduct ? usual : null}
          pieces={1}
          days={page.days}
          canChange={page.can_change}
          onPage={(next) => {
            setPage(next);
            void readRevenueTargets().then(
              (saved) => {
                setRead(saved);
                onSaved?.(saved);
                window.dispatchEvent(new Event(REVENUE_CHANGED));
              },
              () => {},
            );
          }}
          onClose={() => setOnProduct(false)}
        />
      ) : null}
      {open && now ? (
        <PriceList
          targets={now}
          onClose={() => setOpen(false)}
          onSaved={(saved) => {
            setRead(saved);
            onSaved?.(saved);
          }}
        />
      ) : null}
    </>
  );
}

function PriceList({
  targets,
  onClose,
  onSaved,
}: {
  targets: RevenueTargets;
  onClose: () => void;
  onSaved: (saved: RevenueTargets) => void;
}) {
  const saved = targets.prices ?? [];
  const [rows, setRows] = useState<Row[]>(() =>
    (saved.length
      ? saved.map(({ from, price }) => [
          GROUPED.format(from),
          GROUPED.format(price),
        ])
      : [
          [
            "1",
            targets.one_sale?.low ? GROUPED.format(targets.one_sale.low) : "",
          ],
          ["25", ""],
          ["100", ""],
        ]
    ).map(([from = "", price = ""], key) => ({ key, from, price })),
  );
  const [saving, setSaving] = useState(false);
  // A line begun with its number alone is one they have not come to yet.
  const steps = stepsOf(rows.filter(({ price }) => price.trim()));
  // Two prices for the same number: the later line is the one to mend.
  const twice = (row: Row) =>
    !!row.price.trim() &&
    rows
      .slice(0, rows.indexOf(row))
      .some(
        ({ from, price }) =>
          price.trim() && piecesOf(from) === piecesOf(row.from),
      );
  const set = (key: number, part: Partial<Row>) =>
    setRows((before) =>
      before.map((each) => (each.key === key ? { ...each, ...part } : each)),
    );
  const save = async () => {
    if (!steps || saving) return;
    if (JSON.stringify(steps) === JSON.stringify(saved)) return onClose();
    setSaving(true);
    try {
      onSaved(await savePrices(targets.revision, steps));
      onClose();
    } catch (reason) {
      setSaving(false);
      notify({
        id: "price-list",
        tone: "error",
        title: "Not saved",
        message: reason instanceof LeadsError ? reason.message : "Try again.",
      });
    }
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title="Your prices"
      wide="center"
      data-sx-feature="price_list_sheet"
      footer={
        <Button
          variant="primary"
          className={styles.save}
          data-sx-feature="price_list_save"
          disabled={!steps || saving}
          onClick={() => void save()}
        >
          {saving ? "Saving" : "Save"}
        </Button>
      }
    >
      <form
        className={styles.list}
        onSubmit={(event) => {
          // The form it was opened from saves by itself.
          event.preventDefault();
          event.stopPropagation();
          void save();
        }}
      >
        <div className={styles.heads} aria-hidden="true">
          <span>Pieces from</span>
          <span>Price of each</span>
        </div>
        {rows.map((each, index) => (
          <div key={each.key} className={styles.row} role="group">
            <label className={styles.box}>
              <input
                aria-label={`Line ${index + 1}: from how many pieces`}
                data-sx-feature="price_list_from"
                inputMode="numeric"
                autoComplete="off"
                maxLength={9}
                value={each.from}
                aria-invalid={
                  (each.from.trim() !== "" &&
                    (!piecesOf(each.from) || twice(each))) ||
                  undefined
                }
                onChange={(event) =>
                  set(each.key, { from: event.target.value })
                }
              />
            </label>
            <label className={styles.box}>
              <span aria-hidden="true">₹</span>
              <input
                aria-label={`Line ${index + 1}: price of each, in rupees`}
                data-sx-feature="price_list_price"
                inputMode="decimal"
                autoComplete="off"
                maxLength={24}
                value={each.price}
                aria-invalid={
                  (each.price.trim() !== "" && !amountOf(each.price)) ||
                  undefined
                }
                onChange={(event) =>
                  set(each.key, { price: event.target.value })
                }
              />
            </label>
            <button
              type="button"
              className={styles.off}
              aria-label={`Take line ${index + 1} off`}
              data-sx-feature="price_list_remove"
              onClick={() =>
                setRows((before) =>
                  before.filter((other) => other.key !== each.key),
                )
              }
            >
              <X size={18} strokeWidth={2.2} aria-hidden="true" />
            </button>
          </div>
        ))}
        {rows.length < MOST ? (
          <button
            type="button"
            className={styles.add}
            data-sx-feature="price_list_add"
            onClick={() =>
              setRows((before) => [
                ...before,
                {
                  key: Math.max(-1, ...before.map(({ key }) => key)) + 1,
                  from: "",
                  price: "",
                },
              ])
            }
          >
            <Plus size={16} strokeWidth={2.4} aria-hidden="true" />
            Add a line
          </button>
        ) : null}
      </form>
    </Sheet>
  );
}
