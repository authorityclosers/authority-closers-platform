"use client";

/**
 * The company's own pictures for a buyer's name: pick a picture, drag over the
 * place, pick the look. Everything else is folded away: letters at most, a place
 * for a logo, lines that always stand, an edge nothing crosses.
 */

import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ChevronDown,
  Plus,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

import { shrinkPhoto } from "../../chats/shrink-photo";
import { HeroCall } from "../../dashboard/hero-call";
import { failed } from "./name-sheet";
import {
  fitName,
  fontOf,
  loadPicture,
  measureOn,
  outside,
  readable,
  WHOLE,
  type Align,
  type Box,
  type CoverParts,
  type CoverPicture,
  type FixedLine,
  type FontName,
  type Style,
} from "./name-draw";
import { NamePicture, usePicture, type Shown } from "./name-picture";
import { useOfferCopy } from "./offer-words";
import styles from "./offering.module.css";
import {
  dropCover,
  newId,
  pictureUrl,
  saveCover,
  sendCoverPicture,
  type Product,
  type ProductsData,
} from "./products-client";
import { whole } from "./products-words";

export const COVERS_MOST = 6;
const LINES_MOST = 4;
const LEAST = 150;
const COLOURS = ["#ffffff", "#1d1d1f", "#f3d488", "#8c1d18", "#16325c"];

export type CoverDraft = {
  id: string;
  parts: CoverParts;
  /** A picture chosen a moment ago; the server shows it once it is saved. */
  src: string;
  fresh: boolean;
};
export const draftOf = ({ cover_id, ...parts }: CoverPicture): CoverDraft => ({
  id: cover_id,
  parts,
  src: pictureUrl(parts.picture),
  fresh: false,
});

/** Where a name usually stands on a cover, in letters that can be read there. */
const starting = (picture: string, image: HTMLImageElement): CoverParts => {
  const box: Box = [1200, 7800, 7600, 900];
  return {
    picture,
    label: "",
    on: true,
    font: "book",
    colour: readable(image, box),
    align: "center",
    box,
    letters: 40,
    big: 700,
    small: 230,
    logo: null,
    lines: [],
    safe: null,
  };
};

export function Covers({
  product,
  onEdit,
}: {
  product: Product;
  onEdit: (draft: CoverDraft) => void;
}) {
  const { copy } = useOfferCopy();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const covers = product.covers ?? [];
  const take = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const light = await shrinkPhoto(file);
      const src = URL.createObjectURL(light);
      const image = await loadPicture(src);
      const { picture } = await sendCoverPicture(product.product_id, light);
      onEdit({
        id: newId(),
        parts: starting(picture, image),
        src,
        fresh: true,
      });
    } catch (error) {
      failed(copy.loadFailed, error);
      setBusy(false);
    }
  };
  return (
    <div className={styles.view}>
      <p className={styles.hint}>{copy.coversHint}</p>
      {covers.length ? (
        <ul className={styles.covers}>
          {covers.map((one, at) => (
            <li key={one.cover_id} data-off={!one.on || undefined}>
              <button
                type="button"
                data-sx-feature="product_cover_edit"
                onClick={() => onEdit(draftOf(one))}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- behind the sign-in */}
                <img src={pictureUrl(one.picture)} alt="" loading="lazy" />
                <strong>{one.label || `${product.name} ${at + 1}`}</strong>
                {one.on ? null : <small>{copy.hidden}</small>}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {covers.length < COVERS_MOST ? (
        <HeroCall
          phone={false}
          disabled={busy}
          data-sx-feature="product_cover_add"
          onClick={() => input.current?.click()}
        >
          {copy.addPicture}
        </HeroCall>
      ) : null}
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        hidden
        onChange={(event) => {
          void take(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
    </div>
  );
}

/** What is being placed: the name, the logo, the edge, or one of the lines. */
type Aim = "name" | "logo" | "safe" | number;

export function CoverEdit({
  product,
  draft,
  onPage,
  onDone,
}: {
  product: Product;
  draft: CoverDraft;
  onPage: (page: ProductsData) => void;
  onDone: () => void;
}) {
  const { copy } = useOfferCopy();
  const [cover, setCover] = useState(draft.parts);
  const [aim, setAim] = useState<Aim>("name");
  const [sample, setSample] = useState<string | null>(null);
  const [letters, setLetters] = useState(String(draft.parts.letters));
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<Shown | null>(null);
  const picture = usePicture(draft.src);
  const name = sample ?? copy.tryValue;
  const put = (part: Partial<CoverParts>) =>
    setCover((now) => ({ ...now, ...part }));
  const line = typeof aim === "number" ? cover.lines[aim] : null;
  const setLine = (at: number, part: Partial<FixedLine>) =>
    setCover((now) => ({
      ...now,
      lines: now.lines.map((one, index) =>
        index === at ? { ...one, ...part } : one,
      ),
    }));
  // The look goes with what is being placed: the name, or one of the lines.
  const look: Style | null =
    typeof aim === "number" ? line : aim === "name" ? cover : null;
  const setLook = (part: Partial<Style>) =>
    typeof aim === "number" ? setLine(aim, part) : put(part);
  const box: Box =
    typeof aim === "number"
      ? (line?.box ?? cover.box)
      : aim === "logo"
        ? (cover.logo ?? cover.box)
        : aim === "safe"
          ? (cover.safe ?? [0, 0, WHOLE, WHOLE])
          : cover.box;
  const setBox = (next: Box) =>
    typeof aim === "number"
      ? setLine(aim, { box: next })
      : put(
          aim === "logo"
            ? { logo: next }
            : aim === "safe"
              ? { safe: next }
              : { box: next },
        );
  const most = whole(letters, 80);
  const context = shown?.canvas.getContext("2d");
  // Whether even a short name can stand there at its smallest.
  const room =
    !context ||
    !shown ||
    fitName(measureOn(context), "श्री", cover, {
      width: shown.canvas.width,
      height: shown.canvas.height,
    }).placed !== null;
  const out = outside(cover);
  const wrong = out
    ? copy.outside
    : most === null
      ? copy.wholeNumber
      : !room
        ? copy.noRoom
        : null;
  const aims: [Aim, string][] = [
    ["name", copy.name],
    ...cover.lines.map((_, at): [Aim, string] => [
      at,
      `${copy.line} ${at + 1}`,
    ]),
    ...(cover.logo ? ([["logo", copy.logo]] as [Aim, string][]) : []),
    ...(cover.safe ? ([["safe", copy.safe]] as [Aim, string][]) : []),
  ];
  const run = async (what: () => Promise<ProductsData>) => {
    setBusy(true);
    try {
      onPage(await what());
      onDone();
    } catch (error) {
      failed(copy.notSaved, error);
      setBusy(false);
    }
  };
  const fit = shown?.said === name.trim() ? shown.fit : null;
  return (
    <form
      className={styles.view}
      onSubmit={(event) => {
        event.preventDefault();
        if (wrong || busy || most === null) return;
        void run(() =>
          saveCover(product.product_id, draft.id, {
            ...cover,
            label: cover.label.trim(),
            letters: most,
            lines: cover.lines.filter((one) => one.text.trim()),
          }),
        );
      }}
    >
      <NamePicture
        image={picture.image}
        cover={cover}
        text={name}
        label={copy.mark}
        onShown={setShown}
      >
        {picture.image ? (
          <Marker
            key={String(aim)}
            box={box}
            room={
              aim === "safe" || !cover.safe ? [0, 0, WHOLE, WHOLE] : cover.safe
            }
            label={copy.mark}
            onBox={setBox}
          />
        ) : null}
      </NamePicture>
      <p className={styles.hint} data-center="">
        {fit && !fit.placed
          ? fit.most
            ? copy.tooLong(fit.most)
            : copy.noRoom
          : copy.mark}
      </p>
      {aims.length > 1 ? (
        <div className={styles.chips} role="group" aria-label={copy.covers}>
          {aims.map(([one, said]) => (
            <button
              key={String(one)}
              type="button"
              aria-pressed={one === aim}
              data-sx-feature="product_cover_aim"
              onClick={() => setAim(one)}
            >
              {said}
            </button>
          ))}
        </div>
      ) : null}
      {line && typeof aim === "number" ? (
        <label className={styles.field}>
          <span>{copy.lineText}</span>
          <input
            autoComplete="off"
            maxLength={80}
            placeholder={copy.lineHint}
            value={line.text}
            onChange={(event) => setLine(aim, { text: event.target.value })}
          />
        </label>
      ) : null}
      {look ? (
        <>
          <div className={styles.fonts} role="group" aria-label={copy.look}>
            {(["book", "plain", "strong"] as FontName[]).map((one) => (
              <button
                key={one}
                type="button"
                aria-pressed={look.font === one}
                data-sx-feature="product_cover_font"
                onClick={() => setLook({ font: one })}
              >
                <b
                  aria-hidden="true"
                  ref={(node) => {
                    if (node) node.style.font = fontOf(one, 24);
                  }}
                >
                  अ Aa
                </b>
                <span>{copy[one]}</span>
              </button>
            ))}
          </div>
          <div className={styles.colours} role="group" aria-label={copy.colour}>
            {COLOURS.map((one) => (
              <button
                key={one}
                type="button"
                aria-label={`${copy.colour} ${one}`}
                aria-pressed={look.colour === one}
                data-sx-feature="product_cover_colour"
                style={{ background: one }}
                onClick={() => setLook({ colour: one })}
              />
            ))}
            <label
              data-on={!COLOURS.includes(look.colour) || undefined}
              style={
                COLOURS.includes(look.colour)
                  ? undefined
                  : { background: look.colour }
              }
            >
              <input
                type="color"
                aria-label={copy.ownColour}
                value={look.colour}
                onChange={(event) => setLook({ colour: event.target.value })}
              />
            </label>
          </div>
          <div className={styles.switch} role="group" aria-label={copy.look}>
            {(
              [
                ["left", AlignLeft],
                ["center", AlignCenter],
                ["right", AlignRight],
              ] as [Align, typeof AlignLeft][]
            ).map(([one, Icon]) => (
              <button
                key={one}
                type="button"
                aria-label={copy[one]}
                aria-pressed={look.align === one}
                data-sx-feature="product_cover_align"
                onClick={() => setLook({ align: one })}
              >
                <Icon size={20} aria-hidden="true" />
              </button>
            ))}
          </div>
        </>
      ) : null}
      {aim !== "name" ? (
        <button
          type="button"
          className={styles.quiet}
          data-sx-feature="product_cover_part_away"
          onClick={() => {
            put(
              typeof aim === "number"
                ? { lines: cover.lines.filter((_, at) => at !== aim) }
                : aim === "logo"
                  ? { logo: null }
                  : { safe: null },
            );
            setAim("name");
          }}
        >
          {copy.takeAway}
        </button>
      ) : null}
      <button
        type="button"
        className={styles.fold}
        aria-expanded={more}
        data-sx-feature="product_cover_more"
        onClick={() => setMore(!more)}
      >
        {copy.more}
        <ChevronDown size={20} aria-hidden="true" />
      </button>
      {more ? (
        <div className={styles.view}>
          <label className={styles.toggle}>
            <span>{copy.on}</span>
            <input
              type="checkbox"
              role="switch"
              checked={cover.on}
              data-sx-feature="product_cover_on"
              onChange={(event) => put({ on: event.target.checked })}
            />
          </label>
          <div className={styles.two}>
            <label className={styles.field}>
              <span>{copy.label}</span>
              <input
                autoComplete="off"
                maxLength={40}
                placeholder={copy.labelHint}
                value={cover.label}
                onChange={(event) => put({ label: event.target.value })}
              />
            </label>
            <label className={styles.field}>
              <span>{copy.most}</span>
              <input
                inputMode="numeric"
                autoComplete="off"
                value={letters}
                onChange={(event) => {
                  setLetters(event.target.value);
                  const next = whole(event.target.value, 80);
                  if (next !== null) put({ letters: next });
                }}
              />
            </label>
          </div>
          <label className={styles.field}>
            <span>{copy.tryName}</span>
            <input
              autoComplete="off"
              maxLength={120}
              value={name}
              onChange={(event) => setSample(event.target.value)}
            />
          </label>
          <label className={styles.slide}>
            <span>{copy.largest}</span>
            <input
              type="range"
              min={200}
              max={2000}
              step={10}
              value={Math.min(cover.big, 2000)}
              onChange={(event) => {
                const big = Number(event.target.value);
                put({ big, small: Math.min(cover.small, big) });
              }}
            />
          </label>
          <label className={styles.slide}>
            <span>{copy.smallestLetters}</span>
            <input
              type="range"
              min={100}
              max={800}
              step={10}
              value={Math.min(cover.small, 800)}
              onChange={(event) => {
                const small = Number(event.target.value);
                put({ small, big: Math.max(cover.big, small) });
              }}
            />
          </label>
          <div className={styles.adds}>
            {cover.lines.length < LINES_MOST ? (
              <button
                type="button"
                className={styles.quiet}
                data-sx-feature="product_cover_line_add"
                onClick={() => {
                  const [x, y, w] = cover.box;
                  const high = 500;
                  // Over the name, where it fits there.
                  const top = cover.safe?.[1] ?? 0;
                  const over = y - high * (cover.lines.length + 1);
                  put({
                    lines: [
                      ...cover.lines,
                      {
                        text: copy.lineHint,
                        font: cover.font,
                        colour: cover.colour,
                        align: cover.align,
                        box: [x, Math.max(over, top), w, high],
                      },
                    ],
                  });
                  setAim(cover.lines.length);
                }}
              >
                <Plus size={17} aria-hidden="true" />
                {copy.addLine}
              </button>
            ) : null}
            {cover.logo ? null : (
              <button
                type="button"
                className={styles.quiet}
                data-sx-feature="product_cover_logo_add"
                onClick={() => {
                  put({ logo: cover.box });
                  setAim("logo");
                }}
              >
                <Plus size={17} aria-hidden="true" />
                {copy.addLogo}
              </button>
            )}
            {cover.safe ? null : (
              <button
                type="button"
                className={styles.quiet}
                data-sx-feature="product_cover_safe_add"
                onClick={() => {
                  put({ safe: [500, 500, 9000, 9000] });
                  setAim("safe");
                }}
              >
                <Plus size={17} aria-hidden="true" />
                {copy.addSafe}
              </button>
            )}
          </div>
          {draft.fresh ? null : (
            <button
              type="button"
              className={styles.wide}
              disabled={busy}
              data-sx-feature="product_cover_away"
              onClick={() =>
                void run(() => dropCover(product.product_id, draft.id))
              }
            >
              {copy.takeAway}
            </button>
          )}
        </div>
      ) : null}
      {wrong ? (
        <p className={styles.problem} role="status">
          {wrong}
        </p>
      ) : null}
      <div className={styles.act}>
        <HeroCall
          type="submit"
          phone={false}
          disabled={Boolean(wrong) || busy || !picture.image}
          data-sx-feature="product_cover_save"
        >
          {copy.save}
        </HeroCall>
      </div>
    </form>
  );
}

type Hold = { how: "move" | "size" | "new"; x: number; y: number; from: Box };

/** The place itself, over the picture: draw a new one, move it, pull a corner.
 *  With keys: arrows move it, with Shift they size it. */
function Marker({
  box,
  room,
  label,
  onBox,
}: {
  box: Box;
  /** It never leaves this. */
  room: Box;
  label: string;
  onBox: (box: Box) => void;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const hold = useRef<(Hold & { fixed?: [number, number] }) | null>(null);
  const [held, setHeld] = useState(false);
  // The finger draws; the sheet under it doesn't follow.
  useEffect(() => {
    const node = layer.current;
    if (!node) return;
    const stay = (event: TouchEvent) => event.preventDefault();
    node.addEventListener("touchmove", stay, { passive: false });
    return () => node.removeEventListener("touchmove", stay);
  }, []);
  const at = (event: PointerEvent) => {
    const { left, top, width, height } = layer.current!.getBoundingClientRect();
    return {
      x: ((event.clientX - left) / width) * WHOLE,
      y: ((event.clientY - top) / height) * WHOLE,
    };
  };
  const [rx, ry, rw, rh] = room;
  const between = (value: number, low: number, high: number) =>
    Math.round(Math.min(Math.max(value, low), Math.max(low, high)));
  const moved = ([, , w, h]: Box, x: number, y: number): Box => [
    between(x, rx, rx + rw - w),
    between(y, ry, ry + rh - h),
    w,
    h,
  ];
  /** Two corners, whichever way they were pulled. */
  const spanned = (ax: number, ay: number, bx: number, by: number): Box => {
    const [x1, x2] = [ax, bx]
      .sort((a, b) => a - b)
      .map((one) => between(one, rx, rx + rw));
    const [y1, y2] = [ay, by]
      .sort((a, b) => a - b)
      .map((one) => between(one, ry, ry + rh));
    const w = Math.min(Math.max(x2 - x1, LEAST), rw);
    const h = Math.min(Math.max(y2 - y1, LEAST), rh);
    return moved([0, 0, w, h], x1, y1);
  };
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button) return;
    const target = event.target as HTMLElement;
    const corner = target.dataset.corner;
    const { x, y } = at(event);
    const [bx, by, bw, bh] = box;
    hold.current = corner
      ? {
          how: "size",
          x,
          y,
          from: box,
          // The corner across from the one that is pulled stays.
          fixed: [
            corner.includes("w") ? bx + bw : bx,
            corner.includes("n") ? by + bh : by,
          ],
        }
      : {
          how: target.closest("[data-place]") ? "move" : "new",
          x,
          y,
          from: box,
        };
    layer.current?.setPointerCapture?.(event.pointerId);
    setHeld(true);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const now = hold.current;
    if (!now) return;
    const { x, y } = at(event);
    if (now.how === "move")
      onBox(moved(now.from, now.from[0] + x - now.x, now.from[1] + y - now.y));
    else if (now.fixed) onBox(spanned(...now.fixed, x, y));
    // A tap beside it marks nothing.
    else if (Math.abs(x - now.x) > LEAST || Math.abs(y - now.y) > LEAST)
      onBox(spanned(now.x, now.y, x, y));
  };
  const up = () => {
    hold.current = null;
    setHeld(false);
  };
  const key = (event: KeyboardEvent) => {
    const step = {
      ArrowLeft: [-100, 0],
      ArrowRight: [100, 0],
      ArrowUp: [0, -100],
      ArrowDown: [0, 100],
    }[event.key];
    if (!step) return;
    event.preventDefault();
    const [x, y, w, h] = box;
    onBox(
      event.shiftKey
        ? spanned(
            x,
            y,
            x + Math.max(w + step[0], LEAST),
            y + Math.max(h + step[1], LEAST),
          )
        : moved(box, x + step[0], y + step[1]),
    );
  };
  const part = (value: number) => `${value / 100}%`;
  return (
    <div
      ref={layer}
      className={styles.marker}
      data-sheet-no-drag=""
      data-held={held || undefined}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    >
      <div
        className={styles.place}
        data-place=""
        role="application"
        aria-label={label}
        tabIndex={0}
        data-sx-feature="product_cover_place"
        style={{
          left: part(box[0]),
          top: part(box[1]),
          width: part(box[2]),
          height: part(box[3]),
        }}
        onKeyDown={key}
      >
        {["nw", "ne", "sw", "se"].map((one) => (
          <i key={one} data-corner={one} />
        ))}
      </div>
    </div>
  );
}
