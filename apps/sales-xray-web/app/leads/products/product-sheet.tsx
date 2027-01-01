"use client";

/**
 * One product: its picture, the price for the number asked for, and Send. A
 * manager changes it in the same place; taking it off the shelf is never
 * deleting it.
 */

import { Camera, ChevronLeft, ExternalLink, Pencil, Type } from "lucide-react";
import { useRef, useState } from "react";

import { shrinkPhoto } from "../../chats/shrink-photo";
import { HeroCall, WhatsAppMark } from "../../dashboard/hero-call";
import { notify } from "../../notice-center";
import { useBackClose } from "../../ui/back-close";
import { useIPhoneApp } from "../../in-app-client";
import { Sheet } from "../../ui/sheet";
import { speech } from "../money/commission/profit-words";
import { bigRupees, rupees } from "../money/money-words";
import { Cover } from "./cover";
import { CoverEdit, Covers, type CoverDraft } from "./cover-setup";
import { useOfferCopy } from "./offer-words";
import { Pieces } from "./pieces";
import { CostStep, earnOf, EarnWords, useEarn } from "./product-cost";
import { ProductForm } from "./product-form";
import {
  changeProduct,
  pictureUrl,
  ProductsError,
  putPicture,
  type Parts,
  type Product,
  type ProductsData,
} from "./products-client";
import { counted, each, fromWords, messageOf } from "./products-words";
import styles from "./product-sheet.module.css";
import { Sum } from "./sum";

const failed = (title: string, error: unknown) =>
  notify({
    id: "product-failed",
    tone: "error",
    title,
    message: error instanceof ProductsError ? error.message : undefined,
  });

/** A phone shares the picture and the words together; a computer opens
 *  WhatsApp with the words. */
async function send(product: Product, text: string) {
  const touch =
    typeof navigator.share === "function" &&
    window.matchMedia("(pointer: coarse)").matches;
  if (touch) {
    try {
      const files: File[] = [];
      if (product.picture) {
        const answer = await fetch(pictureUrl(product.picture));
        if (answer.ok)
          files.push(
            new File([await answer.blob()], "product.jpg", {
              type: "image/jpeg",
            }),
          );
      }
      const all = { text, ...(files.length ? { files } : {}) };
      await navigator.share(navigator.canShare?.(all) ? all : { text });
      return;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
    }
  }
  window.open(
    `https://wa.me/?text=${encodeURIComponent(text)}`,
    "_blank",
    "noopener",
  );
}

export function ProductSheet({
  product,
  pieces,
  days,
  canChange,
  commission = null,
  onPage,
  onClose,
}: {
  product: Product | null;
  /** The number the wall answers now. */
  pieces: number;
  days: number;
  canChange: boolean;
  /** This person writes what it costs, or earns of its profit. */
  commission?: ProductsData["commission"];
  onPage: (page: ProductsData) => void;
  onClose: () => void;
}) {
  // What it showed stays while the sheet slides away.
  const [last, setLast] = useState(product);
  const [changing, setChange] = useState<false | "product" | "cost">(false);
  const iPhone = useIPhoneApp();
  // Its pictures for a buyer's name, and the one that is being set up.
  const [covers, setCovers] = useState(false);
  const [draft, setDraft] = useState<CoverDraft | null>(null);
  const { copy } = useOfferCopy();
  const setChanging = (on: false | "product" | "cost") => {
    setChange(on);
    setCovers(false);
    setDraft(null);
  };
  const back = () =>
    draft ? setDraft(null) : covers ? setCovers(false) : setChanging(false);
  if (product && product !== last) {
    if (product.product_id !== last?.product_id) setChanging(false);
    setLast(product);
  }
  const open = product !== null;
  const [was, setWas] = useState(open);
  if (was !== open) {
    setWas(open);
    if (open) setChanging(false);
  }
  useBackClose(open && changing !== false, () => setChanging(false));
  useBackClose(open && covers, () => setCovers(false));
  useBackClose(open && draft !== null, () => setDraft(null));
  const shown = product ?? last;
  if (!shown) return null;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={
        covers
          ? copy.covers
          : changing === "cost"
            ? speech().costs
            : changing
              ? "Change"
              : shown.name
      }
      lead={
        changing ? (
          <button
            type="button"
            className={styles.back}
            aria-label="Back"
            data-sx-feature="product_change_back"
            onClick={back}
          >
            <ChevronLeft size={22} aria-hidden="true" />
          </button>
        ) : undefined
      }
      data-sx-feature="product_sheet"
    >
      {changing === "cost" ? (
        <CostStep product={shown} onDone={() => setChanging(false)} />
      ) : draft ? (
        <CoverEdit
          key={draft.id}
          product={shown}
          draft={draft}
          onPage={onPage}
          onDone={() => setDraft(null)}
        />
      ) : covers ? (
        <Covers product={shown} onEdit={setDraft} />
      ) : changing ? (
        <Change
          product={shown}
          onCovers={() => setCovers(true)}
          onPage={onPage}
          onDone={() => setChanging(false)}
          onOut={onClose}
        />
      ) : (
        <Look
          key={shown.product_id}
          product={shown}
          pieces={pieces}
          days={days}
          canChange={canChange}
          commission={iPhone ? null : commission}
          onPage={onPage}
          onChange={() => setChanging("product")}
          onCost={() => setChanging("cost")}
        />
      )}
    </Sheet>
  );
}

function Look({
  product,
  pieces: first,
  days,
  canChange,
  commission,
  onPage,
  onChange,
  onCost,
}: {
  product: Product;
  pieces: number;
  days: number;
  canChange: boolean;
  commission: ProductsData["commission"];
  onPage: (page: ProductsData) => void;
  onChange: () => void;
  onCost: () => void;
}) {
  const [pieces, setPieces] = useState(first);
  const [picked, setPicked] = useState(
    product.versions.length && !product.prices.length
      ? product.versions[0].version_id
      : null,
  );
  const version =
    product.versions.find((one) => one.version_id === picked) ?? null;
  const one = each(product, pieces, version);
  const left = version ? version.stock : product.left;
  const numbers = counted(product);
  const starts = product.prices.map((line) => line.from);
  const steps = useEarn(product.product_id, commission === "earn");
  const listed = product.prices.length > 1 && !version?.price;
  const alone = listed
    ? undefined
    : earnOf(steps, version?.price ? 1 : (starts[0] ?? 1), version);
  return (
    <div className={styles.look}>
      <div className={styles.show}>
        <Cover
          id={product.product_id}
          name={product.name}
          picture={product.picture}
          whole
          quiet={product.resting}
        />
        {canChange ? <PictureButton product={product} onPage={onPage} /> : null}
      </div>
      <div className={styles.say}>
        {product.versions.length ? (
          <div className={styles.versions} role="group" aria-label="Version">
            {product.prices.length ? (
              <button
                type="button"
                aria-pressed={picked === null}
                data-sx-feature="product_version"
                onClick={() => setPicked(null)}
              >
                Usual
              </button>
            ) : null}
            {product.versions.map((each) => (
              <button
                key={each.version_id}
                type="button"
                aria-pressed={picked === each.version_id}
                data-sx-feature="product_version"
                onClick={() => setPicked(each.version_id)}
              >
                {each.name}
              </button>
            ))}
          </div>
        ) : null}
        <p className={styles.price} aria-live="polite">
          <b key={`${one}`}>{one === null ? "No price yet" : rupees(one)}</b>
          {one !== null && pieces > 1 ? (
            <span>
              {rupees(one * pieces)} for {pieces.toLocaleString("en-IN")}
            </span>
          ) : null}
        </p>
        {alone ? (
          <p className={styles.earn}>
            <EarnWords earn={alone} />
          </p>
        ) : null}
        <Pieces
          value={pieces}
          steps={starts.length > 1 && !version?.price ? starts : [1]}
          onChange={setPieces}
          feature="product_pieces"
        />
        {listed ? (
          <dl className={styles.lines}>
            {product.prices.map((line, at) => {
              const earn = earnOf(steps, line.from, version);
              return (
                <div
                  key={line.from}
                  data-on={
                    (pieces >= line.from &&
                      pieces < (product.prices[at + 1]?.from ?? Infinity)) ||
                    undefined
                  }
                >
                  <dt>{fromWords(line.from)}</dt>
                  <dd>{rupees(line.price)}</dd>
                  {earn ? (
                    <dd className={styles.earn}>
                      <EarnWords earn={earn} />
                    </dd>
                  ) : null}
                </div>
              );
            })}
          </dl>
        ) : null}
        <Sum
          product={product}
          pieces={pieces}
          total={one === null ? null : one * pieces}
        />
        {product.words ? <p className={styles.words}>{product.words}</p> : null}
        <p className={styles.small}>
          {product.resting ? <span>Not offered now</span> : null}
          {left !== null ? (
            <span>
              {left === 0
                ? "None left"
                : `${left.toLocaleString("en-IN")} in stock`}
            </span>
          ) : null}
          {numbers ? (
            <span>
              {numbers}
              {product.money ? `, ${bigRupees(product.money)}` : ""} in {days}{" "}
              days
            </span>
          ) : null}
          {product.link ? (
            <a
              href={product.link}
              target="_blank"
              rel="noopener noreferrer"
              data-sx-feature="product_link"
            >
              Its page
              <ExternalLink size={14} aria-hidden="true" />
            </a>
          ) : null}
        </p>
        {commission === "cost" ? (
          <button
            type="button"
            className={styles.add}
            data-sx-feature="product_cost_open"
            onClick={onCost}
          >
            {speech().open}
          </button>
        ) : null}
        <div className={styles.act}>
          <HeroCall
            mark={<WhatsAppMark />}
            disabled={product.resting}
            data-sx-feature="product_send"
            onClick={() =>
              void send(product, messageOf(product, pieces, version))
            }
          >
            Send
          </HeroCall>
          {canChange ? (
            <button
              type="button"
              className={styles.disc}
              aria-label="Change"
              data-sx-feature="product_change"
              onClick={onChange}
            >
              <Pencil size={21} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function PictureButton({
  product,
  onPage,
}: {
  product: Product;
  onPage: (page: ProductsData) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const put = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      onPage(await putPicture(product.product_id, await shrinkPhoto(file)));
    } catch (error) {
      failed("The picture isn’t in", error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className={styles.camera}
        aria-label={product.picture ? "Another picture" : "Add its picture"}
        aria-busy={busy}
        disabled={busy}
        data-sx-feature="product_picture"
        onClick={() => input.current?.click()}
      >
        <Camera size={20} aria-hidden="true" />
        {product.picture ? null : (
          <span>{busy ? "Coming" : "Add its picture"}</span>
        )}
      </button>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        hidden
        onChange={(event) => {
          void put(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
    </>
  );
}

function Change({
  product,
  onCovers,
  onPage,
  onDone,
  onOut,
}: {
  product: Product;
  onCovers: () => void;
  onPage: (page: ProductsData) => void;
  onDone: () => void;
  onOut: () => void;
}) {
  const { copy } = useOfferCopy();
  const [busy, setBusy] = useState(false);
  // What stood here when the change began: somebody else's change since is said.
  const [mark] = useState(product.mark);
  const save = async (parts: Parts, after: () => void) => {
    setBusy(true);
    try {
      onPage(await changeProduct(product.product_id, parts));
      after();
    } catch (error) {
      failed("Not changed", error);
      setBusy(false);
    }
  };
  const out = () =>
    void save({ out: true }, () => {
      onOut();
      notify({
        id: "product-out",
        tone: "success",
        title: `${product.name} is off the shelf`,
        timeout: 9000,
        action: {
          label: "Undo",
          icon: "none",
          run: () =>
            void changeProduct(product.product_id, { out: false }).then(
              onPage,
              (error) => failed("Not brought back", error),
            ),
        },
      });
    });
  return (
    <ProductForm
      product={product}
      busy={busy}
      save="Save"
      onSave={(parts) => void save({ ...parts, mark }, onDone)}
      also={
        <button
          type="button"
          className={styles.add}
          aria-haspopup="true"
          data-sx-feature="product_covers"
          onClick={onCovers}
        >
          <Type size={17} aria-hidden="true" />
          {copy.covers}
        </button>
      }
    >
      <div className={styles.foot}>
        <button
          type="button"
          disabled={busy}
          data-sx-feature="product_rest"
          onClick={() => void save({ resting: !product.resting }, onDone)}
        >
          {product.resting ? "Offer it again" : "Stop offering it"}
        </button>
        <button
          type="button"
          disabled={busy}
          data-sx-feature="product_out"
          onClick={out}
        >
          Remove it
        </button>
      </div>
    </ProductForm>
  );
}
