"use client";

/**
 * An offer for a lead, filled in as it opens: the product they want, how many,
 * their name, the last day. One tap makes it, the next sends it: a page as a PDF
 * with the words beside it. The price is the list's and stays the one it was made
 * with; after its last day it says so and goes no more.
 */

import { ChevronLeft, Copy, FileDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { HeroCall, WhatsAppMark } from "../../dashboard/hero-call";
import { useIPhoneApp } from "../../in-app-client";
import { notify } from "../../notice-center";
import { Skeleton } from "../../ui/kit";
import { Sheet } from "../../ui/sheet";
import { rupees } from "../money/money-words";
import { Cover } from "./cover";
import { goes, keepFile } from "./goes";
import { base64Of, jpegOf } from "./name-draw";
import { NamePicture, usePicture, type Shown } from "./name-picture";
import { coversOf, failed, TooLong } from "./name-sheet";
import { drawOffer, fileName, PAGE, pdfOf, type Tap } from "./offer-page";
import {
  dayIn,
  dayOn,
  forOffers,
  offerText,
  over,
  payFirst,
  saidIn,
  titleOf,
  TONGUES,
  tongueOf,
  useOfferCopy,
  type Tongue,
} from "./offer-words";
import styles from "./offering.module.css";
import { endLink, makeLink } from "./pay-client";
import { Pieces } from "./pieces";
import { onOffer, ProductPick, useProducts } from "./product-pick";
import {
  idOf,
  lookAtOffer,
  makeOffer,
  nameUrl,
  newCommand,
  offerSent,
  pictureUrl,
  refused,
  saveName,
  type LeadSales,
  type OfferMade,
  type Product,
} from "./products-client";
import { each, steps } from "./products-words";
import { Sum } from "./sum";

const LONGEST = 180;

export type OfferSheetProps = {
  lead: string;
  buyer: string;
  phone?: string | null;
  /** What the lead speaks, where that is known. */
  language?: string | null;
  sales: LeadSales;
  canEdit?: boolean;
  open: boolean;
  onClose: () => void;
  onSales: (sales: LeadSales) => void;
  /** In a chat: the file goes there with its words, and is counted as sent
   *  once it went. */
  onFile?: (file: File, words: string, offerId: string) => void;
  /** In a chat that takes words alone. */
  onWords?: (words: string) => void;
  /** It went out from here, and moved the lead. */
  onSent?: () => void;
};

export function OfferSheet(props: OfferSheetProps) {
  const { sales, open, onClose, canEdit = true } = props;
  const { copy } = useOfferCopy();
  const offers = sales.offers ?? [];
  const [chosen, setChosen] = useState<string | null>(
    () => offers.find((one) => !over(one))?.offer_id ?? null,
  );
  // Another like one that ended.
  const [like, setLike] = useState<OfferMade | null>(null);
  const [picking, setPicking] = useState(false);
  const shown = offers.find((one) => one.offer_id === chosen) ?? null;
  const make = shown === null && canEdit;
  const back = make && (picking || offers.length > 0);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={picking ? copy.which : copy.offer}
      lead={
        back ? (
          <button
            type="button"
            className={styles.back}
            aria-label={copy.back}
            data-sx-feature="lead_offer_back"
            onClick={() =>
              picking ? setPicking(false) : setChosen(offers[0].offer_id)
            }
          >
            <ChevronLeft size={22} aria-hidden="true" />
          </button>
        ) : undefined
      }
      data-sx-feature="lead_offer_sheet"
    >
      {shown ? (
        <Made
          key={shown.offer_id}
          {...props}
          offer={shown}
          onAnother={(from) => {
            setLike(from);
            setChosen(null);
          }}
          onLook={setChosen}
        />
      ) : make ? (
        <New
          key={like?.offer_id ?? "new"}
          {...props}
          like={like}
          picking={picking}
          onPicking={setPicking}
          onMade={setChosen}
        />
      ) : (
        <Others offers={offers} now={null} onLook={setChosen} />
      )}
    </Sheet>
  );
}

function New({
  lead,
  buyer: known,
  sales,
  open,
  onSales,
  like,
  picking,
  onPicking,
  onMade,
}: OfferSheetProps & {
  like: OfferMade | null;
  picking: boolean;
  onPicking: (picking: boolean) => void;
  onMade: (offer: string) => void;
}) {
  const { copy } = useOfferCopy();
  const iPhone = useIPhoneApp();
  const { page, failed: notRead, again } = useProducts(open);
  const products = page ? onOffer(page) : null;
  const [chosen, setChosen] = useState<string | null>(null);
  const find = (id: string | null | undefined) =>
    products?.find((one) => one.product_id === id);
  const want = sales.wants.find((one) => find(one.product_id));
  const product =
    find(chosen) ??
    find(like?.product_id) ??
    find(want?.product_id) ??
    products?.find(forOffers) ??
    products?.[0] ??
    null;
  if (!product || picking)
    return (
      <ProductPick
        products={products}
        failed={notRead}
        onAgain={again}
        onPick={(one) => {
          setChosen(one.product_id);
          onPicking(false);
        }}
      />
    );
  const from =
    like?.product_id === product.product_id
      ? { pieces: like.pieces, version: like.version_id }
      : want?.product_id === product.product_id
        ? { pieces: want.pieces, version: want.version_id }
        : null;
  const version = product.versions.find(
    (one) => one.version_id === from?.version,
  );
  return (
    <Form
      key={product.product_id}
      lead={lead}
      product={product}
      several={(products?.length ?? 0) > 1}
      start={{
        pieces: Math.max(from?.pieces ?? 1, product.least ?? 1),
        version:
          version?.version_id ??
          (product.prices.length
            ? null
            : (product.versions[0]?.version_id ?? null)),
        buyer: like?.buyer ?? known,
        language:
          product.languages?.find((one) => one === like?.language) ??
          product.languages?.[0] ??
          null,
      }}
      sales={iPhone ? { ...sales, pay: false } : sales}
      onProduct={() => onPicking(true)}
      onStale={again}
      onSales={onSales}
      onMade={onMade}
      copy={copy}
    />
  );
}

function Form({
  lead,
  product,
  several,
  start,
  sales,
  onProduct,
  onStale,
  onSales,
  onMade,
  copy,
}: {
  lead: string;
  product: Product;
  several: boolean;
  start: {
    pieces: number;
    version: string | null;
    buyer: string;
    language: string | null;
  };
  sales: LeadSales;
  onProduct: () => void;
  /** The product isn't what it was when this opened. */
  onStale: () => void;
  onSales: (sales: LeadSales) => void;
  onMade: (offer: string) => void;
  copy: ReturnType<typeof useOfferCopy>["copy"];
}) {
  const [pieces, setPieces] = useState(start.pieces);
  const [versionId, setVersion] = useState(start.version);
  const [buyer, setBuyer] = useState(start.buyer);
  const [spoken, setSpoken] = useState(start.language);
  const today = dayOn();
  const last = [product.last_order, dayOn(LONGEST)]
    .filter((one): one is string => Boolean(one))
    .sort()[0];
  const [until, setUntil] = useState(() => [dayOn(7), last].sort()[0]);
  const covers = coversOf(product);
  // The picture in the language they take, where there is one.
  const [coverId, setCoverId] = useState<string | null>(null);
  const cover =
    covers.find((one) => one.cover_id === coverId) ??
    covers.find(
      (one) => spoken && one.label.toLowerCase() === spoken.toLowerCase(),
    ) ??
    covers[0];
  const [named, setNamed] = useState(true);
  const [shown, setShown] = useState<Shown | null>(null);
  const picture = usePicture(cover ? pictureUrl(cover.picture) : null);
  // A logo they said yes to stands on it before any typed name does.
  const logo = (sales.names ?? []).find(
    (one) => one.product_id === product.product_id && one.text === null,
  );
  const [busy, setBusy] = useState(false);
  const commands = useRef(new Map<string, string>());
  /** The same thing asked twice is one thing. */
  const commandFor = (said: unknown) => {
    const key = JSON.stringify(said);
    const known = commands.current.get(key) ?? newCommand();
    commands.current.set(key, known);
    return known;
  };
  const version =
    product.versions.find((one) => one.version_id === versionId) ?? null;
  const one = each(product, pieces, version);
  const total = one === null ? null : one * pieces;
  const starts = steps([product]).filter((at) => at >= (product.least ?? 1));
  const known = [
    ...new Set([...(product.least ? [product.least] : []), ...starts]),
  ].sort((a, b) => a - b);
  const typed = named && cover && !logo;
  const fits =
    !typed || Boolean(shown?.fit?.placed && shown.said === buyer.trim());
  const closed = Boolean(product.last_order && today > product.last_order);
  const right =
    total !== null &&
    !closed &&
    pieces >= (product.least ?? 1) &&
    buyer.trim() !== "" &&
    until >= today &&
    until <= last &&
    (fits || picture.failed);

  const make = async () => {
    if (!right || busy || total === null) return;
    setBusy(true);
    let link: string | undefined;
    let asked: unknown[] = [];
    try {
      let name = named && cover && logo ? logo.name_id : undefined;
      if (typed && shown && fits) {
        // What stands on the screen, never one that was saved before.
        const text = buyer.trim();
        const command = commandFor(["name", product.product_id, cover, text]);
        onSales(
          await saveName(lead, {
            command_id: command,
            product_id: product.product_id,
            cover_id: cover.cover_id,
            text,
            picture: await base64Of(await jpegOf(shown.canvas)),
          }),
        );
        name = idOf(command);
      }
      const offer = {
        product_id: product.product_id,
        ...(version ? { version_id: version.version_id } : {}),
        pieces,
        ...(spoken ? { language: spoken } : {}),
        buyer: buyer.trim(),
        until,
        ...(name ? { name_id: name } : {}),
      };
      const first = payFirst(total, product.first);
      asked = [offer, total, first];
      const command_id = commandFor(["offer", ...asked]);
      // Before a link is made: what is on this page may be from before a change.
      const now = await lookAtOffer(lead, { command_id, ...offer });
      if (now.total !== total || now.first !== first) {
        notify({
          id: "offer-failed",
          tone: "error",
          title: copy.notMade,
          message: copy.priceChanged,
        });
        onStale();
        setBusy(false);
        return;
      }
      if (sales.pay) {
        const words = `${titleOf({ product: product.name, version: version?.name ?? null, language: spoken })} × ${pieces}`;
        const paid = await makeLink(lead, {
          command_id: commandFor(["link", ...asked]),
          amount: first ?? total,
          words: words.slice(0, 200),
          until,
        });
        onSales(paid.sales);
        link = paid.link_id;
      }
      const made = await makeOffer(lead, {
        command_id,
        ...offer,
        ...(link ? { link_id: link } : {}),
      });
      onSales(made.sales);
      onMade(made.offer_id);
    } catch (error) {
      failed(copy.notMade, error);
      if (refused(error)) {
        onStale();
        // Nobody is to pay for an offer that wasn't made.
        if (link) {
          commands.current.delete(JSON.stringify(["link", ...asked]));
          await endLink(lead, link).then(onSales, () => undefined);
        }
      }
      setBusy(false);
    }
  };
  return (
    <form
      className={styles.view}
      onSubmit={(event) => {
        event.preventDefault();
        void make();
      }}
    >
      <button
        type="button"
        className={styles.product}
        disabled={!several}
        data-sx-feature="lead_offer_product"
        onClick={onProduct}
      >
        <Cover
          small
          id={product.product_id}
          name={product.name}
          picture={product.picture}
        />
        <strong>{product.name}</strong>
      </button>
      {product.versions.length ? (
        <div className={styles.chips} role="group" aria-label={copy.which}>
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
              aria-pressed={one.id === versionId}
              data-sx-feature="lead_offer_version"
              onClick={() => setVersion(one.id)}
            >
              {one.name}
            </button>
          ))}
        </div>
      ) : null}
      <Pieces
        value={pieces}
        steps={known.length ? known : [1]}
        feature="lead_offer_pieces"
        words={copy}
        onChange={setPieces}
      />
      <div className={styles.total}>
        <p aria-live="polite">
          <b>{total === null ? copy.noPrice : rupees(total)}</b>
          {one !== null && pieces > 1 ? (
            <span>
              {pieces.toLocaleString("en-IN")} × {rupees(one)}
            </span>
          ) : null}
        </p>
        <Sum
          product={product}
          pieces={pieces}
          total={total}
          languages={false}
        />
      </div>
      {(product.languages?.length ?? 0) > 1 ? (
        <div className={styles.group}>
          <span>{copy.bookLanguage}</span>
          <div
            className={styles.chips}
            role="group"
            aria-label={copy.bookLanguage}
          >
            {product.languages!.map((one) => (
              <button
                key={one}
                type="button"
                aria-pressed={one === spoken}
                data-sx-feature="lead_offer_language"
                onClick={() => setSpoken(one)}
              >
                {one}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <div className={styles.two}>
        <label className={styles.field}>
          <span>{copy.buyer}</span>
          <input
            autoComplete="off"
            maxLength={200}
            value={buyer}
            data-sx-feature="lead_offer_buyer"
            onChange={(event) => setBuyer(event.target.value)}
          />
        </label>
        <label className={styles.field}>
          <span>{copy.lastDay}</span>
          <input
            type="date"
            min={today}
            max={last}
            value={until}
            data-sx-feature="lead_offer_until"
            onChange={(event) => setUntil(event.target.value)}
          />
        </label>
      </div>
      {cover ? (
        <div className={styles.named}>
          <label className={styles.toggle}>
            <span>{copy.withName}</span>
            <input
              type="checkbox"
              role="switch"
              checked={named}
              data-sx-feature="lead_offer_named"
              onChange={(event) => setNamed(event.target.checked)}
            />
          </label>
          {named && logo ? (
            <div className={styles.stage} data-small="">
              {/* eslint-disable-next-line @next/next/no-img-element -- behind the sign-in */}
              <img src={nameUrl(lead, logo.name_id)} alt={copy.logo} />
            </div>
          ) : named ? (
            <>
              <NamePicture
                small
                image={picture.image}
                cover={cover}
                text={buyer}
                label={`${product.name}, ${buyer}`}
                onShown={setShown}
              />
              {covers.length > 1 ? (
                <div
                  className={styles.chips}
                  role="group"
                  aria-label={copy.look}
                >
                  {covers.map((one, at) => (
                    <button
                      key={one.cover_id}
                      type="button"
                      aria-pressed={one === cover}
                      data-sx-feature="lead_offer_cover"
                      onClick={() => setCoverId(one.cover_id)}
                    >
                      {one.label || at + 1}
                    </button>
                  ))}
                </div>
              ) : null}
              <TooLong
                shown={shown}
                cover={cover}
                text={buyer}
                copy={copy}
                onPick={setBuyer}
              />
            </>
          ) : null}
        </div>
      ) : null}
      <div className={styles.act}>
        <HeroCall
          type="submit"
          phone={false}
          disabled={!right || busy}
          data-sx-feature="lead_offer_make"
        >
          {busy ? copy.making : copy.makeOffer}
        </HeroCall>
      </div>
    </form>
  );
}

function Made({
  lead,
  phone,
  language,
  sales,
  canEdit = true,
  onClose,
  onSales,
  onFile,
  onWords,
  onSent,
  offer,
  onAnother,
  onLook,
}: OfferSheetProps & {
  offer: OfferMade;
  onAnother: (like: OfferMade | null) => void;
  onLook: (offer: string) => void;
}) {
  const { copy, tongue: screen } = useOfferCopy();
  const iPhone = useIPhoneApp();
  const [tongue, setTongue] = useState<Tongue>(tongueOf(language) ?? screen);
  const canvas = useRef<HTMLCanvasElement>(null);
  const taps = useRef<Tap[]>([]);
  const [ready, setReady] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const command = useRef(newCommand());
  // Looked at again when they send: the page can be open since yesterday.
  const [, lookAgain] = useState(0);
  const ended = over(offer);
  const name = usePicture(offer.name_id ? nameUrl(lead, offer.name_id) : null);
  // Paid, or ended: there is nothing to tap any more.
  const link = sales.links.find((one) => one.url === offer.pay_url);
  const payable = !link || link.state === "open" || link.state === "part";
  const pays = !iPhone && payable;
  const waits = Boolean(offer.name_id) && !name.image && !name.failed;
  const words = offerText(offer, tongue, pays);
  useEffect(() => {
    if (waits || !canvas.current) return;
    let gone = false;
    // Drawn aside first: a page is never seen half written.
    const aside = document.createElement("canvas");
    void drawOffer(aside, { offer, tongue, pays, picture: name.image }).then(
      (found) => {
        const on = canvas.current;
        if (gone || !on) return;
        on.width = aside.width;
        on.height = aside.height;
        on.getContext("2d")?.drawImage(aside, 0, 0);
        taps.current = found;
        setReady(words);
      },
    );
    return () => {
      gone = true;
    };
  }, [offer, tongue, pays, waits, name.image, words]);

  const file = async () => {
    const jpeg = await jpegOf(canvas.current!);
    return new File(
      [
        pdfOf(
          new Uint8Array(await jpeg.arrayBuffer()),
          PAGE,
          taps.current,
          `${saidIn(tongue).title}: ${titleOf(offer)}`,
        ),
      ],
      fileName(offer),
      { type: "application/pdf" },
    );
  };
  /** It left: whatever happens now, it is not "not sent". */
  const went = async () => {
    const said = await offerSent(lead, offer.offer_id, command.current).catch(
      (error: unknown) => failed(copy.notNoted, error),
    );
    if (!said) return;
    const { sales: next, stage } = said;
    onSales(next);
    if (stage)
      notify({
        id: "offer-sent",
        tone: "success",
        title: copy.sent,
        message: copy.moved(stage),
        timeout: 4000,
      });
    onSent?.();
  };
  const run = async (title: string, what: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await what();
    } catch (error) {
      failed(title, error);
    } finally {
      setBusy(false);
    }
  };
  const send = () =>
    run(copy.notSent, async () => {
      if (over(offer)) lookAgain((now) => now + 1);
      else if (onFile) {
        const made = await file();
        onClose();
        onFile(made, words, offer.offer_id);
      } else if (onWords) {
        onClose();
        onWords(words);
        await went();
      } else if (await goes(await file(), words, phone)) await went();
    });
  const others = (sales.offers ?? []).filter((one) => one !== offer);
  return (
    <div className={styles.view}>
      <div className={styles.page} aria-busy={ready !== words}>
        <canvas
          ref={canvas}
          role="img"
          aria-label={words}
          width={PAGE.width}
          height={PAGE.height}
          data-ended={ended || undefined}
        />
        {ready === null ? <Skeleton width="100%" height={480} /> : null}
      </div>
      {ended ? (
        <p className={styles.ended}>{copy.ended(dayIn(offer.until, screen))}</p>
      ) : (
        <div
          className={styles.switch}
          role="group"
          aria-label={copy.messageLanguage}
        >
          {TONGUES.map((one) => (
            <button
              key={one.id}
              type="button"
              aria-pressed={one.id === tongue}
              lang={one.id}
              data-sx-feature="lead_offer_tongue"
              onClick={() => setTongue(one.id)}
            >
              {one.name}
            </button>
          ))}
        </div>
      )}
      {!canEdit ? null : ended ? (
        <HeroCall
          phone={false}
          data-sx-feature="lead_offer_again"
          onClick={() => onAnother(offer)}
        >
          {copy.again}
        </HeroCall>
      ) : (
        <>
          <div className={styles.acts}>
            <HeroCall
              mark={<WhatsAppMark />}
              disabled={ready !== words || busy}
              data-sx-feature="lead_offer_send"
              onClick={() => void send()}
            >
              {copy.send}
            </HeroCall>
            <button
              type="button"
              className={styles.disc}
              aria-label={copy.savePdf}
              disabled={ready !== words || busy}
              data-sx-feature="lead_offer_pdf"
              onClick={() =>
                void run(copy.notSaved, async () => keepFile(await file()))
              }
            >
              <FileDown size={21} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={styles.disc}
              aria-label={copy.copyWords}
              data-sx-feature="lead_offer_copy"
              onClick={() =>
                void run(copy.notCopied, async () => {
                  await navigator.clipboard.writeText(words);
                  notify({
                    id: "offer-copied",
                    tone: "success",
                    title: copy.copied,
                    timeout: 2000,
                  });
                })
              }
            >
              <Copy size={20} aria-hidden="true" />
            </button>
          </div>
          <button
            type="button"
            className={styles.quiet}
            data-sx-feature="lead_offer_another"
            onClick={() => onAnother(null)}
          >
            {copy.another}
          </button>
        </>
      )}
      <Others offers={others} now={offer.offer_id} onLook={onLook} />
    </div>
  );
}

function Others({
  offers,
  now,
  onLook,
}: {
  offers: readonly OfferMade[];
  now: string | null;
  onLook: (offer: string) => void;
}) {
  const { copy, tongue } = useOfferCopy();
  if (!offers.length) return null;
  return (
    <ul className={styles.others} aria-label={copy.offers} data-now={now}>
      {offers.map((one) => (
        <li key={one.offer_id}>
          <button
            type="button"
            data-sx-feature="lead_offer_look"
            onClick={() => onLook(one.offer_id)}
          >
            <span>
              <strong>
                {one.pieces.toLocaleString("en-IN")} × {titleOf(one)}
              </strong>
              <small>
                {(over(one) ? copy.ended : copy.until)(
                  dayIn(one.until, tongue),
                )}
              </small>
            </span>
            <b>{rupees(one.total)}</b>
          </button>
        </li>
      ))}
    </ul>
  );
}
