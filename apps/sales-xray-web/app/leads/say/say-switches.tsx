"use client";

/**
 * On the training page, for the owner alone: whether sellers open his approved
 * answers on a lead, and how long they wait for him before the safe line.
 */

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import { notify } from "../../notice-center";
import { OnOff } from "../../organisation/setup/on-off";
import { ProductsError } from "../products/products-client";
import { useLeadLink } from "../use-lead-link";
import { askedWords } from "./price-words";
import {
  readSaySettings,
  saveSaySettings,
  waitingPrices,
  type SaySettings,
  type WaitingPrice,
} from "./say-client";
import styles from "./say-switches.module.css";

const WAITS = [
  [15, "15 min"],
  [30, "30 min"],
  [60, "1 hour"],
  [120, "2 hours"],
  [240, "4 hours"],
] as const;

export function SaySwitches() {
  const [now, setNow] = useState<SaySettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState<readonly WaitingPrice[]>([]);
  const leadLink = useLeadLink();
  const lists = Boolean(now?.can_set && now.on);
  useEffect(() => {
    if (!lists) return;
    const leaving = new AbortController();
    waitingPrices(leaving.signal).then(
      (next) => setWaiting(next?.waiting ?? []),
      () => undefined,
    );
    return () => leaving.abort();
  }, [lists]);
  useEffect(() => {
    const leaving = new AbortController();
    readSaySettings(leaving.signal).then(
      (next) => {
        if (typeof next?.on === "boolean") setNow(next);
      },
      // An older server has none: the page is as it was.
      () => undefined,
    );
    return () => leaving.abort();
  }, []);
  if (!now?.can_set || !now.ready) return null;
  const save = async (
    next: Partial<Pick<SaySettings, "on" | "hold" | "after">>,
  ) => {
    if (busy) return;
    setBusy(true);
    try {
      setNow(await saveSaySettings(next));
    } catch (error) {
      notify({
        id: "say-settings",
        tone: "error",
        title: "Not saved",
        message: error instanceof ProductsError ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {now.on && waiting.length ? (
        <section className={styles.part} aria-labelledby="say-prices">
          <h2 id="say-prices">Special prices asked</h2>
          {waiting.map((one) => (
            <Link
              key={one.price.id}
              className={`${styles.row} ${styles.asked}`}
              {...leadLink(one.lead_id)}
              data-sx-feature="say_price_waits"
            >
              <span>
                <strong>{one.lead_name}</strong>
                <small>{`${one.price.by} asks ${askedWords(one.price)}`}</small>
              </span>
              <ChevronRight size={18} aria-hidden="true" />
            </Link>
          ))}
        </section>
      ) : null}
      <section className={styles.part} aria-labelledby="say-switches">
        <h2 id="say-switches">On a lead</h2>
        <div className={styles.row}>
          <span>
            <strong>What do I say?</strong>
            <small>Sellers find your answers on every lead</small>
          </span>
          <OnOff
            label="What do I say?"
            on={now.on}
            disabled={busy}
            feature="say_on"
            onChange={(on) => void save({ on })}
          />
        </div>
        {now.on ? (
          <div className={styles.row}>
            <span>
              <strong>Hold wrong prices</strong>
              <small>
                Messages with another price, date or promise than yours wait.
                Some get through.
              </small>
              <small>
                Not checked: AI replies, automations, campaigns, bulk messages,
                files
              </small>
            </span>
            <OnOff
              label="Hold wrong prices"
              on={now.hold}
              disabled={busy}
              feature="say_hold"
              onChange={(hold) => void save({ hold })}
            />
          </div>
        ) : null}
        {now.on ? (
          <div className={styles.wait}>
            <span id="say-after">
              “I will confirm with our founder and message you.” is offered
              after
            </span>
            <div role="group" aria-labelledby="say-after">
              {WAITS.map(([minutes, label]) => (
                <button
                  key={minutes}
                  type="button"
                  aria-pressed={now.after === minutes}
                  disabled={busy}
                  data-sx-feature="say_after"
                  onClick={() => void save({ after: minutes })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </section>
    </>
  );
}
