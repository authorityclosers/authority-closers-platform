"use client";

/**
 * "Things to send" from a chat: one list with the company's price list, places,
 * links and answers, and the ready messages under them. A tap shows the message
 * as the customer will get it, with room for other words and for answers to
 * tap; Send is the second tap. Only what is ready stands here.
 */

import {
  ChevronLeft,
  FileText,
  Link2,
  Plus,
  SendHorizontal,
  Tag,
  Type,
  Zap,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Skeleton } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { readLead } from "../leads/leads-client";
import {
  alongOf,
  firstOffer,
  OfferChoice,
  type Offer,
} from "../leads/products/offer";
import { useIPhoneApp } from "../in-app-client";
import { NameSheet } from "../leads/products/name-sheet";
import { OfferSheet } from "../leads/products/offer-sheet";
import { over, useOfferCopy } from "../leads/products/offer-words";
import { PaySheet } from "../leads/products/pay-sheet";
import {
  onOffer,
  ProductPick,
  useProducts,
} from "../leads/products/product-pick";
import type { LeadSales } from "../leads/products/products-client";
import type { ChatDetail } from "./chats-client";
import reply from "./composer.module.css";
import { MessageLook, ThingIcon } from "./message-look";
import { BUILT_IN, quickText } from "./quick-replies";
import {
  about,
  asList,
  BUTTON_LETTERS,
  MOST_BUTTONS,
  MOST_ROWS,
  onButtons,
  readShelf,
  ready,
  ROW_LETTERS,
  whyNot,
  type Choice,
  type ProductOffer,
  type Shelf,
  type Thing,
} from "./things-client";
import styles from "./things.module.css";

/** A message on its way to be read and sent: words, a thing, answers to tap. */
export type Along = {
  words: string;
  thing: Thing | null;
  choices: Choice[];
  /** The product it offers. */
  offer?: ProductOffer;
};

/** Answers everybody may give; the shelf's own things stand beside them. */
const PLAIN = ["Call me", "Yes", "Not now"];

export const SHELF_HREF = "/settings/apps/whatsapp/things";

/** The shelf while something on the screen needs it. */
export function useShelf(open: boolean): {
  shelf: Shelf | null;
  failed: boolean;
  again: () => void;
} {
  const [shelf, setShelf] = useState<Shelf | null>(null);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    readShelf(controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        setShelf(next);
        setFailed(false);
      },
      () => !controller.signal.aborted && setFailed(true),
    );
    return () => controller.abort();
  }, [open, round]);
  return { shelf, failed, again: () => setRound((value) => value + 1) };
}

/** What the lead wants and paid, read when the shelf opens. */
function useLeadSales(open: boolean, leadId?: string | null) {
  const [sales, setSales] = useState<LeadSales | null>(null);
  useEffect(() => {
    if (!open || !leadId) return;
    const controller = new AbortController();
    readLead(leadId, controller.signal).then(
      (lead) => !controller.signal.aborted && setSales(lead?.sales ?? null),
      () => undefined, // The rest of the shelf works without it.
    );
    return () => controller.abort();
  }, [open, leadId]);
  return [sales, setSales] as const;
}

function Back({ onBack }: { onBack: () => void }) {
  return (
    <button
      data-sx-feature="chats_things_back"
      type="button"
      className={styles.back}
      onClick={onBack}
    >
      <ChevronLeft size={20} aria-hidden="true" />
      Back
    </button>
  );
}

/** The message as they will get it, to change and to send. */
function Look({
  start,
  shelf,
  buttons,
  most,
  onBack,
  onSend,
  children,
}: {
  start: Along;
  shelf: Shelf | null;
  /** The channel takes answers to tap. */
  buttons: boolean;
  most?: number;
  onBack?: () => void;
  onSend: (what: Along) => void;
  /** What stands over the message and writes it. */
  children?: ReactNode;
}) {
  const { thing } = start;
  const [words, setWords] = useState(start.words);
  const [choices, setChoices] = useState(start.choices);
  const [adding, setAdding] = useState(
    () => buttons && !thing && !start.choices.length,
  );
  const [own, setOwn] = useState("");
  // A second tap before the sheet is gone sends nothing more.
  const gone = useRef(false);
  const wrong = whyNot(words, thing, choices, most);
  const full = choices.length >= (thing?.file ? MOST_BUTTONS : MOST_ROWS);
  const has = (title: string) =>
    choices.some((one) => one.title.toLowerCase() === title.toLowerCase());
  const put = (one: Choice) => {
    if (!full && !has(one.title)) setChoices([...choices, one]);
  };
  const things = onButtons(shelf).filter(
    (one) =>
      one.id !== thing?.id && !choices.some((each) => each.thing === one.id),
  );
  const letters = asList([...choices, { title: "" }])
    ? ROW_LETTERS
    : BUTTON_LETTERS;
  return (
    <div className={styles.step} data-offer={start.offer ? "" : undefined}>
      {children}
      {onBack ? <Back onBack={onBack} /> : null}
      <MessageLook
        words={words}
        thing={thing}
        choices={choices}
        onDrop={(at) => setChoices(choices.filter((_, index) => index !== at))}
      >
        <textarea
          data-sx-feature="chats_things_words"
          aria-label="Your words"
          placeholder={
            thing?.file || thing?.place ? "Add a line" : "Write your question"
          }
          rows={1}
          value={words}
          onChange={(event) => setWords(event.target.value)}
        />
      </MessageLook>
      {buttons && !adding && !full ? (
        <button
          data-sx-feature="chats_things_answers"
          type="button"
          className={styles.more}
          onClick={() => setAdding(true)}
        >
          <Plus size={18} aria-hidden="true" />
          Buttons they can tap
        </button>
      ) : null}
      {buttons && adding && !full ? (
        <section className={styles.picks} aria-label="Buttons they can tap">
          {[
            ...things.map((one) => ({ thing: one.id, title: one.name })),
            ...PLAIN.map((title) => ({ title })),
          ]
            .filter((one) => !has(one.title))
            .map((one: Choice) => (
              <button
                key={one.thing ?? one.title}
                data-sx-feature="chats_things_answer_add"
                type="button"
                onClick={() => put(one)}
              >
                <Plus size={14} aria-hidden="true" />
                {one.title}
              </button>
            ))}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const title = own.replace(/\s+/g, " ").trim();
              if (!title) return;
              put({ title });
              setOwn("");
            }}
          >
            <input
              data-sx-feature="chats_things_answer_own"
              aria-label="Your own button"
              placeholder="Your own button"
              maxLength={letters}
              value={own}
              onChange={(event) => setOwn(event.target.value)}
            />
            <button
              data-sx-feature="chats_things_answer_own_add"
              data-sx-kind="submit"
              type="submit"
              disabled={!own.trim() || has(own.trim())}
            >
              Add
            </button>
          </form>
        </section>
      ) : null}
      {wrong && (words.trim() || choices.length) ? (
        <p className={styles.wrong} role="status">
          {wrong}
        </p>
      ) : null}
      <button
        data-sx-feature="chats_things_send"
        type="button"
        className={styles.send}
        disabled={Boolean(wrong)}
        onClick={() => {
          if (gone.current) return;
          gone.current = true;
          onSend({ words: words.trim(), thing, choices, offer: start.offer });
        }}
      >
        <SendHorizontal size={18} aria-hidden="true" />
        Send
      </button>
    </div>
  );
}

function Rows({
  name,
  things,
  onPick,
}: {
  name: string;
  things: Thing[];
  onPick: (thing: Thing) => void;
}) {
  if (!things.length) return null;
  return (
    <ul className={styles.rows} aria-label={name}>
      {things.map((thing) => (
        <li key={thing.id}>
          <button
            data-sx-feature="chats_things_pick"
            type="button"
            onClick={() => onPick(thing)}
          >
            <span className={styles.tile}>
              <ThingIcon thing={thing} />
            </span>
            <span>
              <strong>{thing.name}</strong>
              <small>{about(thing)}</small>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function ThingsSheet({
  open,
  start,
  onClose,
  detail,
  leadId,
  leadName,
  onWords,
  onFile,
  onSend,
}: {
  open: boolean;
  /** Straight to one message, e.g. the one that stood ready. */
  start?: Along | null;
  onClose: () => void;
  detail: ChatDetail;
  /** Whose chat it is: what they want and paid stands on the lead. */
  leadId?: string | null;
  leadName?: string | null;
  /** A ready message goes into the reply box. */
  onWords: (words: string) => void;
  /** A file made here goes into this chat; missing where it takes none. */
  onFile?: (file: File, words?: string, offerId?: string) => void;
  onSend: (what: Along) => void;
}) {
  const { copy } = useOfferCopy();
  const whatsapp = detail.channel === "whatsapp";
  const { shelf, failed, again } = useShelf(open);
  const [picked, setPicked] = useState<Along | null>(null);
  // The company's products and its own Razorpay, where it has them.
  const [sales, setSales] = useLeadSales(open && !start, leadId);
  const [selling, setSelling] = useState(false);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [paying, setPaying] = useState(false);
  const [making, setMaking] = useState<"offer" | "name" | null>(null);
  const goods = useProducts(open && selling);
  // The iPhone app shows no payments.
  const pays = !useIPhoneApp() && sales?.pay;
  const look = start ?? picked ?? (offer ? alongOf(offer, whatsapp) : null);
  // Messenger and Instagram take words from here: a link, a place, an answer.
  const fits = (thing: Thing) => whatsapp || !thing.file;
  // A pin is WhatsApp's own: elsewhere the place goes as its address and link.
  const here = (thing: Thing): Thing =>
    whatsapp || !thing.place
      ? thing
      : { ...thing, place: { ...thing.place, latitude: null } };
  const pick = (thing: Thing) =>
    setPicked({ words: thing.words, thing, choices: [] });
  const things = ready(shelf).filter(fits).map(here);
  const quick = detail.quick?.length ? detail.quick : BUILT_IN;
  if (paying && sales && leadId)
    return (
      <PaySheet
        lead={leadId}
        sales={sales}
        open={open}
        onClose={onClose}
        onSales={setSales}
        onWords={onWords}
      />
    );
  if (making && sales && leadId) {
    const its = {
      lead: leadId,
      buyer: leadName ?? "",
      sales,
      open,
      onClose,
      onSales: setSales,
    };
    return making === "name" ? (
      <NameSheet {...its} onFile={onFile} />
    ) : (
      <OfferSheet
        {...its}
        onFile={onFile}
        onWords={
          onFile
            ? undefined
            : (words) => onSend({ words, thing: null, choices: [] })
        }
      />
    );
  }
  // One that stands can still go, also where nothing new is offered.
  const offers = sales?.can_offer || sales?.offers?.some((one) => !over(one));
  return (
    <Sheet
      wide="center"
      open={open}
      onClose={onClose}
      title={
        offer
          ? offer.product.name
          : look
            ? (look.thing?.name ?? "Ask with buttons")
            : selling
              ? "Products"
              : "Things to send"
      }
    >
      {look ? (
        <Look
          // Another number or version writes the message anew.
          key={
            offer
              ? `${offer.product.product_id}:${offer.pieces}:${offer.version}`
              : (look.thing?.id ?? "ask")
          }
          start={look}
          shelf={shelf}
          buttons={whatsapp}
          most={
            whatsapp ? undefined : detail.channel === "instagram" ? 1000 : 2000
          }
          onBack={start || offer ? undefined : () => setPicked(null)}
          onSend={(what) => {
            onClose();
            onSend(what);
          }}
        >
          {offer ? (
            <>
              <Back onBack={() => setOffer(null)} />
              <OfferChoice offer={offer} onChange={setOffer} />
            </>
          ) : null}
        </Look>
      ) : selling ? (
        <div className={styles.step}>
          <Back onBack={() => setSelling(false)} />
          <ProductPick
            products={goods.page ? onOffer(goods.page) : null}
            failed={goods.failed}
            onAgain={goods.again}
            onPick={(product) => setOffer(firstOffer(product))}
          />
        </div>
      ) : (
        <div className={styles.body}>
          {sales?.products || pays || offers ? (
            <ul className={styles.rows} aria-label="To sell">
              {sales?.products ? (
                <li>
                  <button
                    data-sx-feature="chats_products"
                    type="button"
                    aria-haspopup="dialog"
                    onClick={() => setSelling(true)}
                  >
                    <span className={styles.tile}>
                      <Tag size={20} strokeWidth={1.9} aria-hidden="true" />
                    </span>
                    <span>
                      <strong>Products</strong>
                      <small>With the price for as many as they want</small>
                    </span>
                  </button>
                </li>
              ) : null}
              {offers ? (
                <li>
                  <button
                    data-sx-feature="chats_offer"
                    type="button"
                    aria-haspopup="dialog"
                    onClick={() => setMaking("offer")}
                  >
                    <span className={styles.tile}>
                      <FileText
                        size={20}
                        strokeWidth={1.9}
                        aria-hidden="true"
                      />
                    </span>
                    <span>
                      <strong>{copy.offer}</strong>
                      <small>{copy.offerAbout}</small>
                    </span>
                  </button>
                </li>
              ) : null}
              {sales?.can_name && onFile ? (
                <li>
                  <button
                    data-sx-feature="chats_name"
                    type="button"
                    aria-haspopup="dialog"
                    onClick={() => setMaking("name")}
                  >
                    <span className={styles.tile}>
                      <Type size={20} strokeWidth={1.9} aria-hidden="true" />
                    </span>
                    <span>
                      <strong>{copy.nameOnIt}</strong>
                      <small>{copy.nameAbout}</small>
                    </span>
                  </button>
                </li>
              ) : null}
              {pays ? (
                <li>
                  <button
                    data-sx-feature="chats_pay"
                    type="button"
                    aria-haspopup="dialog"
                    onClick={() => setPaying(true)}
                  >
                    <span className={styles.tile}>
                      <Link2 size={20} strokeWidth={1.9} aria-hidden="true" />
                    </span>
                    <span>
                      <strong>Payment link</strong>
                      <small>They pay you online</small>
                    </span>
                  </button>
                </li>
              ) : null}
            </ul>
          ) : null}
          {!shelf && !failed ? (
            <div className={styles.ghosts} role="status" aria-label="Loading">
              {[0, 1, 2].map((at) => (
                <Skeleton key={at} width="100%" height={56} />
              ))}
            </div>
          ) : null}
          {failed && !shelf ? (
            <p className={styles.empty}>
              This list didn&rsquo;t load.
              <button
                data-sx-feature="chats_things_again"
                type="button"
                onClick={again}
              >
                Try again
              </button>
            </p>
          ) : null}
          {shelf && !things.length ? (
            <p className={styles.empty}>
              {shelf.canManage
                ? "Your price list, brochure, place and links go here."
                : "Nothing here yet. Your manager adds the price list, brochure and links."}
            </p>
          ) : null}
          <Rows
            name="Things to send"
            things={things.filter((one) => !one.question)}
            onPick={pick}
          />
          {shelf?.canManage ? (
            <Link
              data-sx-feature="chats_things_fill"
              className={styles.more}
              href={SHELF_HREF}
            >
              <Plus size={18} aria-hidden="true" />
              {things.length ? "Add or change" : "Add the first one"}
            </Link>
          ) : null}
          {things.some((one) => one.question) ? (
            <>
              <h3 className={styles.head}>Answers</h3>
              <Rows
                name="Answers"
                things={things.filter((one) => one.question)}
                onPick={pick}
              />
            </>
          ) : null}
          {whatsapp && shelf ? (
            <button
              data-sx-feature="chats_things_ask"
              type="button"
              className={styles.more}
              onClick={() => setPicked({ words: "", thing: null, choices: [] })}
            >
              <Plus size={18} aria-hidden="true" />
              Ask with buttons
            </button>
          ) : null}
          <h3 className={styles.head}>Quick replies</h3>
          <ul className={reply.quickList}>
            {quick.map((each) => {
              const words = quickText(each.text, detail, leadName);
              return (
                <li key={each.key}>
                  <button
                    data-sx-feature="chats_quick_pick"
                    type="button"
                    onClick={() => {
                      onClose();
                      onWords(words);
                    }}
                  >
                    <strong>{each.label}</strong>
                    <span>{words}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Sheet>
  );
}

/** The one way to the shelf, over the reply box. */
export function ThingsChip({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      data-sx-feature="chats_things_open"
      type="button"
      className={reply.quickChip}
      aria-haspopup="dialog"
      aria-label="Things to send"
      onClick={onOpen}
    >
      <Zap size={15} strokeWidth={2} aria-hidden="true" />
      <span>
        Things
        <span className={reply.spare} data-spare="">
          {" "}
          to send
        </span>
      </span>
    </button>
  );
}
