"use client";

/**
 * A buyer's name on the product, shown to them: type it, or take their logo once
 * they said yes, and send the picture. What stands on the screen is what goes.
 */

import { X } from "lucide-react";
import { useRef, useState } from "react";

import { HeroCall, WhatsAppMark } from "../../dashboard/hero-call";
import { notify } from "../../notice-center";
import { Skeleton } from "../../ui/kit";
import { Sheet } from "../../ui/sheet";
import { goes } from "./goes";
import {
  base64Of,
  fitName,
  jpegOf,
  loadPicture,
  measureOn,
  shorter,
  type CoverPicture,
} from "./name-draw";
import { NamePicture, usePicture, type Shown } from "./name-picture";
import { useOfferCopy, type OfferCopy } from "./offer-words";
import styles from "./offering.module.css";
import { onOffer, useProducts } from "./product-pick";
import {
  dropName,
  nameUrl,
  newCommand,
  pictureUrl,
  ProductsError,
  saveName,
  type LeadSales,
  type Product,
  type ProductsData,
} from "./products-client";

export const failed = (title: string, error: unknown) =>
  notify({
    id: "offer-failed",
    tone: "error",
    title,
    message: error instanceof ProductsError ? error.message : undefined,
  });

export const coversOf = (product: Product | null | undefined) =>
  (product?.covers ?? []).filter((one) => one.on);
export const withCovers = (page: ProductsData | null) =>
  onOffer(page).filter((one) => coversOf(one).length);

const tooLong = (shown: Shown | null, text: string) =>
  Boolean(shown?.fit && !shown.fit.placed && shown.said === text.trim());

/** "Too long, at most 24 letters", and the shorter ways that do fit. */
export function TooLong({
  shown,
  cover,
  text,
  copy,
  onPick,
}: {
  shown: Shown | null;
  cover: CoverPicture;
  text: string;
  copy: OfferCopy;
  onPick: (text: string) => void;
}) {
  if (!shown?.fit || !tooLong(shown, text)) return null;
  const context = shown.canvas.getContext("2d");
  const ways = context
    ? shorter(text, (some) =>
        Boolean(
          fitName(measureOn(context), some, cover, {
            width: shown.canvas.width,
            height: shown.canvas.height,
          }).placed,
        ),
      )
    : [];
  return (
    <div className={styles.long} role="status">
      <p>{shown.fit.most ? copy.tooLong(shown.fit.most) : copy.noRoom}</p>
      {ways.length ? (
        <div className={styles.chips}>
          {ways.map((one) => (
            <button
              key={one}
              type="button"
              data-sx-feature="name_shorter"
              onClick={() => onPick(one)}
            >
              {one}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function NameSheet({
  lead,
  buyer,
  phone,
  sales,
  canEdit = true,
  open,
  onClose,
  onSales,
  onFile,
}: {
  lead: string;
  /** The lead's name, there to begin with. */
  buyer: string;
  phone?: string | null;
  sales: LeadSales;
  canEdit?: boolean;
  open: boolean;
  onClose: () => void;
  onSales: (sales: LeadSales) => void;
  /** In a chat: it goes there by itself. */
  onFile?: (file: File) => void;
}) {
  const { copy } = useOfferCopy();
  const { page, failed: notRead, again } = useProducts(open);
  const products = withCovers(page);
  const wanted = sales.wants.map((one) => one.product_id);
  const [chosen, setChosen] = useState<string | null>(null);
  const [coverId, setCoverId] = useState<string | null>(null);
  const product =
    products.find((one) => one.product_id === chosen) ??
    products.find((one) => wanted.includes(one.product_id)) ??
    products[0] ??
    null;
  const covers = coversOf(product);
  const cover = covers.find((one) => one.cover_id === coverId) ?? covers[0];
  const [text, setText] = useState(buyer);
  const [asLogo, setAsLogo] = useState(false);
  const [logo, setLogo] = useState<HTMLImageElement | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const command = useRef<{ said: string; id: string } | null>(null);
  const picture = usePicture(cover ? pictureUrl(cover.picture) : null);
  const stands = asLogo
    ? Boolean(logo && shown)
    : Boolean(shown?.fit?.placed && shown.said === text.trim());

  const take = async (file: File | undefined) => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      setLogo(await loadPicture(url));
    } catch {
      failed(copy.loadFailed, null);
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  const send = async () => {
    if (!stands || !shown || busy) return;
    setBusy(true);
    try {
      const file = new File([await jpegOf(shown.canvas)], "preview.jpg", {
        type: "image/jpeg",
      });
      if (onFile) {
        onClose();
        onFile(file);
      } else await goes(file, "", phone);
    } catch (error) {
      failed(copy.notSent, error);
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!stands || !shown || !product || !cover || busy) return;
    const said = JSON.stringify([
      cover.cover_id,
      asLogo ? logo?.src : text.trim(),
    ]);
    if (command.current?.said !== said)
      command.current = { said, id: newCommand() };
    setBusy(true);
    try {
      onSales(
        await saveName(lead, {
          command_id: command.current.id,
          product_id: product.product_id,
          cover_id: cover.cover_id,
          ...(asLogo ? { buyer_agreed: true } : { text: text.trim() }),
          picture: await base64Of(await jpegOf(shown.canvas)),
        }),
      );
      notify({
        id: "name-saved",
        tone: "success",
        title: copy.saved,
        timeout: 2500,
      });
    } catch (error) {
      failed(copy.notSaved, error);
    } finally {
      setBusy(false);
    }
  };
  const drop = async (id: string) => {
    setBusy(true);
    try {
      onSales(await dropName(lead, id));
    } catch (error) {
      failed(copy.notSaved, error);
    } finally {
      setBusy(false);
    }
  };
  // A typed name on an offer stands there; a logo is used again.
  const saved = (sales.names ?? []).filter(
    (one) => !one.used || one.text === null,
  );
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={copy.nameOnIt}
      data-sx-feature="lead_name_sheet"
    >
      <div className={styles.view} aria-busy={!page}>
        {notRead || picture.failed ? (
          <div className={styles.none}>
            <p>{notRead ?? copy.loadFailed}</p>
            <button
              type="button"
              className={styles.quiet}
              data-sx-feature="lead_name_again"
              onClick={notRead ? again : picture.again}
            >
              {copy.tryAgain}
            </button>
          </div>
        ) : !cover ? (
          <Skeleton width="100%" height={360} />
        ) : (
          <>
            {products.length > 1 ? (
              <div
                className={styles.chips}
                role="group"
                aria-label={copy.which}
              >
                {products.map((one) => (
                  <button
                    key={one.product_id}
                    type="button"
                    aria-pressed={one === product}
                    data-sx-feature="lead_name_product"
                    onClick={() => setChosen(one.product_id)}
                  >
                    {one.name}
                  </button>
                ))}
              </div>
            ) : null}
            <NamePicture
              image={picture.image}
              cover={cover}
              text={asLogo ? "" : text}
              logo={asLogo ? logo : null}
              label={`${product?.name}, ${asLogo ? copy.logo : text}`}
              onShown={setShown}
            />
            {covers.length > 1 ? (
              <div className={styles.chips} role="group" aria-label={copy.look}>
                {covers.map((one, at) => (
                  <button
                    key={one.cover_id}
                    type="button"
                    aria-pressed={one === cover}
                    data-sx-feature="lead_name_cover"
                    onClick={() => setCoverId(one.cover_id)}
                  >
                    {one.label || at + 1}
                  </button>
                ))}
              </div>
            ) : null}
            <div
              className={styles.switch}
              role="group"
              aria-label={copy.nameOnIt}
            >
              {[false, true].map((one) => (
                <button
                  key={String(one)}
                  type="button"
                  aria-pressed={asLogo === one}
                  data-sx-feature="lead_name_kind"
                  onClick={() => setAsLogo(one)}
                >
                  {one ? copy.logo : copy.name}
                </button>
              ))}
            </div>
            {asLogo ? (
              <div className={styles.ask}>
                <p>
                  {logo ? null : <strong>{copy.askYes}</strong>}
                  <span>{copy.noParty}</span>
                </p>
                {logo ? (
                  <button
                    type="button"
                    className={styles.quiet}
                    data-sx-feature="lead_name_logo"
                    onClick={() => input.current?.click()}
                  >
                    {copy.otherLogo}
                  </button>
                ) : null}
                <input
                  ref={input}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  hidden
                  onChange={(event) => {
                    void take(event.target.files?.[0]);
                    event.target.value = "";
                  }}
                />
              </div>
            ) : (
              <label className={styles.field}>
                <input
                  autoComplete="off"
                  maxLength={120}
                  aria-label={copy.buyer}
                  placeholder={copy.buyer}
                  value={text}
                  data-sx-feature="lead_name_typed"
                  onChange={(event) => setText(event.target.value)}
                />
              </label>
            )}
            <div className={styles.act} data-two={canEdit || undefined}>
              {asLogo && !logo ? (
                <HeroCall
                  phone={false}
                  data-sx-feature="lead_name_logo"
                  onClick={() => input.current?.click()}
                >
                  {copy.yesPick}
                </HeroCall>
              ) : !asLogo && tooLong(shown, text) ? (
                // In the buttons' own room, so nothing moves.
                <TooLong
                  shown={shown}
                  cover={cover}
                  text={text}
                  copy={copy}
                  onPick={setText}
                />
              ) : (
                <>
                  <HeroCall
                    mark={<WhatsAppMark />}
                    disabled={!stands || busy}
                    data-sx-feature="lead_name_send"
                    onClick={() => void send()}
                  >
                    {onFile ? copy.sendInChat : copy.send}
                  </HeroCall>
                  {canEdit ? (
                    <button
                      type="button"
                      className={styles.wide}
                      disabled={!stands || busy}
                      data-sx-feature="lead_name_save"
                      onClick={() => void save()}
                    >
                      {copy.saveOnLead}
                    </button>
                  ) : null}
                </>
              )}
            </div>
          </>
        )}
        {saved.length ? (
          <ul className={styles.saved} aria-label={copy.saved}>
            {saved.map((one) => (
              <li key={one.name_id}>
                {/* eslint-disable-next-line @next/next/no-img-element -- behind the sign-in */}
                <img
                  src={nameUrl(lead, one.name_id)}
                  alt={`${one.product}, ${one.text ?? copy.logo}`}
                  loading="lazy"
                />
                {canEdit && !one.used ? (
                  <button
                    type="button"
                    aria-label={`${copy.takeAway}: ${one.text ?? copy.logo}`}
                    disabled={busy}
                    data-sx-feature="lead_name_away"
                    onClick={() => void drop(one.name_id)}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Sheet>
  );
}
