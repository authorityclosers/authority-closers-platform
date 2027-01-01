"use client";

/** A product by hand: a name and a price are enough; the rest is there when
 *  it is wanted. */

import { Plus, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import { HeroCall } from "../../dashboard/hero-call";
import { useIPhoneApp } from "../../in-app-client";
import type { Line, Parts, Product } from "./products-client";
import {
  LINES_MOST,
  PIECES_MOST,
  PRICE_MOST,
  STOCK_MOST,
  VERSIONS_MOST,
  whole,
} from "./products-words";
import { useOfferCopy } from "./offer-words";
import styles from "./product-sheet.module.css";

type LineText = { key: number; from: string; price: string };
type VersionText = {
  key: number;
  version_id: string | null;
  name: string;
  price: string;
  stock: string;
};
const say = (value: number | null | undefined) =>
  value === null || value === undefined ? "" : value.toLocaleString("en-IN");
let keys = 0;
const key = () => ++keys;

/** Stock may be nought; a price may not. */
const count = (text: string): number | null | undefined =>
  !text.trim()
    ? null
    : text.trim() === "0"
      ? 0
      : (whole(text, STOCK_MOST) ?? undefined);

export function ProductForm({
  product,
  prices,
  busy,
  save,
  onSave,
  also,
  children,
}: {
  product?: Product;
  /** The company's price list, waiting for its product. */
  prices?: readonly Line[];
  busy: boolean;
  save: string;
  onSave: (parts: Parts & { name: string }) => void;
  /** What else can be set for it, over Save. */
  also?: ReactNode;
  children?: ReactNode;
}) {
  const [name, setName] = useState(product?.name ?? "");
  const [lines, setLines] = useState<LineText[]>(() => {
    const known = product?.prices ?? prices ?? [];
    return (known.length ? known : [{ from: 1, price: null }]).map((line) => ({
      key: key(),
      from: say(line.from),
      price: say(line.price),
    }));
  });
  const [versions, setVersions] = useState<VersionText[]>(() =>
    (product?.versions ?? []).map((one) => ({
      key: key(),
      version_id: one.version_id,
      name: one.name,
      price: say(one.price),
      stock: say(one.stock),
    })),
  );
  const [stock, setStock] = useState(say(product?.stock));
  const [words, setWords] = useState(product?.words ?? "");
  const [link, setLink] = useState(product?.link ?? "");
  const [group, setGroup] = useState(product?.group ?? "");
  const [code, setCode] = useState(product?.code ?? "");
  const [more, setMore] = useState(
    Boolean(
      product &&
        (product.words ||
          product.link ||
          product.group ||
          product.code ||
          product.stock !== null),
    ),
  );

  // What an offer of it says.
  const { copy } = useOfferCopy();
  // The iPhone app says nothing of paying.
  const iPhone = useIPhoneApp();
  const [offers, setOffers] = useState(
    Boolean(
      product?.languages?.length ||
        product?.last_order ||
        product?.delivery ||
        product?.least ||
        product?.first ||
        product?.includes,
    ),
  );
  const [languages, setLanguages] = useState(
    (product?.languages ?? []).join(", "),
  );
  const [least, setLeast] = useState(say(product?.least));
  const [first, setFirst] = useState(say(product?.first));
  const [lastOrder, setLastOrder] = useState(product?.last_order ?? "");
  const [delivery, setDelivery] = useState(product?.delivery ?? "");
  const [includes, setIncludes] = useState(product?.includes ?? "");

  const filled = lines.filter((line) => line.price.trim());
  const read = filled.map((line) => ({
    from: whole(line.from, PIECES_MOST),
    price: whole(line.price, PRICE_MOST),
  }));
  const kinds = versions.map((one) => ({
    version_id: one.version_id,
    name: one.name.trim(),
    price: one.price.trim() ? whole(one.price, PRICE_MOST) : null,
    stock: count(one.stock),
  }));
  const problem = !name.trim()
    ? ""
    : read.some((line) => line.from === null || line.price === null)
      ? "A price is whole rupees, from a number of pieces."
      : new Set(read.map((line) => line.from)).size < read.length
        ? "Two prices start at the same number."
        : kinds.some(
              (one, at) =>
                one.stock === undefined ||
                (versions[at].price.trim() && one.price === null),
            )
          ? "A version’s price and stock are whole numbers."
          : count(stock) === undefined
            ? "Stock is a whole number."
            : least.trim() && whole(least, PIECES_MOST) === null
              ? `${copy.smallest}: ${copy.wholeNumber}`
              : first.trim() && whole(first, 99) === null
                ? copy.percent
                : null;
  const line = (at: number, part: Partial<LineText>) =>
    setLines((now) =>
      now.map((one, index) => (index === at ? { ...one, ...part } : one)),
    );
  const version = (at: number, part: Partial<VersionText>) =>
    setVersions((now) =>
      now.map((one, index) => (index === at ? { ...one, ...part } : one)),
    );
  return (
    <form
      className={styles.form}
      onSubmit={(event) => {
        event.preventDefault();
        if (problem !== null || busy) return;
        onSave({
          name: name.trim(),
          prices: read as Line[],
          versions: kinds
            .filter((one) => one.name)
            .map((one) => ({ ...one, stock: one.stock ?? null })),
          // A part that was never opened is not sent, so nothing is emptied.
          ...(more
            ? {
                stock: count(stock) ?? null,
                words: words.trim(),
                link: link.trim(),
                group: group.trim(),
                code: code.trim(),
              }
            : {}),
          ...(offers
            ? {
                languages: languages
                  .split(/[,\n]/)
                  .map((one) => one.trim())
                  .filter(Boolean),
                least: whole(least, PIECES_MOST),
                first: whole(first, 99),
                last_order: lastOrder || null,
                delivery: delivery || null,
                includes: includes.trim(),
              }
            : {}),
        });
      }}
    >
      <label className={styles.field}>
        <span>Name</span>
        <input
          autoComplete="off"
          maxLength={80}
          placeholder="The Quiet Habit"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <fieldset className={styles.set}>
        <legend>Price of one piece</legend>
        {lines.map((one, at) => (
          <div key={one.key} className={styles.pair}>
            {lines.length > 1 ? (
              <label>
                <span>from</span>
                <input
                  inputMode="numeric"
                  autoComplete="off"
                  aria-label={`Price ${at + 1}: from how many pieces`}
                  value={one.from}
                  onChange={(event) => line(at, { from: event.target.value })}
                />
              </label>
            ) : null}
            <label>
              <span>₹</span>
              <input
                inputMode="numeric"
                autoComplete="off"
                aria-label={`Price ${at + 1} in rupees`}
                placeholder="200"
                value={one.price}
                onChange={(event) => line(at, { price: event.target.value })}
              />
            </label>
            {lines.length > 1 ? (
              <button
                type="button"
                className={styles.cross}
                aria-label={`Take price ${at + 1} away`}
                data-sx-feature="product_line_away"
                onClick={() =>
                  setLines((now) => now.filter((_, index) => index !== at))
                }
              >
                <X size={18} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ))}
        {lines.length < LINES_MOST ? (
          <button
            type="button"
            className={styles.add}
            data-sx-feature="product_line_add"
            onClick={() =>
              setLines((now) => [
                ...now,
                {
                  key: key(),
                  from: now.length === 1 ? "10" : "",
                  price: "",
                },
              ])
            }
          >
            <Plus size={17} aria-hidden="true" />
            Less for many
          </button>
        ) : null}
      </fieldset>
      <fieldset className={styles.set}>
        {versions.length ? <legend>Versions</legend> : null}
        {versions.map((one, at) => (
          <div key={one.key} className={styles.trio}>
            <input
              autoComplete="off"
              maxLength={40}
              aria-label={`Version ${at + 1}`}
              placeholder="Hardcover"
              value={one.name}
              onChange={(event) => version(at, { name: event.target.value })}
            />
            <label>
              <span>₹</span>
              <input
                inputMode="numeric"
                autoComplete="off"
                aria-label={`Version ${at + 1} in rupees`}
                placeholder="same"
                value={one.price}
                onChange={(event) => version(at, { price: event.target.value })}
              />
            </label>
            <button
              type="button"
              className={styles.cross}
              aria-label={`Take version ${at + 1} away`}
              data-sx-feature="product_version_away"
              onClick={() =>
                setVersions((now) => now.filter((_, index) => index !== at))
              }
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        ))}
        {versions.length < VERSIONS_MOST ? (
          <button
            type="button"
            className={styles.add}
            data-sx-feature="product_version_add"
            onClick={() =>
              setVersions((now) => [
                ...now,
                {
                  key: key(),
                  version_id: null,
                  name: "",
                  price: "",
                  stock: "",
                },
              ])
            }
          >
            <Plus size={17} aria-hidden="true" />
            {versions.length ? "Another version" : "It comes in versions"}
          </button>
        ) : null}
      </fieldset>
      {more ? (
        <>
          <label className={styles.field}>
            <span>What the buyer should know</span>
            <textarea
              rows={3}
              maxLength={400}
              value={words}
              onChange={(event) => setWords(event.target.value)}
            />
          </label>
          <div className={styles.two}>
            <label className={styles.field}>
              <span>In stock</span>
              <input
                inputMode="numeric"
                autoComplete="off"
                placeholder="not counted"
                value={stock}
                onChange={(event) => setStock(event.target.value)}
              />
            </label>
            <label className={styles.field}>
              <span>Code</span>
              <input
                autoComplete="off"
                maxLength={40}
                value={code}
                onChange={(event) => setCode(event.target.value)}
              />
            </label>
          </div>
          <label className={styles.field}>
            <span>Its page on your website</span>
            <input
              type="url"
              inputMode="url"
              autoComplete="off"
              maxLength={500}
              placeholder="https://"
              value={link}
              onChange={(event) => setLink(event.target.value)}
            />
          </label>
          <label className={styles.field}>
            <span>Kind</span>
            <input
              autoComplete="off"
              maxLength={40}
              placeholder="Books"
              value={group}
              onChange={(event) => setGroup(event.target.value)}
            />
          </label>
        </>
      ) : (
        <button
          type="button"
          className={styles.add}
          data-sx-feature="product_more"
          onClick={() => setMore(true)}
        >
          <Plus size={17} aria-hidden="true" />
          Words, stock, link
        </button>
      )}
      {offers ? (
        <>
          <div className={styles.two}>
            <label className={styles.field}>
              <span>{copy.smallest}</span>
              <input
                inputMode="numeric"
                autoComplete="off"
                value={least}
                onChange={(event) => setLeast(event.target.value)}
              />
            </label>
            {iPhone ? null : (
              <label className={styles.field}>
                <span>{copy.payFirst}</span>
                <input
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={2}
                  placeholder="50"
                  value={first}
                  onChange={(event) => setFirst(event.target.value)}
                />
              </label>
            )}
            <label className={styles.field}>
              <span>{copy.lastOrder}</span>
              <input
                type="date"
                value={lastOrder}
                onChange={(event) => setLastOrder(event.target.value)}
              />
            </label>
            <label className={styles.field}>
              <span>{copy.delivery}</span>
              <input
                type="date"
                value={delivery}
                onChange={(event) => setDelivery(event.target.value)}
              />
            </label>
          </div>
          <label className={styles.field}>
            <span>{copy.languages}</span>
            <input
              autoComplete="off"
              maxLength={360}
              placeholder={copy.languagesHint}
              value={languages}
              onChange={(event) => setLanguages(event.target.value)}
            />
          </label>
          <label className={styles.field}>
            <span>{copy.includes}</span>
            <textarea
              rows={3}
              maxLength={400}
              value={includes}
              onChange={(event) => setIncludes(event.target.value)}
            />
          </label>
        </>
      ) : (
        <button
          type="button"
          className={styles.add}
          data-sx-feature="product_for_offers"
          onClick={() => setOffers(true)}
        >
          <Plus size={17} aria-hidden="true" />
          {copy.forOffers}
        </button>
      )}
      {also}
      {problem ? <p className={styles.problem}>{problem}</p> : null}
      <HeroCall
        type="submit"
        phone={false}
        disabled={problem !== null || busy}
        data-sx-feature="product_save"
      >
        {save}
      </HeroCall>
      {children}
    </form>
  );
}
