/**
 * What the company sells (/v1/lead-desk/products): the wall of products, a list
 * or a website brought in, pictures, and what one lead wants. Prices are whole
 * rupees for one piece, from so many pieces on. The server keeps one price
 * list: the usual product's prices are the company's.
 */

import { deskHeaders } from "../../sync/write-queue";
import type { SamePayment } from "../money/money-client";
import type { CoverParts, CoverPicture } from "./name-draw";

export type Line = { from: number; price: number };
export type Version = {
  version_id: string;
  name: string;
  price: number | null;
  stock: number | null;
};
export type Product = {
  product_id: string;
  name: string;
  prices: Line[];
  versions: Version[];
  stock: number | null;
  /** All versions together, where they are counted. */
  left: number | null;
  resting: boolean;
  out: boolean;
  picture: string | null;
  link: string;
  code: string;
  group: string;
  words: string;
  usual: boolean;
  /** What stands here now: a change of something older is refused. */
  mark: string;
  asked: number;
  won: number;
  money: number;
  /** For offers; none of it is there until the company says it. */
  languages?: string[];
  last_order?: string | null;
  delivery?: string | null;
  least?: number | null;
  /** The part to pay first, in percent. */
  first?: number | null;
  includes?: string;
  /** Its pictures for a buyer's name. */
  covers?: CoverPicture[];
};
export type ProductsData = {
  products: Product[];
  can_change: boolean;
  days: number;
  /** The company's price list while no product carries it. */
  price_list: Line[];
  most: number;
  /** Where sellers earn of the profit: this person writes costs, or earns. */
  commission?: "cost" | "earn" | null;
};

export type Fate = "new" | "changed" | "same";
export type Found = {
  name: string;
  prices: Line[];
  versions: Version[];
  stock: number | null;
  link: string;
  code: string;
  group: string;
  words: string;
  picture: string;
  resting: boolean;
  rounded: boolean;
  at: number[];
  fate: Fate;
  was: number | null;
};
export type FoundList = {
  rows: Found[];
  left: { at: number; said: string; fault: string }[];
  columns: { name: string; header: string }[];
  headers: string[];
  pieces: number[];
  tabs: string[];
  tab: string | null;
  host: string | null;
  by: string | null;
  room: number;
};
export type Taken = {
  batch: string;
  added: number;
  changed: number;
  same: number;
  pictures: { product_id: string; url: string }[];
  page: ProductsData;
};

/** What a person says of a product; a part that isn't here stays as it is. */
export type Parts = {
  name?: string;
  prices?: Line[];
  versions?: {
    version_id?: string | null;
    name: string;
    price: number | null;
    stock: number | null;
  }[];
  stock?: number | null;
  link?: string;
  code?: string;
  group?: string;
  words?: string;
  resting?: boolean;
  usual?: boolean;
  out?: boolean;
  no_picture?: boolean;
  mark?: string;
  languages?: string[];
  last_order?: string | null;
  delivery?: string | null;
  least?: number | null;
  first?: number | null;
  includes?: string;
};

export type Want = {
  product_id: string | null;
  name: string;
  version_id: string | null;
  version: string | null;
  pieces: number;
  each: number | null;
  amount: number | null;
  by_hand: boolean;
  picture: string | null;
  selling: boolean;
};
export type PayLink = {
  link_id: string;
  url: string;
  amount: number;
  words: string;
  state: "open" | "part" | "paid" | "back" | "ended";
  paid: number;
  back: number;
  made_at: string | null;
  paid_at: string | null;
  ends_at: string | null;
  test: boolean;
  by_name: string | null;
  /** Came in another currency: shown, and counted nowhere. */
  other?: { amount: string; back: boolean }[];
};
/** A buyer's name, or logo, on a picture of the product, kept on the lead. */
export type NamedPicture = {
  name_id: string;
  product_id: string;
  product: string;
  label: string;
  /** Null: a logo. */
  text: string | null;
  at: string | null;
  by_name: string | null;
  /** An offer shows it. */
  used: boolean;
};
/** An offer as it was made; its price never changes. */
export type OfferMade = {
  offer_id: string;
  product_id: string;
  product: string;
  version_id?: string | null;
  version: string | null;
  language: string | null;
  languages: string[];
  buyer: string;
  company: string;
  pieces: number;
  each: number;
  total: number;
  first: number | null;
  includes: string;
  last_order: string | null;
  delivery: string | null;
  until: string;
  ended: boolean;
  name_id: string | null;
  pay_url: string | null;
  upi: string | null;
  payee: string | null;
  made_at: string | null;
  by_name: string | null;
  sent_at: string | null;
};
/** On a lead where the company has products or its own Razorpay. */
export type LeadSales = {
  products: boolean;
  pay: boolean;
  /** A product has its part for offers, or a picture for a buyer's name. */
  can_offer?: boolean;
  can_name?: boolean;
  names?: NamedPicture[];
  offers?: OfferMade[];
  wants: Want[];
  total: number | null;
  links: PayLink[];
  /** "Same ₹4,000?", asked until somebody answers. */
  same?: SamePayment[];
  /** Told by Razorpay after a person wrote money given back: the same money? */
  same_refunds?: SameRefund[];
};
/** Rupees; ``written``: what a person wrote down. */
export type SameRefund = {
  refund_id: string;
  amount: number;
  at: string;
  written: number;
};
export type WantIn = {
  product_id: string;
  version_id?: string | null;
  pieces: number;
  each?: number | null;
};

export class ProductsError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** The server said no, so nothing was done: other than an answer that got lost. */
export const refused = (error: unknown) =>
  error instanceof ProductsError &&
  error.status >= 400 &&
  error.status < 500 &&
  error.status !== 408;

export async function deskCall<T>(
  url: string,
  init: RequestInit = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      ...init,
      headers: {
        accept: "application/json",
        ...(init.headers ?? {}),
        ...deskHeaders(),
      },
    });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new ProductsError("No internet. Try again.", 0);
  }
  if (!response.ok) {
    let detail = "That didn’t work. Try again.";
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      // No words from the server: the plain ones stay.
    }
    throw new ProductsError(detail, response.status);
  }
  return (await response.json()) as T;
}

export const deskSend = <T>(method: string, url: string, body: object) =>
  deskCall<T>(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const BASE = "/v1/lead-desk/products";
const at = (id: string) => `${BASE}/${encodeURIComponent(id)}`;
const raw = { "content-type": "application/octet-stream" };

export const newCommand = () => crypto.randomUUID();
export const pictureUrl = (id: string) =>
  `${BASE}/pictures/${encodeURIComponent(id)}`;

export const readProducts = (signal?: AbortSignal) =>
  deskCall<ProductsData>(BASE, { signal });
export const addProduct = (parts: Parts & { command_id: string }) =>
  deskSend<ProductsData>("POST", BASE, parts);
export const changeProduct = (id: string, parts: Parts) =>
  deskSend<ProductsData>("PATCH", at(id), parts);
export const putPicture = (id: string, picture: Blob) =>
  deskCall<ProductsData>(`${at(id)}/picture`, {
    method: "PUT",
    headers: raw,
    body: picture,
  });
export const fetchPicture = (id: string, url: string) =>
  deskSend<ProductsData>("POST", `${at(id)}/picture/from`, { url });

/** Columns the person picked, by what each holds. */
export type Picks = Record<string, string>;
const packed = (picks: Picks) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(picks))));

export function checkFile(file: File, tab: string | null, picks: Picks) {
  const query = new URLSearchParams({ file: file.name.slice(-200) || "list" });
  if (tab) query.set("tab", tab);
  if (Object.keys(picks).length) query.set("columns", packed(picks));
  return deskCall<FoundList>(`${BASE}/list/check?${query}`, {
    method: "POST",
    headers: raw,
    body: file,
  });
}
export const checkSite = (address: string) =>
  deskSend<FoundList>("POST", `${BASE}/site/check`, { address });

/** What was looked at, put in; the same try twice puts it in once. */
export const takeRows = (command_id: string, rows: readonly Found[]) =>
  deskSend<Taken>("POST", `${BASE}/take`, {
    command_id,
    rows: rows.map((row) => ({
      name: row.name,
      prices: row.prices,
      ...(row.versions.length
        ? {
            versions: row.versions.map(({ name, price, stock }) => ({
              name,
              price,
              stock,
            })),
          }
        : {}),
      ...(row.stock === null ? {} : { stock: row.stock }),
      ...(row.link ? { link: row.link } : {}),
      ...(row.code ? { code: row.code } : {}),
      ...(row.group ? { group: row.group } : {}),
      ...(row.words ? { words: row.words } : {}),
      ...(row.picture ? { picture: row.picture } : {}),
      ...(row.resting ? { resting: true } : {}),
    })),
  });
export const undoTake = (batch: string) =>
  deskCall<ProductsData>(`${BASE}/lists/${encodeURIComponent(batch)}/undo`, {
    method: "POST",
  });

export const saveWants = (lead: string, command_id: string, wants: WantIn[]) =>
  deskSend<LeadSales>("PUT", `${BASE}/leads/${encodeURIComponent(lead)}`, {
    command_id,
    wants,
  });

// ----- a buyer's name on a picture, and offers -------------------------------

const cover = (product: string, id: string) =>
  `${at(product)}/covers/${encodeURIComponent(id)}`;
/** The id of what a request makes, as the server gives it. */
export const idOf = (command: string) =>
  command.replaceAll("-", "").slice(0, 12);
export const newId = () => idOf(crypto.randomUUID());

export const sendCoverPicture = (product: string, picture: Blob) =>
  deskCall<{ picture: string }>(`${at(product)}/covers/picture`, {
    method: "POST",
    headers: raw,
    body: picture,
  });
export const saveCover = (product: string, id: string, parts: CoverParts) =>
  deskSend<ProductsData>("PUT", cover(product, id), parts);
export const dropCover = (product: string, id: string) =>
  deskCall<ProductsData>(cover(product, id), { method: "DELETE" });

const ofLead = (lead: string, what: string) =>
  `${BASE}/leads/${encodeURIComponent(lead)}/${what}`;
export const nameUrl = (lead: string, name: string) =>
  ofLead(lead, `names/${encodeURIComponent(name)}/picture`);
export const saveName = (
  lead: string,
  sent: {
    command_id: string;
    product_id: string;
    cover_id: string;
    text?: string;
    buyer_agreed?: boolean;
    picture: string;
  },
) => deskSend<LeadSales>("POST", ofLead(lead, "names"), sent);
export const dropName = (lead: string, name: string) =>
  deskCall<LeadSales>(ofLead(lead, `names/${encodeURIComponent(name)}`), {
    method: "DELETE",
  });

export type OfferIn = {
  command_id: string;
  product_id: string;
  version_id?: string;
  pieces: number;
  language?: string;
  buyer: string;
  until: string;
  name_id?: string;
  link_id?: string;
};
/** What it would cost now, with nothing made yet. */
export const lookAtOffer = (lead: string, offer: OfferIn) =>
  deskSend<{ each: number; total: number; first: number | null }>(
    "POST",
    ofLead(lead, "offers/check"),
    offer,
  );
/** The price is the list's: there is none to say here. */
export const makeOffer = (lead: string, offer: OfferIn) =>
  deskSend<{ offer_id: string; sales: LeadSales }>(
    "POST",
    ofLead(lead, "offers"),
    offer,
  );
export const offerSent = (lead: string, offer: string, command_id: string) =>
  deskSend<{ sales: LeadSales; stage: string | null }>(
    "POST",
    ofLead(lead, `offers/${encodeURIComponent(offer)}/sent`),
    { command_id },
  );
