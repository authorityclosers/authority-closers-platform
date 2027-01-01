"use client";

/**
 * /leads/products: the shelf (owner's order, 26 Dec 2026). A wall of what the
 * company sells, the most wanted first, with one question over it: how many?
 * Every price on the wall answers it. A tap opens the product; new ones come
 * from a file, from the website or by hand, and their pictures land one by one.
 */

import { Plus, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { AcquisitionShell } from "../../acquisition-shell";
import { SlideText } from "../../report-library/call-parts";
import { SignedOutWelcome } from "../../shell/signed-out-welcome";
import { FromBefore } from "../../ui/from-before";
import { PageHeader, Skeleton } from "../../ui/kit";
import { useWorkspaceAccess } from "../../workspace-access";
import { notify } from "../../notice-center";
import { rupees } from "../money/money-words";
import { BringIn, type Way } from "./bring-in";
import { Cover } from "./cover";
import { FirstDay } from "./first-day";
import { Pieces } from "./pieces";
import { ProductSheet } from "./product-sheet";
import {
  changeProduct,
  fetchPicture,
  ProductsError,
  readProducts,
  undoTake,
  type Product,
  type ProductsData,
  type Taken,
} from "./products-client";
import {
  counted,
  each,
  inOrder,
  matches,
  steps,
  stockWords,
} from "./products-words";
import styles from "./products.module.css";

const BACK = { href: "/leads", label: "Leads" };
/** From so many on, looking is slower than typing. */
const SEARCH_FROM = 9;

export const sayFailed = (title: string, error: unknown) =>
  notify({
    id: "products-failed",
    tone: "error",
    title,
    message: error instanceof ProductsError ? error.message : undefined,
  });

export function ProductsSkeleton() {
  return (
    <AcquisitionShell authenticated={false} loading active="leads">
      <PageHeader title="Products" titleInBar back={BACK} />
      <ProductsWaiting />
    </AcquisitionShell>
  );
}

/** The wall's own shape while it is read. */
export function ProductsWaiting() {
  return (
    <div className={styles.page} aria-busy="true">
      <div className={styles.tools} aria-hidden="true">
        <Skeleton width="100%" height={52} />
      </div>
      <div className={styles.wall} aria-hidden="true">
        {[0, 1, 2, 3, 4, 5].map((at) => (
          <span key={at} className={styles.ghost}>
            <span />
            <Skeleton width="82%" height={16} />
            <Skeleton width="46%" height={22} />
          </span>
        ))}
      </div>
    </div>
  );
}

type Read =
  | { state: "loading" }
  /** `old`: a later read failed, so it stands as it was at `at`. */
  | { state: "ready"; page: ProductsData; at: number; old?: "still" | "again" }
  | { state: "failed"; words: string };

export function ProductsView() {
  const [read, setRead] = useState<Read>({ state: "loading" });
  const [pieces, setPieces] = useState(1);
  const [typed, setTyped] = useState("");
  const [opened, setOpened] = useState<string | null>(null);
  const [bringing, setBringing] = useState<Way | null>(null);
  const [landing, setLanding] = useState<ReadonlySet<string>>(new Set());
  const [showOut, setShowOut] = useState(false);
  const turn = useRef(0);
  const alive = useRef(true);

  const keep = useCallback((page: ProductsData) => {
    turn.current += 1;
    setRead({ state: "ready", page, at: Date.now() });
  }, []);
  const load = useCallback(async (signal?: AbortSignal) => {
    const mine = ++turn.current;
    try {
      const page = await readProducts(signal);
      if (mine === turn.current)
        setRead({ state: "ready", page, at: Date.now() });
    } catch (error) {
      if (signal?.aborted || mine !== turn.current) return;
      const words =
        error instanceof ProductsError ? error.message : "It didn’t load.";
      setRead((now) =>
        now.state === "ready"
          ? { ...now, old: "still" }
          : { state: "failed", words },
      );
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the read's answer
    void load(controller.signal);
    const back = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener("visibilitychange", back);
    return () => {
      alive.current = false;
      controller.abort();
      document.removeEventListener("visibilitychange", back);
    };
  }, [load]);

  /** Pictures from a website or a file, one after the other, as they come. */
  const hang = async (pictures: Taken["pictures"]) => {
    setLanding(new Set(pictures.map((one) => one.product_id)));
    let missed = 0;
    for (const one of pictures) {
      if (!alive.current) return;
      try {
        const page = await fetchPicture(one.product_id, one.url);
        if (!alive.current) return;
        keep(page);
      } catch {
        missed += 1;
      }
      setLanding((now) => {
        const next = new Set(now);
        next.delete(one.product_id);
        return next;
      });
    }
    if (missed)
      notify({
        id: "products-pictures",
        tone: "info",
        title: `${missed} ${missed === 1 ? "picture" : "pictures"} didn’t open`,
        message: "Tap a product to add its picture.",
        timeout: 8000,
      });
  };
  const taken = (done: Taken) => {
    keep(done.page);
    setBringing(null);
    notify({
      id: "products-taken",
      tone: "success",
      title: done.added
        ? `${done.added} ${done.added === 1 ? "product" : "products"} on the shelf`
        : `${done.changed} changed`,
      message:
        done.added && done.changed ? `${done.changed} changed` : undefined,
      timeout: 9000,
      action: done.added
        ? {
            label: "Undo",
            icon: "none",
            run: () =>
              void undoTake(done.batch).then(keep, (error) =>
                sayFailed("Not taken back", error),
              ),
          }
        : undefined,
    });
    void hang(done.pictures);
  };

  const page = read.state === "ready" ? read.page : null;
  const live = useMemo(
    () => inOrder((page?.products ?? []).filter((one) => !one.out)),
    [page],
  );
  const out = (page?.products ?? []).filter((one) => one.out);
  const offered = steps(live);
  const shown = typed.trim() ? live.filter((one) => matches(one, typed)) : live;
  const product =
    page?.products.find((one) => one.product_id === opened) ?? null;

  return (
    <>
      <PageHeader title="Products" titleInBar back={BACK} />
      {read.state === "ready" && read.old ? (
        <FromBefore
          at={read.at}
          busy={read.old === "again"}
          onRetry={() => {
            setRead({ ...read, old: "again" });
            void load();
          }}
        />
      ) : null}
      {read.state === "loading" ? (
        <ProductsWaiting />
      ) : read.state === "failed" ? (
        <div className={styles.failed}>
          <p>{read.words}</p>
          <button
            type="button"
            className={styles.pill}
            data-sx-feature="products_retry"
            onClick={() => {
              setRead({ state: "loading" });
              void load();
            }}
          >
            Try again
          </button>
        </div>
      ) : (
        <div className={styles.page}>
          {!live.length ? (
            <FirstDay
              canChange={read.page.can_change}
              priceList={read.page.price_list}
              onWay={setBringing}
            />
          ) : (
            <>
              {offered.length ||
              live.length >= SEARCH_FROM ||
              read.page.can_change ? (
                <div className={styles.tools}>
                  {offered.length ? (
                    <Pieces
                      value={pieces}
                      steps={offered}
                      onChange={setPieces}
                      feature="products_pieces"
                      beside
                    />
                  ) : null}
                  {live.length >= SEARCH_FROM ? (
                    <label className={styles.search}>
                      <Search size={18} aria-hidden="true" />
                      <input
                        type="search"
                        enterKeyHint="search"
                        autoComplete="off"
                        placeholder={`Search ${live.length} products`}
                        aria-label="Search products"
                        data-sx-feature="products_search"
                        value={typed}
                        onChange={(event) => setTyped(event.target.value)}
                      />
                      {typed ? (
                        <button
                          type="button"
                          aria-label="Clear"
                          data-sx-feature="products_search_clear"
                          onClick={() => setTyped("")}
                        >
                          <X size={18} aria-hidden="true" />
                        </button>
                      ) : null}
                    </label>
                  ) : null}
                  {read.page.can_change ? (
                    <button
                      type="button"
                      className={styles.pill}
                      data-sx-feature="products_add"
                      onClick={() => setBringing("ways")}
                    >
                      <Plus size={18} strokeWidth={2.4} aria-hidden="true" />
                      Add
                    </button>
                  ) : null}
                </div>
              ) : null}
              {shown.length ? (
                <ul className={styles.wall} aria-label="Products">
                  {shown.map((one, at) => (
                    <li
                      key={one.product_id}
                      style={{ "--at": Math.min(at, 9) } as React.CSSProperties}
                    >
                      <OnTheWall
                        product={one}
                        pieces={offered.length ? pieces : 1}
                        landing={landing.has(one.product_id)}
                        onOpen={() => setOpened(one.product_id)}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={styles.none}>Nothing is called that.</p>
              )}
            </>
          )}
          {read.page.can_change && out.length ? (
            <section className={styles.out}>
              <button
                type="button"
                className={styles.quiet}
                aria-expanded={showOut}
                data-sx-feature="products_out_show"
                onClick={() => setShowOut((now) => !now)}
              >
                {out.length} removed
              </button>
              {showOut ? (
                <ul>
                  {out.map((one) => (
                    <li key={one.product_id}>
                      <Cover
                        small
                        quiet
                        id={one.product_id}
                        name={one.name}
                        picture={one.picture}
                      />
                      <strong>
                        <SlideText>{one.name}</SlideText>
                      </strong>
                      <button
                        type="button"
                        className={styles.quiet}
                        data-sx-feature="products_out_back"
                        onClick={() =>
                          void changeProduct(one.product_id, {
                            out: false,
                          }).then(keep, (error) =>
                            sayFailed("Not brought back", error),
                          )
                        }
                      >
                        Bring back
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}
        </div>
      )}
      <ProductSheet
        product={product}
        pieces={pieces}
        days={page?.days ?? 90}
        canChange={page?.can_change ?? false}
        commission={page?.commission ?? null}
        onPage={keep}
        onClose={() => setOpened(null)}
      />
      {page?.can_change ? (
        <BringIn
          way={bringing}
          priceList={page.price_list}
          onWay={setBringing}
          onTaken={taken}
          onAdded={(next, name) => {
            keep(next);
            setBringing(null);
            // It opens at once: its picture is the next thing to add.
            setOpened(
              next.products.find((one) => one.name === name)?.product_id ??
                null,
            );
          }}
        />
      ) : null}
    </>
  );
}

function OnTheWall({
  product,
  pieces,
  landing,
  onOpen,
}: {
  product: Product;
  pieces: number;
  landing: boolean;
  onOpen: () => void;
}) {
  const one = each(product, pieces);
  // Versions that cost less than the product itself are where it starts.
  const versions = product.versions
    .map((version) => version.price)
    .filter((price): price is number => price !== null);
  const from =
    one === null && versions.length
      ? Math.min(...versions)
      : one !== null && versions.some((price) => price !== one)
        ? Math.min(one, ...versions)
        : null;
  const price = from ?? one;
  const left = stockWords(product.left);
  const numbers = counted(product);
  return (
    <button
      type="button"
      className={styles.item}
      data-sx-feature="products_open"
      onClick={onOpen}
    >
      <Cover
        id={product.product_id}
        name={product.name}
        picture={product.picture}
        quiet={product.resting || product.left === 0}
      >
        {landing ? <span className={styles.landing} /> : null}
        {product.resting ? (
          <span className={styles.tag}>Not offered</span>
        ) : left ? (
          <span className={styles.tag}>{left}</span>
        ) : null}
      </Cover>
      <strong>
        <SlideText>{product.name}</SlideText>
      </strong>
      <b data-none={price === null || undefined} key={`${price}`}>
        {price === null ? (
          "No price yet"
        ) : (
          <>
            {from !== null ? <small>from </small> : null}
            {rupees(price)}
          </>
        )}
      </b>
      {pieces > 1 && price !== null ? (
        <span className={styles.sum}>
          {rupees(price * pieces)} for {pieces.toLocaleString("en-IN")}
        </span>
      ) : numbers ? (
        <span className={styles.sum}>{numbers}</span>
      ) : null}
    </button>
  );
}

export function ProductsRoute() {
  const access = useWorkspaceAccess();
  const authenticated =
    access?.authenticated === true &&
    access.status === "ready" &&
    !!access.context;
  if (!authenticated) {
    const loading =
      !access || access.authenticated === null || access.status === "loading";
    return loading ? (
      <ProductsSkeleton />
    ) : (
      <AcquisitionShell
        authenticated={access?.authenticated === true}
        active="leads"
      >
        <SignedOutWelcome
          title="Sign in to see your products"
          text="What you sell, with its price for any number."
        />
      </AcquisitionShell>
    );
  }
  return (
    <AcquisitionShell authenticated active="leads">
      <ProductsView
        key={`${access.context?.personId}:${access.context?.tenantId}`}
      />
    </AcquisitionShell>
  );
}
