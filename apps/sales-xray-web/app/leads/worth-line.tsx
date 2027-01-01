"use client";

/**
 * What an open lead may bring: "May bring ₹7,200 · 30 × ₹240". It shows where
 * one usual price does not say it already; a tap sets it, as an amount or, where
 * the company's price goes by the number, as how many they want. An estimate,
 * never revenue. And money given back on a Won lead: a part lowers what the sale
 * brought, all of it opens the lead again; its history keeps both.
 */

import { TrendingUp } from "lucide-react";
import { useId, useRef, useState } from "react";

import { useIPhoneApp } from "../in-app-client";
import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import {
  cameBack,
  commandId,
  LeadsError,
  readLead,
  restOpen,
  saveRefund,
  saveWorth,
  type CameBack,
  type LeadDetail,
  type RestOpen,
  type SaleRest,
} from "./leads-client";
import pick from "./interest-pick.module.css";
import now from "./lead-now.module.css";
import { whenWords } from "./money/money-words";
import same from "./money/same-question.module.css";
import styles from "./price-ask.module.css";
import { amountOf } from "./pipeline/amount";
import { endLink } from "./products/pay-client";
import { ProductsError, type PayLink } from "./products/products-client";
import { priceWords, readBack } from "./price-talk";

const WHOLE = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const full = (value: number) => `₹${WHOLE.format(value)}`;
const MOST_PIECES = 1_000_000;

/** The page says it on a line of its own. A price told to them stands there
 *  already (price-line.tsx). */
export const saysWorth = ({ worth, price }: LeadDetail) =>
  !!worth?.amount &&
  !(
    worth.by === "quoted" &&
    price?.said === "quoted" &&
    price.amount === worth.amount
  );

/** Where the figure comes from, in few words; nothing for one a person set. */
export function worthFrom(worth: NonNullable<LeadDetail["worth"]>) {
  if (worth.by === "pieces" && worth.pieces && worth.each)
    return `${WHOLE.format(worth.pieces)} × ${full(worth.each)}`;
  if (worth.by === "quoted") return "Quoted to them";
  if (worth.by === "file") return "From their form";
  if (worth.by === "kind") return "As others like it";
  if (worth.by !== "usual") return null;
  return worth.low && worth.high
    ? `Your sales: ${full(worth.low)} to ${full(worth.high)}`
    : "Your usual sale";
}

export function WorthLine({
  detail,
  onOpen,
}: {
  detail: LeadDetail;
  onOpen: () => void;
}) {
  const { worth } = detail;
  if (!worth?.amount || !saysWorth(detail)) return null;
  const from = worthFrom(worth);
  const said = (
    <>
      <TrendingUp size={16} aria-hidden="true" />
      <strong>May bring {priceWords(worth.amount)}</strong>
      {from ? <span>{from}</span> : null}
    </>
  );
  return detail.can_edit && detail.takes_worth ? (
    <button
      type="button"
      className={styles.line}
      aria-haspopup="dialog"
      data-sx-feature="lead_worth"
      onClick={onOpen}
    >
      {said}
      <span className={now.readerOnly}>Change it</span>
    </button>
  ) : (
    <p className={styles.line}>{said}</p>
  );
}

const piecesOf = (text: string) => {
  const plain = text.replace(/[\s,]/g, "");
  const value = /^\d{1,7}$/.test(plain) ? Number(plain) : 0;
  return value >= 1 && value <= MOST_PIECES ? value : null;
};

/** One request; the same one sent again after a lost answer is one change. */
function useSend(
  onClose: () => void,
  /** True: the sheet stays open, it has one more thing to say. */
  onSaved: (next: LeadDetail) => boolean | void,
  /** A refusal that is a question: true when the sheet asks it. */
  asks?: (failure: unknown) => boolean,
) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sent = useRef<{ what: string; command: string } | null>(null);
  const send = async (
    what: string,
    run: (command: string) => Promise<LeadDetail>,
  ) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    if (sent.current?.what !== what)
      sent.current = { what, command: commandId() };
    try {
      if (onSaved(await run(sent.current.command))) setBusy(false);
      else onClose();
    } catch (failure) {
      if (!asks?.(failure))
        setError(
          failure instanceof LeadsError
            ? failure.message
            : "Not saved. Try again.",
        );
      setBusy(false);
    }
  };
  return { busy, error, setError, send };
}

function ErrorLine({ text }: { text: string | null }) {
  return text ? (
    <p className={styles.error} role="alert">
      {text}
    </p>
  ) : null;
}

export function WorthSheet({
  detail,
  onClose,
  onSaved,
}: {
  detail: LeadDetail;
  onClose: () => void;
  onSaved: (next: LeadDetail) => void;
}) {
  const id = useId();
  const { worth } = detail;
  const leadId = detail.lead.lead_id;
  const wasAmount = worth?.by === "set" && worth.amount ? worth.amount : null;
  const wasPieces =
    !wasAmount && worth?.pieces_from === "person" ? worth.pieces : null;
  const [text, setText] = useState(wasAmount ? full(wasAmount) : "");
  const [pieces, setPieces] = useState(
    worth?.by_pieces && !wasAmount && worth.pieces
      ? WHOLE.format(worth.pieces)
      : "",
  );
  const { busy, error, setError, send } = useSend(onClose, onSaved);
  const amount = amountOf(text);
  const many = piecesOf(pieces);
  const answer = text.trim()
    ? amount && { amount }
    : many
      ? { pieces: many }
      : null;
  const same = text.trim()
    ? amount === wasAmount
    : !!many && many === worth?.pieces && worth.by === "pieces";
  const save = (what: { amount?: number; pieces?: number }) =>
    void send(JSON.stringify(what), (command) =>
      saveWorth(leadId, what, command),
    );
  return (
    <Sheet open onClose={onClose} title="What it may bring">
      <form
        className={styles.sheet}
        onSubmit={(event) => {
          event.preventDefault();
          if (same) onClose();
          else if (answer) save(answer);
        }}
      >
        {worth?.by_pieces ? (
          <div className={pick.pick}>
            <label className={pick.label} htmlFor={`${id}-pieces`}>
              How many do they want?
            </label>
            <input
              id={`${id}-pieces`}
              className={pick.input}
              data-sx-feature="lead_worth_pieces"
              inputMode="numeric"
              autoComplete="off"
              enterKeyHint="done"
              maxLength={9}
              placeholder="25"
              value={pieces}
              aria-invalid={(pieces.trim() !== "" && !many) || undefined}
              // One of the two is said, never both.
              onChange={(event) => {
                setPieces(event.target.value);
                setText("");
                setError(null);
              }}
            />
          </div>
        ) : null}
        <div className={pick.pick}>
          <label className={pick.label} htmlFor={`${id}-amount`}>
            {worth?.by_pieces ? "Or the amount" : "Amount"}
          </label>
          <div className={styles.amount}>
            <input
              id={`${id}-amount`}
              className={pick.input}
              data-sx-feature="lead_worth_amount"
              autoComplete="off"
              enterKeyHint="done"
              maxLength={24}
              placeholder="₹12,000"
              aria-describedby={`${id}-back`}
              value={text}
              aria-invalid={(text.trim() !== "" && !amount) || undefined}
              onChange={(event) => {
                setText(event.target.value);
                setPieces("");
                setError(null);
              }}
            />
            <div className={styles.back} id={`${id}-back`} aria-live="polite">
              {amount ? <strong>{readBack(amount)}</strong> : null}
            </div>
          </div>
        </div>
        <ErrorLine text={error} />
        <div className={styles.acts}>
          {wasAmount || wasPieces ? (
            <button
              type="button"
              className={styles.off}
              data-sx-feature="lead_worth_remove"
              disabled={busy}
              onClick={() => save({})}
            >
              Take it off
            </button>
          ) : (
            <span />
          )}
          <Button
            type="submit"
            variant="primary"
            data-sx-feature="lead_worth_save"
            disabled={busy || !answer}
          >
            {busy ? "Saving…" : "Save"}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

/** Razorpay told of that amount already: is what they write another refund? A no
 *  writes nothing down, since that money is counted. */
function AnotherQuestion({
  found,
  busy,
  onYes,
  onNo,
}: {
  found: CameBack[];
  busy: boolean;
  onYes: () => void;
  onNo: () => void;
}) {
  const iPhone = useIPhoneApp();
  const last = found.reduce<string | null>(
    (at, one) => (one.at && (!at || one.at > at) ? one.at : at),
    null,
  );
  const day = last ? whenWords(last) : "";
  const when = day && (/^\d/.test(day) ? ` on ${day}` : ` ${day}`);
  const often =
    found.length > 1
      ? ` ${found.length} times${when ? `, last${when}` : ""}`
      : when;
  return (
    <section className={same.ask} aria-label="Another refund?" role="alert">
      <strong>Is this another one?</strong>
      <p>
        {/* The iPhone app speaks of no payment links. */}
        {iPhone
          ? `${full(found[0]!.amount)} was already given back${often}.`
          : `${full(found[0]!.amount)} already came back through Razorpay${often}.`}
      </p>
      <div>
        <button
          type="button"
          disabled={busy}
          data-sx-feature="lead_refund_another"
          onClick={onYes}
        >
          {busy ? "Saving…" : "Yes, another"}
        </button>
        <button
          type="button"
          disabled={busy}
          data-sx-feature="lead_refund_same"
          onClick={onNo}
        >
          No, the same
        </button>
      </div>
    </section>
  );
}

/** Razorpay told of other amounts already: what they write can hold one of them,
 *  or be a part of one. Only what is beyond those they tap is written down. */
function IncludedQuestion({
  found,
  amount,
  busy,
  onSay,
}: {
  found: CameBack[];
  amount: number;
  busy: boolean;
  /** What is new of it, in rupees; 0 writes nothing down. */
  onSay: (rest: number) => void;
}) {
  const iPhone = useIPhoneApp();
  const sum = (ids: string[]) =>
    found.reduce(
      (all, one) => (ids.includes(one.refund_id) ? all + one.amount : all),
      0,
    );
  const every = found.map((one) => one.refund_id);
  const [taken, setTaken] = useState(sum(every) === amount ? every : []);
  const rest = Math.max(0, Math.round(amount - sum(taken)));
  return (
    <section className={same.ask} aria-label="What does it include?">
      <strong>Is one of these in the {full(amount)}?</strong>
      <p>
        {/* The iPhone app speaks of no payment links. */}
        {iPhone
          ? "Already counted as given back."
          : "Already counted, told by Razorpay."}
      </p>
      <div>
        {found.map((one) => (
          <button
            key={one.refund_id}
            type="button"
            className={pick.pill}
            aria-pressed={taken.includes(one.refund_id)}
            disabled={busy}
            data-sx-feature="lead_refund_included"
            onClick={() =>
              setTaken((was) =>
                was.includes(one.refund_id)
                  ? was.filter((id) => id !== one.refund_id)
                  : [...was, one.refund_id],
              )
            }
          >
            {full(one.amount)}
            {one.at ? `, ${whenWords(one.at)}` : null}
          </button>
        ))}
      </div>
      <Button
        variant="primary"
        disabled={busy}
        data-sx-feature="lead_refund_beyond"
        onClick={() => onSay(rest)}
      >
        {busy
          ? "Saving…"
          : rest
            ? `Write down ${full(rest)}`
            : "It is all counted"}
      </Button>
    </section>
  );
}

/** The sale is off, and somebody can still pay by a link made for it. */
function LinkStillWorks({
  amounts,
  busy,
  onEnd,
  onLeave,
}: {
  amounts: number[];
  busy: boolean;
  onEnd: () => void;
  onLeave: () => void;
}) {
  const one = amounts.length === 1;
  return (
    <section
      className={same.ask}
      aria-label="The payment link still works"
      role="alert"
    >
      <strong>
        {one
          ? "The payment link still works"
          : `${amounts.length} payment links still work`}
      </strong>
      <p>
        The sale is off. If they pay {amounts.map(full).join(" or ")} by{" "}
        {one ? "it" : "one"}, the lead is Won again.
      </p>
      <div>
        <button
          type="button"
          disabled={busy}
          data-sx-feature="lead_refund_end_link"
          onClick={onEnd}
        >
          {busy ? "Ending…" : one ? "End the link" : "End them"}
        </button>
        <button
          type="button"
          disabled={busy}
          data-sx-feature="lead_refund_leave_link"
          onClick={onLeave}
        >
          {one ? "Leave it" : "Leave them"}
        </button>
      </div>
    </section>
  );
}

/** All that came in went back, and a part is still to pay. Only a person knows
 *  whether the sale is off; until one of the two is tapped nothing is saved. */
function RestQuestion({
  open,
  busy,
  canUndo,
  onSay,
}: {
  open: RestOpen;
  busy: boolean;
  canUndo: boolean;
  onSay: (rest: SaleRest) => void;
}) {
  return (
    <section
      className={same.ask}
      aria-label="What about the rest?"
      role="alert"
    >
      <strong>What about the other {full(open.still_to_pay)}?</strong>
      <p>
        {canUndo
          ? `${full(open.came_in)} is all that came in.`
          : `${full(open.came_in)} is all that came in. Is the sale off? A manager takes it back.`}
      </p>
      <div>
        {canUndo ? (
          <button
            type="button"
            disabled={busy}
            data-sx-feature="lead_refund_sale_off"
            onClick={() => onSay("off")}
          >
            Sale is off
          </button>
        ) : null}
        <button
          type="button"
          disabled={busy}
          data-sx-feature="lead_refund_still_due"
          onClick={() => onSay("still_due")}
        >
          They still pay the rest
        </button>
      </div>
    </section>
  );
}

/** Writes down money that was given back. Nothing is paid from here. */
export function RefundSheet({
  detail,
  canUndo,
  onClose,
  onSaved,
}: {
  detail: LeadDetail;
  /** All of it takes the sale back, which only a manager may do. */
  canUndo: boolean;
  onClose: () => void;
  onSaved: (next: LeadDetail) => void;
}) {
  const id = useId();
  const brought = detail.won_amount ?? null;
  const [text, setText] = useState("");
  const [asked, setAsked] = useState<CameBack[]>([]);
  const [others, setOthers] = useState<string[]>([]);
  const [open, setOpen] = useState<RestOpen | null>(null);
  const iPhone = useIPhoneApp();
  // Links that nobody paid yet, on a lead whose sale was just taken back.
  const [links, setLinks] = useState<PayLink[] | null>(null);
  const { busy, error, setError, send } = useSend(
    onClose,
    (next) => {
      onSaved(next);
      const left =
        next.lead?.stage === "won" || iPhone || !next.can_edit
          ? []
          : (next.sales?.links ?? []).filter((one) => one.state === "open");
      setLinks(left.length ? left : null);
      return left.length > 0;
    },
    (failure) => {
      const found = cameBack(failure);
      const rest = restOpen(failure);
      setAsked(found);
      setOpen(rest);
      return found.length > 0 || rest !== null;
    },
  );
  const [ending, setEnding] = useState(false);
  const amount = amountOf(text);
  const all = brought === null || amount === brought;
  const tooMuch = brought !== null && !!amount && amount > brought;
  const ready = all ? canUndo : !!amount && !tooMuch;
  const save = (
    another: string[] = others,
    rest?: SaleRest,
    // Only this much of it is new.
    part?: number,
  ) => {
    setOthers(another);
    if (part) setText(full(part));
    const much = part ?? (all ? undefined : amount!);
    void send(JSON.stringify([much ?? "all", another, rest]), (command) =>
      saveRefund(detail.lead.lead_id, much, command, another, rest),
    );
  };
  const endLinks = async () => {
    setEnding(true);
    try {
      for (const one of links ?? [])
        await endLink(detail.lead.lead_id, one.link_id);
      onClose();
    } catch (failure) {
      setError(
        failure instanceof ProductsError ? failure.message : "Not ended.",
      );
      setEnding(false);
    }
    // One can have been paid a moment ago: the lead as it is now.
    void readLead(detail.lead.lead_id, undefined, true).then(
      onSaved,
      () => undefined,
    );
  };
  const say = (words: string) => {
    setText(words);
    setAsked([]);
    setOthers([]);
    setOpen(null);
    setError(null);
  };
  if (links)
    return (
      <Sheet open onClose={onClose} title="Money given back">
        <div className={styles.sheet}>
          <LinkStillWorks
            amounts={links.map((one) => one.amount)}
            busy={ending}
            onEnd={() => void endLinks()}
            onLeave={onClose}
          />
          <ErrorLine text={error} />
        </div>
      </Sheet>
    );
  const included =
    asked.length > 0 &&
    asked.some((one) => one.amount !== (amount ?? brought ?? one.amount));
  return (
    <Sheet open onClose={onClose} title="Money given back">
      <form
        className={styles.sheet}
        onSubmit={(event) => {
          event.preventDefault();
          if (ready && !asked.length && !open) save();
        }}
      >
        {brought === null ? null : (
          <div className={pick.pick}>
            <label className={pick.label} htmlFor={`${id}-amount`}>
              Of {full(brought)}, how much?
            </label>
            <input
              id={`${id}-amount`}
              className={pick.input}
              data-sx-feature="lead_refund_amount"
              autoComplete="off"
              enterKeyHint="done"
              maxLength={24}
              placeholder="₹500"
              aria-describedby={`${id}-left`}
              value={text}
              aria-invalid={
                (text.trim() !== "" && (!amount || tooMuch)) || undefined
              }
              onChange={(event) => say(event.target.value)}
            />
            {canUndo ? (
              <div className={pick.pills}>
                <button
                  type="button"
                  className={pick.pill}
                  aria-pressed={all}
                  data-sx-feature="lead_refund_all"
                  onClick={() => say(full(brought))}
                >
                  All of it
                </button>
              </div>
            ) : null}
          </div>
        )}
        <div className={styles.back} id={`${id}-left`} aria-live="polite">
          {open || asked.length
            ? null
            : all && canUndo
              ? "The sale is taken back and the lead opens again."
              : all
                ? "A manager takes a whole sale back."
                : tooMuch
                  ? `The sale brought ${full(brought!)}`
                  : amount
                    ? `${full(brought! - amount)} stays`
                    : null}
        </div>
        <ErrorLine text={error} />
        {included ? (
          <IncludedQuestion
            key={asked.map((one) => one.refund_id).join()}
            found={asked}
            amount={amount ?? brought!}
            busy={busy}
            onSay={(rest) => {
              const ids = [
                ...new Set([...others, ...asked.map((one) => one.refund_id)]),
              ];
              if (!rest) onClose();
              else if (rest === (amount ?? brought)) save(ids);
              else save(ids, undefined, rest);
            }}
          />
        ) : asked.length ? (
          <AnotherQuestion
            found={asked}
            busy={busy}
            onYes={() => save(asked.map((one) => one.refund_id))}
            onNo={onClose}
          />
        ) : open ? (
          <RestQuestion
            open={open}
            busy={busy}
            canUndo={canUndo}
            onSay={(rest) => save(others, rest)}
          />
        ) : (
          <div className={styles.acts}>
            <span />
            <Button
              type="submit"
              variant="primary"
              data-sx-feature="lead_refund_save"
              disabled={busy || !ready}
            >
              {busy ? "Saving…" : "Save"}
            </Button>
          </div>
        )}
      </form>
    </Sheet>
  );
}
