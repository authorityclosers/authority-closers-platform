"use client";

/**
 * A product in a chat: how many, which version, and the message says the rest.
 * The price is the price list's; the words can still be changed before Send.
 */

import { rupees } from "../money/money-words";
import styles from "./lead-sale.module.css";
import { Pieces } from "./pieces";
import { pictureUrl, type Product, type Version } from "./products-client";
import { each, messageOf, steps } from "./products-words";
import { Sum } from "./sum";
import type { Along } from "../../chats/things-sheet";

export type Offer = {
  product: Product;
  pieces: number;
  version: string | null;
};

export const firstOffer = (product: Product): Offer => ({
  product,
  pieces: 1,
  version:
    product.prices.length || !product.versions.length
      ? null
      : product.versions[0].version_id,
});

const versionOf = ({ product, version }: Offer): Version | null =>
  product.versions.find((one) => one.version_id === version) ?? null;

/** The message of an offer. `whatsapp`: with its picture; elsewhere the words
 *  and the link alone, for that is what goes there. */
export function alongOf(offer: Offer, whatsapp: boolean): Along {
  const { product, pieces } = offer;
  const version = versionOf(offer);
  const { picture, link } = product;
  // Only a page of its own goes under the words by itself (whatsapp/things.py).
  const under = whatsapp && !picture && Boolean(link);
  const price = each(product, pieces, version);
  return {
    words: messageOf(
      under ? { ...product, link: "" } : product,
      pieces,
      version,
    ),
    thing: whatsapp
      ? {
          id: `prd_${product.product_id}`,
          kind: picture ? "file" : link ? "link" : "text",
          name: product.name,
          words: "",
          state: "ready",
          file: picture
            ? {
                id: picture,
                kind: "image",
                filename: product.name,
                size: 0,
                src: pictureUrl(picture),
              }
            : null,
          link: under ? link : null,
          fixed: under ? link : null,
        }
      : null,
    choices: [],
    offer: {
      productId: product.product_id,
      ...(version ? { versionId: version.version_id } : {}),
      pieces,
      ...(price === null ? {} : { each: price }),
    },
  };
}

export function OfferChoice({
  offer,
  onChange,
}: {
  offer: Offer;
  onChange: (offer: Offer) => void;
}) {
  const { product, pieces, version } = offer;
  const price = each(product, pieces, versionOf(offer));
  const known = steps([product]);
  return (
    <div className={styles.view}>
      {product.versions.length ? (
        <div className={styles.kinds} role="group" aria-label="Version">
          {[
            ...(product.prices.length ? [{ id: null, name: "Usual" }] : []),
            ...product.versions.map((one) => ({
              id: one.version_id,
              name: one.name,
            })),
          ].map((one) => (
            <button
              key={one.id ?? "usual"}
              type="button"
              aria-pressed={one.id === version}
              data-sx-feature="chats_product_version"
              onClick={() => onChange({ ...offer, version: one.id })}
            >
              {one.name}
            </button>
          ))}
        </div>
      ) : null}
      <Pieces
        value={pieces}
        steps={known.length ? known : [1, 10, 50]}
        feature="chats_product_pieces"
        onChange={(next) => onChange({ ...offer, pieces: next })}
      />
      {price === null ? null : (
        <p className={styles.total} aria-live="polite">
          <b>{rupees(price * pieces)}</b>
          {pieces > 1 ? <span>{rupees(price)} each</span> : null}
        </p>
      )}
      <Sum
        product={product}
        pieces={pieces}
        total={price === null ? null : price * pieces}
      />
    </div>
  );
}
