"use client";

/** Beside a product where sellers earn of the profit: the owner writes what a
 *  piece costs, by the same steps as the price; a seller sees what a piece
 *  earns them, and nothing of the cost. Not in the iPhone app. */

import { Plus, X } from "lucide-react";
import { useEffect, useState } from "react";

import { HeroCall } from "../../dashboard/hero-call";
import { notify } from "../../notice-center";
import {
  readCost,
  readEarn,
  saveCost,
  type Earn,
  type ProductCost,
} from "../money/commission/commission-client";
import { signed } from "../money/commission/commission-words";
import {
  speech,
  typedRupees,
  writtenRupees,
} from "../money/commission/profit-words";
import { MoneyError } from "../money/money-client";
import type { Product, Version } from "./products-client";
import styles from "./product-sheet.module.css";
import { LINES_MOST, PIECES_MOST, whole } from "./products-words";

/** What this person earns on each step; none where they earn otherwise. */
export function useEarn(product: string, on: boolean): Earn[] {
  const [earn, setEarn] = useState<Earn[]>([]);
  useEffect(() => {
    if (!on) return;
    const controller = new AbortController();
    readEarn(product, controller.signal).then(
      (next) => setEarn(next?.steps ?? []),
      // Not read: the product is as it is without it.
      () => undefined,
    );
    return () => controller.abort();
  }, [product, on]);
  return on ? earn : [];
}

/** The step's earning: a version's own, else the product's. */
export const earnOf = (
  steps: readonly Earn[],
  from: number,
  version: Version | null,
) =>
  steps.find(
    (one) =>
      version && one.version_id === version.version_id && one.from === from,
  ) ??
  (version?.price
    ? undefined
    : steps.find((one) => one.version_id === null && one.from === from));

export function EarnWords({ earn }: { earn: Earn }) {
  const say = speech();
  return (
    <>
      <span>{say.earn(signed(earn.first))}</span>
      {earn.repeat !== earn.first ? (
        <span>{say.again(signed(earn.repeat))}</span>
      ) : null}
    </>
  );
}

type StepText = { key: number; from: string; cost: string };

export function CostStep({
  product,
  onDone,
}: {
  product: Product;
  onDone: () => void;
}) {
  const say = speech();
  const [read, setRead] = useState<ProductCost | null>(null);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    readCost(product.product_id, controller.signal).then(
      (next) => {
        setRead(next);
        setFailed(false);
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [product.product_id, round]);
  if (failed && !read)
    return (
      <div className={styles.form}>
        <p className={styles.problem}>{say.failed}</p>
        <button
          type="button"
          className={styles.add}
          data-sx-feature="product_cost_retry"
          onClick={() => {
            setFailed(false);
            setRound((value) => value + 1);
          }}
        >
          {say.retry}
        </button>
      </div>
    );
  return read ? (
    <CostForm product={product} cost={read} onDone={onDone} />
  ) : (
    <div className={styles.form} aria-busy="true" />
  );
}

function CostForm({
  product,
  cost,
  onDone,
}: {
  product: Product;
  cost: ProductCost;
  onDone: () => void;
}) {
  const say = speech();
  const [steps, setSteps] = useState<StepText[]>(() =>
    (cost.steps.length
      ? cost.steps.map((one) => ({
          from: String(one.from),
          cost: writtenRupees(one.cost),
        }))
      : // The steps of its price, waiting for their cost.
        (product.prices.length ? product.prices : [{ from: 1 }]).map((one) => ({
          from: String(one.from),
          cost: "",
        }))
    ).map((one, key) => ({ ...one, key })),
  );
  // A version with a price of its own has a cost of its own.
  const own = product.versions.filter((one) => one.price !== null);
  const [versions, setVersions] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      cost.versions.map((one) => [one.version_id, writtenRupees(one.cost)]),
    ),
  );
  const [order, setOrder] = useState(
    cost.order ? writtenRupees(cost.order) : "",
  );
  const [busy, setBusy] = useState(false);
  const [fault, setFault] = useState<string | null>(null);

  const filled = steps
    .filter((one) => one.cost.trim())
    .map((one) => ({
      from: whole(one.from, PIECES_MOST),
      cost: typedRupees(one.cost),
    }));
  const kinds = own
    .filter((one) => versions[one.version_id]?.trim())
    .map((one) => ({
      version_id: one.version_id,
      cost: typedRupees(versions[one.version_id]),
    }));
  const once = order.trim() ? typedRupees(order) : 0;
  const problem =
    filled.some((one) => one.from === null || one.cost === null) ||
    kinds.some((one) => one.cost === null) ||
    once === null
      ? say.costFault
      : new Set(filled.map((one) => one.from)).size < filled.length
        ? say.twice
        : null;
  const change = (key: number, part: Partial<StepText>) =>
    setSteps((now) =>
      now.map((one) => (one.key === key ? { ...one, ...part } : one)),
    );
  const save = async () => {
    setBusy(true);
    setFault(null);
    try {
      await saveCost(product.product_id, {
        steps: filled as ProductCost["steps"],
        versions: kinds as ProductCost["versions"],
        order: once ?? 0,
      });
      notify({ id: "product-cost", tone: "success", title: say.saved });
      onDone();
    } catch (error) {
      setFault(error instanceof MoneyError ? error.message : say.failed);
      setBusy(false);
    }
  };
  return (
    <form
      className={`${styles.form} ${styles.costs}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (problem === null && !busy) void save();
      }}
    >
      <p className={styles.words}>{say.hidden}</p>
      <fieldset className={styles.set}>
        <legend>{say.piece}</legend>
        {steps.map((one, at) => (
          <div key={one.key} className={styles.pair}>
            {steps.length > 1 ? (
              <label>
                <span>{say.from}</span>
                <input
                  inputMode="numeric"
                  autoComplete="off"
                  aria-label={`${say.piece} ${at + 1}: ${say.from}`}
                  value={one.from}
                  onChange={(event) =>
                    change(one.key, { from: event.target.value })
                  }
                />
              </label>
            ) : null}
            <label>
              <span>₹</span>
              <input
                inputMode="decimal"
                autoComplete="off"
                aria-label={`${say.piece} ${at + 1}, ₹`}
                value={one.cost}
                onChange={(event) =>
                  change(one.key, { cost: event.target.value })
                }
              />
            </label>
            {steps.length > 1 ? (
              <button
                type="button"
                className={styles.cross}
                aria-label={`${say.piece} ${at + 1} ×`}
                data-sx-feature="product_cost_away"
                onClick={() =>
                  setSteps((now) => now.filter((each) => each !== one))
                }
              >
                <X size={18} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ))}
        {steps.length < LINES_MOST ? (
          <button
            type="button"
            className={styles.add}
            data-sx-feature="product_cost_add"
            onClick={() =>
              setSteps((now) => [
                ...now,
                {
                  key: Math.max(...now.map((one) => one.key)) + 1,
                  from: "",
                  cost: "",
                },
              ])
            }
          >
            <Plus size={17} aria-hidden="true" />
            {say.less}
          </button>
        ) : null}
      </fieldset>
      {own.map((one) => (
        <label key={one.version_id} className={styles.field}>
          <span>{one.name}, ₹</span>
          <input
            inputMode="decimal"
            autoComplete="off"
            value={versions[one.version_id] ?? ""}
            onChange={(event) =>
              setVersions((now) => ({
                ...now,
                [one.version_id]: event.target.value,
              }))
            }
          />
        </label>
      ))}
      <label className={styles.field}>
        <span>{say.order}, ₹</span>
        <input
          inputMode="decimal"
          autoComplete="off"
          value={order}
          onChange={(event) => setOrder(event.target.value)}
        />
      </label>
      {problem || fault ? (
        <p className={styles.problem} role="alert">
          {problem ?? fault}
        </p>
      ) : null}
      <HeroCall
        type="submit"
        phone={false}
        disabled={problem !== null || busy}
        aria-busy={busy || undefined}
        data-sx-feature="product_cost_save"
      >
        {busy ? say.saving : say.save}
      </HeroCall>
    </form>
  );
}
