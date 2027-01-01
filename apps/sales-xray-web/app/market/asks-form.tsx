"use client";

/**
 * What to look for: what they sell, where, their usual price and whom they
 * already know. The first time it is the page itself; later it is a sheet.
 */
import { useId, useState, type FormEvent } from "react";

import { Button, Field } from "../ui/kit";
import { UNITS, type Asks, type Price, type Unit } from "./market-client";
import { UNIT_PICK } from "./market-words";
import styles from "./market-page.module.css";

const digits = (text: string) => Number(text.replace(/[^\d]/g, "")) || 0;
const grouped = (text: string) => {
  const value = digits(text);
  return value ? new Intl.NumberFormat("en-IN").format(value) : "";
};

/** A price as one types it: from, to (or nothing), and how it is counted. */
export function PriceFields({
  value,
  onChange,
  label,
}: {
  value: { low: string; high: string; unit: Unit };
  onChange: (next: { low: string; high: string; unit: Unit }) => void;
  label: string;
}) {
  const id = useId();
  return (
    <fieldset className={styles.priceFields}>
      <legend>{label}</legend>
      <div>
        <label className={styles.money}>
          <span aria-hidden="true">₹</span>
          <input
            inputMode="numeric"
            autoComplete="off"
            aria-label="Price from"
            data-sx-feature="market_price_from"
            value={grouped(value.low)}
            onChange={(event) =>
              onChange({ ...value, low: event.target.value })
            }
          />
        </label>
        <span aria-hidden="true">to</span>
        <label className={styles.money}>
          <span aria-hidden="true">₹</span>
          <input
            inputMode="numeric"
            autoComplete="off"
            aria-label="Price to, if it is not one price"
            data-sx-feature="market_price_to"
            value={grouped(value.high)}
            onChange={(event) =>
              onChange({ ...value, high: event.target.value })
            }
          />
        </label>
      </div>
      {/* Asked only once there is a price to count. */}
      {digits(value.low) || digits(value.high) ? (
        <div className={styles.units} role="radiogroup" aria-label="Counted">
          {UNITS.map((unit) => (
            <label key={unit}>
              <input
                type="radio"
                name={id}
                data-sx-feature="market_price_unit"
                checked={value.unit === unit}
                onChange={() => onChange({ ...value, unit })}
              />
              <span>{UNIT_PICK[unit]}</span>
            </label>
          ))}
        </div>
      ) : null}
    </fieldset>
  );
}

export const typed = (price: Price | null) => ({
  low: price ? String(price.low) : "",
  high: price && price.high !== price.low ? String(price.high) : "",
  unit: price?.unit ?? ("once" as Unit),
});

/** What was typed as a price; null: nothing; "wrong": the wrong way round. */
export function priceOf(value: {
  low: string;
  high: string;
  unit: Unit;
}): Price | null | "wrong" {
  const low = digits(value.low);
  const high = digits(value.high) || low;
  if (!low) return digits(value.high) ? "wrong" : null;
  return high < low ? "wrong" : { low, high, unit: value.unit };
}

export function AsksForm({
  asks,
  suggested,
  first,
  onSave,
}: {
  asks: Asks | null;
  suggested: string;
  first: boolean;
  onSave: (asks: Asks) => Promise<void>;
}) {
  const [sells, setSells] = useState(asks?.sells ?? suggested);
  const [area, setArea] = useState(asks?.area ?? "");
  const [city, setCity] = useState(asks?.city ?? "");
  const [price, setPrice] = useState(typed(asks?.price ?? null));
  const [names, setNames] = useState((asks?.names ?? []).join(", "));
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState("");
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const usual = priceOf(price);
    if (!sells.trim() || !city.trim())
      return setWrong(sells.trim() ? "Say your city." : "Say what you sell.");
    if (usual === "wrong")
      return setWrong("The second price is the higher one.");
    setBusy(true);
    setWrong("");
    try {
      await onSave({
        sells: sells.trim(),
        area: area.trim(),
        city: city.trim(),
        price: usual,
        names: names
          .split(/[,\n]/)
          .map((name) => name.trim())
          .filter(Boolean)
          .slice(0, 5),
      });
    } catch (error) {
      setWrong(error instanceof Error ? error.message : "Try again.");
      setBusy(false);
    }
  };
  return (
    <form
      className={styles.form}
      data-first={first ? "" : undefined}
      onSubmit={(event) => void save(event)}
    >
      <Field label="What you sell">
        <input
          data-sx-feature="market_sells"
          value={sells}
          maxLength={120}
          placeholder="Home interiors"
          onChange={(event) => setSells(event.target.value)}
        />
      </Field>
      <div className={styles.pair}>
        <Field label="Your area">
          <input
            data-sx-feature="market_area"
            value={area}
            maxLength={60}
            placeholder="Kothrud"
            onChange={(event) => setArea(event.target.value)}
          />
        </Field>
        <Field label="City">
          <input
            data-sx-feature="market_city"
            value={city}
            maxLength={60}
            placeholder="Pune"
            onChange={(event) => setCity(event.target.value)}
          />
        </Field>
      </div>
      <PriceFields label="Your usual price" value={price} onChange={setPrice} />
      <Field label="Whom do customers compare you with?">
        <input
          data-sx-feature="market_names"
          value={names}
          maxLength={320}
          placeholder="One or two names, if you know them"
          onChange={(event) => setNames(event.target.value)}
        />
      </Field>
      {wrong ? (
        <p className={styles.wrong} role="alert">
          {wrong}
        </p>
      ) : null}
      <Button
        type="submit"
        variant="primary"
        className={styles.main}
        disabled={busy}
        data-sx-feature="market_asks_save"
      >
        {first ? "Find them" : "Save"}
      </Button>
    </form>
  );
}
