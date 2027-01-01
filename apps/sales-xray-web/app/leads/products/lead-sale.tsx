"use client";

/**
 * On a lead: what they want to buy, with its price today, and the payment
 * links made for them. A line for each, one tap to change or to see. Nothing
 * of it is there while the company has no products and no Razorpay.
 */

import {
  ChevronDown,
  ChevronLeft,
  FileText,
  Link2,
  Plus,
  Type,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { HeroCall } from "../../dashboard/hero-call";
import { useIPhoneApp } from "../../in-app-client";
import { notify } from "../../notice-center";
import { SlideText } from "../../report-library/call-parts";
import { useBackClose } from "../../ui/back-close";
import { Sheet } from "../../ui/sheet";
import { readLead, type LeadDetail } from "../leads-client";
import { rupees } from "../money/money-words";
import { SameQuestion } from "../money/same-question";
import { SameRefundQuestion } from "./same-refund";
import { Cover } from "./cover";
import styles from "./lead-sale.module.css";
import { onOffer, ProductPick, useProducts } from "./product-pick";
import {
  newCommand,
  ProductsError,
  saveWants,
  type LeadSales,
  type Product,
} from "./products-client";
import { LinkIcon } from "./link-icon";
import { NameSheet } from "./name-sheet";
import { OfferSheet } from "./offer-sheet";
import { dayIn, over, useOfferCopy } from "./offer-words";
import { PaySheet } from "./pay-sheet";
import { linkWords } from "./pay-words";
import {
  each,
  PIECES_MOST,
  PRICE_MOST,
  wantWords,
  whole,
} from "./products-words";

export function LeadSaleLines({
  sales,
  canEdit,
  onWants,
  onPay,
  onOffer: onOffers,
  onName,
  question,
}: {
  sales: LeadSales | null | undefined;
  canEdit: boolean;
  /** "Same ₹4,000?" under the link it is about. */
  question?: React.ReactNode;
  onWants: () => void;
  onPay: () => void;
  onOffer?: () => void;
  onName?: () => void;
}) {
  const { copy, tongue } = useOfferCopy();
  if (!sales) return null;
  const { wants, total } = sales;
  // The newest that says something; an ended one is history.
  const link = sales.links.find((one) => one.state !== "ended");
  const addWants = canEdit && sales.products && !wants.length;
  const addPay = canEdit && sales.pay && !link;
  // The newest that still stands, else the newest.
  const offers = onOffers ? (sales.offers ?? []) : [];
  const offer = offers.find((one) => !over(one)) ?? offers[0];
  const addOffer = Boolean(onOffers && canEdit && sales.can_offer && !offer);
  const named = Boolean(
    onName && (canEdit ? sales.can_name : sales.names?.length),
  );
  const adds = addWants || addPay || addOffer || named;
  if (!wants.length && !link && !offer && !adds && !question) return null;
  const { said, more } = wantWords(wants);
  const inside = (
    <>
      <span className={styles.pile}>
        {wants.slice(0, 3).map((one, at) => (
          <Cover
            key={`${one.product_id}:${at}`}
            small
            id={one.product_id ?? one.name}
            name={one.name}
            picture={one.picture}
          />
        ))}
      </span>
      <strong>
        <SlideText>{said}</SlideText>
        {more ? <small>{more}</small> : null}
      </strong>
      {total ? <b>{rupees(total)}</b> : null}
    </>
  );
  return (
    <div className={styles.lines}>
      {wants.length ? (
        canEdit ? (
          <button
            type="button"
            className={styles.line}
            aria-haspopup="dialog"
            aria-label={`They want ${[said, more].filter(Boolean).join(" ")}${total ? `, ${rupees(total)}` : ""}. Change it`}
            data-sx-feature="lead_wants"
            onClick={onWants}
          >
            {inside}
          </button>
        ) : (
          <p className={styles.line}>{inside}</p>
        )
      ) : null}
      {offer ? (
        <button
          type="button"
          className={styles.line}
          aria-haspopup="dialog"
          data-sx-feature="lead_offer"
          onClick={onOffers}
        >
          <span className={styles.icon}>
            <FileText size={18} aria-hidden="true" />
          </span>
          <strong>
            {copy.offer}
            <small>
              {(over(offer) ? copy.ended : copy.until)(
                dayIn(offer.until, tongue),
              )}
            </small>
          </strong>
          <b>{rupees(offer.total)}</b>
        </button>
      ) : null}
      {link ? (
        <button
          type="button"
          className={styles.line}
          data-state={link.state}
          aria-haspopup="dialog"
          data-sx-feature="lead_pay"
          onClick={onPay}
        >
          <LinkIcon link={link} />
          <strong>{linkWords(link)}</strong>
        </button>
      ) : null}
      {question ? <div className={styles.question}>{question}</div> : null}
      {adds ? (
        <p className={styles.adds}>
          {addWants ? (
            <button
              type="button"
              className={styles.quiet}
              aria-haspopup="dialog"
              data-sx-feature="lead_wants_add"
              onClick={onWants}
            >
              <Plus size={17} aria-hidden="true" />
              Product
            </button>
          ) : null}
          {addOffer ? (
            <button
              type="button"
              className={styles.quiet}
              aria-haspopup="dialog"
              data-sx-feature="lead_offer_add"
              onClick={onOffers}
            >
              <FileText size={17} aria-hidden="true" />
              {copy.offer}
            </button>
          ) : null}
          {named ? (
            <button
              type="button"
              className={styles.quiet}
              aria-haspopup="dialog"
              data-sx-feature="lead_name"
              onClick={onName}
            >
              <Type size={17} aria-hidden="true" />
              {copy.nameOnIt}
            </button>
          ) : null}
          {addPay ? (
            <button
              type="button"
              className={styles.quiet}
              aria-haspopup="dialog"
              data-sx-feature="lead_pay_add"
              onClick={onPay}
            >
              <Link2 size={17} aria-hidden="true" />
              Payment link
            </button>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

/** All of it on the lead's page: the lines and the sheets they open. */
export function LeadSale({
  detail,
  onChanged,
}: {
  detail: LeadDetail;
  onChanged: (next: LeadDetail) => void;
}) {
  const [opened, setOpened] = useState<{
    what: "wants" | "pay" | "offer" | "name";
    round: number;
    open: boolean;
  } | null>(null);
  const { lead } = detail;
  // The iPhone app shows what they want, and no payments.
  const iPhone = useIPhoneApp();
  const sales =
    detail.sales && iPhone
      ? { ...detail.sales, pay: false, links: [], same: [], same_refunds: [] }
      : detail.sales;
  // A payment that came in while its sheet is open is put on the lead as it is
  // then, not as it was when the sheet opened.
  const now = useRef(detail);
  useEffect(() => {
    now.current = detail;
  });
  if (!sales) return null;
  const open = (what: "wants" | "pay" | "offer" | "name") =>
    setOpened((was) => ({ what, round: (was?.round ?? 0) + 1, open: true }));
  const phone = detail.phone?.includes("*") ? null : detail.phone;
  const close = () => setOpened((was) => was && { ...was, open: false });
  const paid = (next: LeadSales) =>
    next.links.reduce((sum, one) => sum + one.paid - one.back, 0);
  const put = (next: LeadSales) => {
    const before = now.current.sales;
    onChanged({ ...now.current, sales: next });
    // Money came in or went back: its stage and its history changed with it.
    if (before && paid(before) !== paid(next))
      void readLead(lead.lead_id, undefined, true).then(
        onChanged,
        () => undefined,
      );
  };
  const again = () =>
    void readLead(lead.lead_id, undefined, true).then(
      onChanged,
      () => undefined,
    );
  // One at a time: an answer can settle the next.
  const refund = detail.can_edit ? sales.same_refunds?.[0] : undefined;
  return (
    <>
      <LeadSaleLines
        sales={sales}
        canEdit={Boolean(detail.can_edit)}
        onWants={() => open("wants")}
        onPay={() => open("pay")}
        onOffer={() => open("offer")}
        onName={() => open("name")}
        question={
          detail.can_edit && sales.same?.length
            ? sales.same.map((ask) => (
                <SameQuestion
                  key={ask.pay_id}
                  lead={lead.lead_id}
                  ask={ask}
                  onDone={() => {
                    onChanged({
                      ...now.current,
                      sales: { ...sales, same: [] },
                    });
                    again();
                  }}
                />
              ))
            : refund && (
                <SameRefundQuestion
                  key={refund.refund_id}
                  lead={lead.lead_id}
                  ask={refund}
                  onDone={(next) => {
                    onChanged({ ...now.current, sales: next });
                    again();
                  }}
                />
              )
        }
      />
      {opened?.what === "wants" ? (
        <WantsSheet
          key={opened.round}
          lead={lead.lead_id}
          sales={sales}
          open={opened.open}
          onClose={close}
          onSaved={put}
        />
      ) : null}
      {opened?.what === "pay" ? (
        <PaySheet
          key={opened.round}
          lead={lead.lead_id}
          phone={phone}
          sales={sales}
          canEdit={Boolean(detail.can_edit)}
          open={opened.open}
          onClose={close}
          onSales={put}
        />
      ) : null}
      {opened?.what === "offer" ? (
        <OfferSheet
          key={opened.round}
          lead={lead.lead_id}
          buyer={lead.name ?? ""}
          phone={phone}
          language={lead.language}
          sales={sales}
          canEdit={Boolean(detail.can_edit)}
          open={opened.open}
          onClose={close}
          onSales={put}
          // It went out: its stage and its history changed with it.
          onSent={() =>
            void readLead(lead.lead_id, undefined, true).then(
              onChanged,
              () => undefined,
            )
          }
        />
      ) : null}
      {opened?.what === "name" ? (
        <NameSheet
          key={opened.round}
          lead={lead.lead_id}
          buyer={lead.name ?? ""}
          phone={phone}
          sales={sales}
          canEdit={Boolean(detail.can_edit)}
          open={opened.open}
          onClose={close}
          onSales={put}
        />
      ) : null}
    </>
  );
}

type Draft = {
  key: number;
  product: Product;
  version: string | null;
  pieces: string;
  /** Typed by hand; empty follows the price list. */
  each: string;
};
let keys = 0;

export function WantsSheet({
  lead,
  sales,
  open,
  onClose,
  onSaved,
}: {
  lead: string;
  sales: LeadSales;
  open: boolean;
  onClose: () => void;
  onSaved: (sales: LeadSales) => void;
}) {
  const { page, failed, again } = useProducts(open);
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [picking, setPicking] = useState(!sales.wants.length);
  const [busy, setBusy] = useState(false);
  const command = useRef<{ said: string; id: string } | null>(null);
  // The lead's own lines, once the products they are about are here.
  if (page && drafts === null)
    setDrafts(
      sales.wants.flatMap((want) => {
        const product = page.products.find(
          (one) => one.product_id === want.product_id,
        );
        return product
          ? [
              {
                key: ++keys,
                product,
                version: want.version_id,
                pieces: String(want.pieces),
                each: want.by_hand && want.each ? String(want.each) : "",
              },
            ]
          : [];
      }),
    );
  const lines = drafts ?? [];
  const read = lines.map((one) => {
    const many = whole(one.pieces, PIECES_MOST);
    const version =
      one.product.versions.find((each) => each.version_id === one.version) ??
      null;
    const usual = many === null ? null : each(one.product, many, version);
    const typed = one.each.trim() ? whole(one.each, PRICE_MOST) : null;
    return {
      many,
      usual,
      typed,
      bad: many === null || (Boolean(one.each.trim()) && typed === null),
      amount:
        many !== null && (typed ?? usual) !== null
          ? many * (typed ?? usual)!
          : null,
    };
  });
  const total = read.reduce((sum, one) => sum + (one.amount ?? 0), 0);
  const bad = read.some((one) => one.bad);
  const change = (at: number, part: Partial<Draft>) =>
    setDrafts((now) =>
      (now ?? []).map((one, index) =>
        index === at ? { ...one, ...part } : one,
      ),
    );
  const picks = picking || (drafts !== null && !lines.length);
  useBackClose(open && picks && lines.length > 0, () => setPicking(false));
  const save = async (next: Draft[]) => {
    const wants = next.map((one) => ({
      product_id: one.product.product_id,
      ...(one.version ? { version_id: one.version } : {}),
      pieces: whole(one.pieces, PIECES_MOST) ?? 1,
      ...(one.each.trim() ? { each: whole(one.each, PRICE_MOST) } : {}),
    }));
    const said = JSON.stringify(wants);
    if (command.current?.said !== said)
      command.current = { said, id: newCommand() };
    setBusy(true);
    try {
      onSaved(await saveWants(lead, command.current.id, wants));
      onClose();
    } catch (error) {
      notify({
        id: "lead-wants",
        tone: "error",
        title: "Not saved",
        message: error instanceof ProductsError ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={picks ? "Which one?" : "What they want"}
      lead={
        picks && lines.length ? (
          <button
            type="button"
            className={styles.back}
            aria-label="Back"
            data-sx-feature="lead_wants_back"
            onClick={() => setPicking(false)}
          >
            <ChevronLeft size={22} aria-hidden="true" />
          </button>
        ) : undefined
      }
      data-sx-feature="lead_wants_sheet"
    >
      {picks || drafts === null ? (
        <ProductPick
          products={page ? onOffer(page) : null}
          failed={failed}
          onAgain={again}
          onPick={(product) => {
            setDrafts((now) => [
              ...(now ?? []),
              {
                key: ++keys,
                product,
                version:
                  product.prices.length || !product.versions.length
                    ? null
                    : product.versions[0].version_id,
                pieces: "1",
                each: "",
              },
            ]);
            setPicking(false);
          }}
        />
      ) : (
        <div className={styles.view}>
          <ul className={styles.wants}>
            {lines.map((one, at) => (
              <li key={one.key}>
                <Cover
                  small
                  id={one.product.product_id}
                  name={one.product.name}
                  picture={one.product.picture}
                />
                <div>
                  <strong>
                    <SlideText>{one.product.name}</SlideText>
                  </strong>
                  {one.product.versions.length ? (
                    <span className={styles.select}>
                      {" "}
                      <select
                        aria-label={`Version of ${one.product.name}`}
                        data-sx-feature="lead_wants_version"
                        value={one.version ?? ""}
                        onChange={(event) =>
                          change(at, { version: event.target.value || null })
                        }
                      >
                        {one.product.prices.length ? (
                          <option value="">Usual</option>
                        ) : null}
                        {one.product.versions.map((version) => (
                          <option
                            key={version.version_id}
                            value={version.version_id}
                          >
                            {version.name}
                          </option>
                        ))}
                      </select>
                      <ChevronDown size={18} aria-hidden="true" />
                    </span>
                  ) : null}
                  <span className={styles.sum}>
                    <input
                      inputMode="numeric"
                      autoComplete="off"
                      aria-label={`How many ${one.product.name}`}
                      value={one.pieces}
                      onChange={(event) =>
                        change(at, { pieces: event.target.value })
                      }
                      onFocus={(event) => event.target.select()}
                    />
                    <i aria-hidden="true">×</i>
                    <input
                      inputMode="numeric"
                      autoComplete="off"
                      aria-label={`Price of one ${one.product.name}`}
                      placeholder={
                        read[at].usual === null ? "₹" : rupees(read[at].usual!)
                      }
                      value={one.each}
                      onChange={(event) =>
                        change(at, { each: event.target.value })
                      }
                    />
                    <b>
                      {read[at].amount === null ? "" : rupees(read[at].amount!)}
                    </b>
                  </span>
                </div>
                <button
                  type="button"
                  className={styles.cross}
                  aria-label={`Take ${one.product.name} away`}
                  data-sx-feature="lead_wants_away"
                  disabled={busy}
                  onClick={() => {
                    const next = lines.filter((_, index) => index !== at);
                    setDrafts(next);
                    // The last one taken away is saved at once.
                    if (!next.length && sales.wants.length) void save(next);
                  }}
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          {lines.length < 12 ? (
            <button
              type="button"
              className={styles.quiet}
              data-sx-feature="lead_wants_more"
              onClick={() => setPicking(true)}
            >
              <Plus size={17} aria-hidden="true" />
              One more
            </button>
          ) : null}
          <HeroCall
            phone={false}
            disabled={bad || busy}
            data-sx-feature="lead_wants_save"
            onClick={() => void save(lines)}
          >
            {total ? `Save, ${rupees(total)}` : "Save"}
          </HeroCall>
        </div>
      )}
    </Sheet>
  );
}
