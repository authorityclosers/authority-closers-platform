/** Prices by pieces, and how a product is said: on the wall and in a message. */

import { rupees } from "../money/money-words";
import type { Line, Product, Version, Want } from "./products-client";

/** "100 × The Quiet Habit, Hindi" and what comes after the first of them. */
export function wantWords(wants: readonly Want[]) {
  const [first] = wants;
  return {
    said: first
      ? `${first.pieces > 1 ? `${first.pieces.toLocaleString("en-IN")} × ` : ""}${first.name}${first.version ? `, ${first.version}` : ""}`
      : "",
    more: wants.length > 1 ? `and ${wants.length - 1} more` : null,
  };
}

/** One piece's price when so many are bought; the first line serves fewer. */
export function priceAt(lines: readonly Line[], pieces: number): number | null {
  let found: number | null = lines[0]?.price ?? null;
  for (const line of lines) if (pieces >= line.from) found = line.price;
  return found;
}

/** A version's own price is one price, for any number. */
export const each = (
  product: Pick<Product, "prices">,
  pieces: number,
  version?: Pick<Version, "price"> | null,
) => version?.price ?? priceAt(product.prices, pieces);

/** The numbers at which some price changes: what the strip over the wall
 *  offers. One is always there; the rest are the company's own steps. */
export function steps(products: readonly Product[], most = 4): number[] {
  const seen = new Map<number, number>();
  for (const product of products)
    if (product.prices.length > 1)
      for (const line of product.prices)
        if (line.from > 1) seen.set(line.from, (seen.get(line.from) ?? 0) + 1);
  if (!seen.size) return [];
  const often = [...seen]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, most - 1)
    .map(([from]) => from);
  return [1, ...often].sort((a, b) => a - b);
}

/** "38 asked, 9 won"; nothing while nobody asked. */
export const counted = (product: Pick<Product, "asked" | "won">) =>
  [
    product.asked ? `${product.asked} asked` : "",
    product.won ? `${product.won} won` : "",
  ]
    .filter(Boolean)
    .join(", ");

/** Few left is worth a word; plenty is not. */
export function stockWords(left: number | null): string | null {
  if (left === null || left > 5) return null;
  return left === 0 ? "None left" : `${left} left`;
}

/** "from 100", the way a price list says it. */
export const fromWords = (from: number) =>
  from === 1 ? "1 piece" : `${from.toLocaleString("en-IN")} or more`;

/** What goes into a chat: its name, the price for so many, its page. */
export function messageOf(
  product: Product,
  pieces: number,
  version?: Version | null,
): string {
  const one = each(product, pieces, version);
  const name = version ? `${product.name}, ${version.name}` : product.name;
  const price =
    one === null
      ? null
      : pieces > 1
        ? `${pieces.toLocaleString("en-IN")} × ${rupees(one)} = ${rupees(one * pieces)}`
        : rupees(one);
  return [
    name,
    price,
    product.words ? `\n${product.words}` : null,
    product.link || null,
  ]
    .filter(Boolean)
    .join("\n");
}

const flat = (text: string) =>
  text
    .normalize("NFKC")
    .toLocaleLowerCase("en-IN")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim();

/** Every typed word is somewhere in its name, code, group or versions. */
export function matches(product: Product, typed: string): boolean {
  const said = flat(
    [
      product.name,
      product.code,
      product.group,
      ...product.versions.map((one) => one.name),
    ].join(" "),
  );
  return flat(typed)
    .split(" ")
    .every((word) => said.includes(word));
}

/** Most wanted first, then the order they came in; resting ones last. */
export const inOrder = (products: readonly Product[]) =>
  [...products].sort(
    (a, b) =>
      Number(a.resting) - Number(b.resting) ||
      b.asked + b.won - (a.asked + a.won),
  );

/** One of five inks for a cover without a picture, always the same one. */
export function ink(id: string): number {
  let sum = 0;
  for (const letter of id) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0;
  return sum % 5;
}

/** What was typed as pieces or rupees; null when it is no whole number. */
export function whole(text: string, most: number): number | null {
  const digits = text.replace(/[,\s₹]/g, "");
  if (!/^\d{1,9}$/.test(digits)) return null;
  const value = Number(digits);
  return value >= 1 && value <= most ? value : null;
}
export const PIECES_MOST = 1_000_000;
export const PRICE_MOST = 999_999_999;
export const STOCK_MOST = 10_000_000;
export const LINES_MOST = 8;
export const VERSIONS_MOST = 12;
