"use client";

/**
 * A special price for this lead alone: the seller says how many and at what
 * price, the founder says yes, no, or names another, with a last day. A no is
 * only a no: the sheet has no place for a reason, and says none.
 */

import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { HeroCall } from "../../dashboard/hero-call";
import { notify } from "../../notice-center";
import { Skeleton } from "../../ui/kit";
import { Sheet } from "../../ui/sheet";
import { rupees } from "../money/money-words";
import { newCommand, ProductsError } from "../products/products-client";
import { PIECES_MOST, PRICE_MOST, whole } from "../products/products-words";
import { askedWords, givenWords } from "./price-words";
import {
  answerPrice,
  askPrice,
  readPrices,
  takeBackPrice,
  type LeadPrices,
  type PriceAnswer,
  type SpecialPrice,
} from "./say-client";
import styles from "./say.module.css";

/** The same words sent again are the same command. */
function useCommand() {
  const last = useRef({ said: "", id: "" });
  return (said: string) => {
    if (last.current.said !== said) last.current = { said, id: newCommand() };
    return last.current.id;
  };
}

type Run = (what: () => Promise<LeadPrices>, title: string) => Promise<void>;

function Asking({
  lead,
  data,
  busy,
  run,
}: {
  lead: string;
  data: LeadPrices;
  busy: boolean;
  run: Run;
}) {
  const [product, setProduct] = useState(data.products[0]?.product_id ?? "");
  const [pieces, setPieces] = useState("");
  const [each, setEach] = useState("");
  const command = useCommand();
  const many = whole(pieces, PIECES_MOST);
  const price = whole(each, PRICE_MOST);
  return (
    <div className={styles.view}>
      {data.products.length > 1 ? (
        <label className={styles.field}>
          <span>Product</span>
          <span className={styles.select}>
            <select
              data-sx-feature="say_price_product"
              value={product}
              onChange={(event) => setProduct(event.target.value)}
            >
              {data.products.map((one) => (
                <option key={one.product_id} value={one.product_id}>
                  {one.name}
                </option>
              ))}
            </select>
            <ChevronDown size={18} aria-hidden="true" />
          </span>
        </label>
      ) : null}
      <div className={styles.pair}>
        <label className={styles.field}>
          <span>Pieces</span>
          <input
            inputMode="numeric"
            autoComplete="off"
            data-sx-feature="say_price_pieces"
            value={pieces}
            onChange={(event) => setPieces(event.target.value)}
          />
        </label>
        <label className={styles.field}>
          <span>₹ for one</span>
          <input
            inputMode="numeric"
            autoComplete="off"
            data-sx-feature="say_price_each"
            value={each}
            onChange={(event) => setEach(event.target.value)}
          />
        </label>
      </div>
      {many && price ? (
        <p className={styles.total}>
          Together <b>{rupees(many * price)}</b>
        </p>
      ) : null}
      <HeroCall
        phone={false}
        disabled={busy || !many || !price}
        data-sx-feature="say_price_ask"
        onClick={() =>
          void run(
            () =>
              askPrice(lead, command(`${product}:${many}:${price}`), {
                pieces: many!,
                each: price!,
                product_id: product || null,
              }),
            "Not asked",
          )
        }
      >
        Ask the founder
      </HeroCall>
    </div>
  );
}

function Deciding({
  lead,
  data,
  one,
  busy,
  run,
}: {
  lead: string;
  data: LeadPrices;
  one: SpecialPrice;
  busy: boolean;
  run: Run;
}) {
  const [other, setOther] = useState<string | null>(null);
  const [until, setUntil] = useState(one.until ?? data.last_day);
  const command = useCommand();
  const price = other === null ? null : whole(other, PRICE_MOST);
  const say = (answer: PriceAnswer) =>
    void run(
      () =>
        answerPrice(
          lead,
          one.id,
          command(`${one.id}:${JSON.stringify(answer)}`),
          one.state === "waits" ? answer : { ...answer, instead: true },
        ),
      "Not saved",
    );
  return (
    <>
      {other === null ? null : (
        <label className={styles.field}>
          <span>₹ for one</span>
          <input
            // Opened to be typed into.
            autoFocus
            inputMode="numeric"
            autoComplete="off"
            data-sx-feature="say_price_other_each"
            value={other}
            onChange={(event) => setOther(event.target.value)}
          />
        </label>
      )}
      <label className={styles.field}>
        <span>Last day</span>
        <input
          type="date"
          required
          data-sx-feature="say_price_until"
          value={until}
          onChange={(event) => setUntil(event.target.value)}
        />
      </label>
      <HeroCall
        phone={false}
        disabled={busy || !until || (other !== null && !price)}
        data-sx-feature="say_price_yes"
        onClick={() =>
          say(
            other === null
              ? { answer: "yes", until }
              : { answer: "other", each: price!, until },
          )
        }
      >
        {other === null
          ? `Yes, ${rupees(one.asked)} each`
          : price
            ? `Give ${rupees(price)} each`
            : "Give this price"}
      </HeroCall>
      <div className={`${styles.pair} ${styles.either}`}>
        <button
          type="button"
          className={styles.quiet}
          disabled={busy}
          data-sx-feature="say_price_other"
          onClick={() => setOther((now) => (now === null ? "" : null))}
        >
          {other === null ? "Another price" : "Their price"}
        </button>
        {one.state === "no" ? null : (
          <button
            type="button"
            className={styles.quiet}
            disabled={busy}
            data-sx-feature="say_price_no"
            onClick={() => say({ answer: "no" })}
          >
            No
          </button>
        )}
      </div>
    </>
  );
}

function Price({
  lead,
  data,
  one,
  busy,
  run,
  onAgain,
}: {
  lead: string;
  data: LeadPrices;
  one: SpecialPrice;
  busy: boolean;
  run: Run;
  onAgain: () => void;
}) {
  const command = useCommand();
  const [changing, setChanging] = useState(false);
  const stands = one.state === "yes" || one.state === "other";
  return (
    <div className={styles.view}>
      <div className={styles.price}>
        <strong>
          {stands
            ? givenWords(one)
            : one.state === "no"
              ? "Your founder said no"
              : one.state === "ended"
                ? "Ended"
                : askedWords(one)}
        </strong>
        <small>
          {stands
            ? "Only for this lead"
            : one.state === "waits"
              ? data.can_answer
                ? [`${one.by} asks`, one.product].filter(Boolean).join(" · ")
                : "Waiting for your founder"
              : "The usual price stands"}
        </small>
      </div>
      {data.can_answer && (one.state === "waits" || changing) ? (
        <Deciding lead={lead} data={data} one={one} busy={busy} run={run} />
      ) : null}
      {data.can_answer && one.state !== "waits" ? (
        <button
          type="button"
          className={styles.quiet}
          disabled={busy}
          aria-expanded={changing}
          data-sx-feature="say_price_change"
          onClick={() => setChanging((now) => !now)}
        >
          {changing ? "Leave it as it is" : "Change the answer"}
        </button>
      ) : null}
      {data.can_answer && stands && !changing ? (
        <button
          type="button"
          className={styles.quiet}
          disabled={busy}
          data-sx-feature="say_price_end"
          onClick={() =>
            void run(
              () =>
                answerPrice(lead, one.id, command(`${one.id}:ended`), {
                  answer: "ended",
                }),
              "Not ended",
            )
          }
        >
          End it now
        </button>
      ) : null}
      {(one.mine || data.can_ask) && one.state === "waits" ? (
        <button
          type="button"
          className={styles.quiet}
          disabled={busy}
          data-sx-feature="say_price_back"
          onClick={() =>
            void run(
              () => takeBackPrice(lead, one.id, command(`${one.id}:back`)),
              "Not taken back",
            )
          }
        >
          Take it back
        </button>
      ) : null}
      {data.can_ask && one.state !== "waits" ? (
        <button
          type="button"
          className={styles.quiet}
          data-sx-feature="say_price_again"
          onClick={onAgain}
        >
          Ask for another price
        </button>
      ) : null}
    </div>
  );
}

export function PriceSheet({
  lead,
  open,
  onClose,
  onSaved,
}: {
  lead: string;
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [data, setData] = useState<LeadPrices | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [again, setAgain] = useState(false);
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    const leaving = new AbortController();
    readPrices(lead, leaving.signal).then(setData, (error: unknown) => {
      if (!leaving.signal.aborted)
        setFailed(
          error instanceof ProductsError ? error.message : "Not loaded",
        );
    });
    return () => leaving.abort();
  }, [lead, open, round]);
  const run: Run = async (what, title) => {
    setBusy(true);
    try {
      setData(await what());
      setAgain(false);
      onSaved();
    } catch (error) {
      notify({
        id: "say-price",
        tone: "error",
        title,
        message: error instanceof ProductsError ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };
  const one =
    data?.asked.find(({ state }) => state === "waits") ?? data?.asked[0];
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Special price"
      data-sx-feature="say_price_sheet"
    >
      {data ? (
        one && !(again && data.can_ask) ? (
          <Price
            key={`${one.id}:${one.state}:${one.each}:${one.until}`}
            lead={lead}
            data={data}
            one={one}
            busy={busy}
            run={run}
            onAgain={() => setAgain(true)}
          />
        ) : data.can_ask ? (
          <Asking lead={lead} data={data} busy={busy} run={run} />
        ) : (
          <p className={styles.nothing}>Nobody asked for one</p>
        )
      ) : failed ? (
        <p className={styles.nothing} role="alert">
          {failed}
          <button
            type="button"
            className={styles.quiet}
            data-sx-feature="say_price_retry"
            onClick={() => {
              setFailed(null);
              setRound((now) => now + 1);
            }}
          >
            Try again
          </button>
        </p>
      ) : (
        <div className={styles.loading} aria-busy="true">
          <Skeleton width="62%" height={32} />
          <Skeleton width="100%" height={48} />
          <Skeleton width="100%" height={56} />
        </div>
      )}
    </Sheet>
  );
}
