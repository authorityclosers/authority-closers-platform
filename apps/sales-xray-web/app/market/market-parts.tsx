"use client";

/** The parts of Your market: the one in front, everybody by price, this week's
 *  three things and the cards for what to say (market-page.tsx). */
import {
  ArrowRight,
  ExternalLink,
  MapPin,
  MessageCircle,
  MoreHorizontal,
  PhoneCall,
  Plus,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/kit";
import { Slide } from "../ui/one/one";
import { Sheet } from "../ui/sheet";
import { addSay, changeRival, changeSay, addRival } from "./market-client";
import type {
  MarketOn,
  News,
  Price,
  Rival,
  Say,
  Source,
} from "./market-client";
import { PriceFields, priceOf, typed } from "./asks-form";
import {
  against,
  byPrice,
  dayWords,
  farWords,
  figure,
  gapWords,
  priceWords,
  shortFigure,
  sourceWords,
  UNIT_WORDS,
} from "./market-words";
import styles from "./market-page.module.css";

/** One change to the market; the page shows what the server answers. */
export type Change = (work: () => Promise<MarketOn>) => Promise<void>;

/** Where it stands, one tap from the page itself. */
export function FromWhere({
  source,
  dayBeside = false,
}: {
  source: Source;
  /** Its day already stands large beside it. */
  dayBeside?: boolean;
}) {
  const words = dayBeside ? source.site : sourceWords(source);
  return source.url ? (
    <a
      className={styles.from}
      href={source.url}
      target="_blank"
      rel="noopener noreferrer nofollow"
      referrerPolicy="no-referrer"
      data-sx-feature="market_source_open"
      title={source.title}
    >
      <span>{words}</span>
      <ExternalLink size={14} strokeWidth={2.2} aria-hidden="true" />
    </a>
  ) : (
    <span className={styles.from}>{words}</span>
  );
}

const calls = (count: number) => `${count} ${count === 1 ? "call" : "calls"}`;

/* ---------- The one in front ---------- */
export function InFront({
  rival,
  market,
  onSay,
  change,
}: {
  rival: Rival;
  market: MarketOn;
  onSay: (id: string) => void;
  change: Change;
}) {
  const [more, setMore] = useState(false);
  const ours = market.asks?.price ?? null;
  const say = market.says.some((card) => card.id === rival.id);
  const gap = gapWords(rival, ours);
  const place = farWords(rival, market.map_credit !== null);
  return (
    <section className={styles.front} data-kind={against(rival, ours)}>
      <header>
        <div>
          <h2>{rival.name}</h2>
          {place ? (
            <p>
              <MapPin size={14} strokeWidth={2.2} aria-hidden="true" />
              {place}
            </p>
          ) : null}
        </div>
        {market.can_edit ? (
          <button
            type="button"
            className={styles.round}
            aria-label={`More for ${rival.name}`}
            data-sx-feature="market_rival_more"
            onClick={() => setMore(true)}
          >
            <MoreHorizontal size={20} aria-hidden="true" />
          </button>
        ) : null}
      </header>
      <p className={styles.figure}>
        {rival.price ? (
          <>
            <strong
              data-long={figure(rival.price).length > 13 ? "" : undefined}
            >
              {figure(rival.price)}
            </strong>
            <span>
              {UNIT_WORDS[rival.price.unit]}
              {rival.price.for ? (
                <>
                  {UNIT_WORDS[rival.price.unit] ? <br /> : null}
                  {rival.price.for}
                </>
              ) : null}
            </span>
          </>
        ) : null}
        {gap ? <em>{gap}</em> : null}
      </p>
      <footer>
        <FromWhere source={rival.price?.source ?? rival.source} />
        {rival.named ? (
          <span className={styles.named}>
            <PhoneCall size={14} strokeWidth={2.2} aria-hidden="true" />
            Named on {calls(rival.named)}
          </span>
        ) : null}
      </footer>
      {say ? (
        <Button
          variant="primary"
          className={styles.main}
          data-sx-feature="market_rival_say"
          onClick={() => onSay(rival.id)}
        >
          <MessageCircle size={18} aria-hidden="true" />
          What to say
        </Button>
      ) : null}
      <RivalSheet
        key={`${rival.id}:${more}`}
        rival={rival}
        open={more}
        onClose={() => setMore(false)}
        change={change}
      />
    </section>
  );
}

/** The price he knows, or "not one of them". */
function RivalSheet({
  rival,
  open,
  onClose,
  change,
}: {
  rival: Rival;
  open: boolean;
  onClose: () => void;
  change: Change;
}) {
  const [price, setPrice] = useState(typed(rival.price));
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState("");
  const act = async (work: () => Promise<MarketOn>) => {
    setBusy(true);
    setWrong("");
    try {
      await change(work);
      onClose();
    } catch (error) {
      setWrong(error instanceof Error ? error.message : "Try again.");
      setBusy(false);
    }
  };
  const save = () => {
    const known = priceOf(price);
    if (known === "wrong")
      return setWrong("The second price is the higher one.");
    // Nothing new said: what a page says stays the page's.
    if (JSON.stringify(known) === JSON.stringify(priceOf(typed(rival.price))))
      return onClose();
    void act(() => changeRival(rival.id, { price: known }));
  };
  return (
    <Sheet open={open} onClose={onClose} title={rival.name}>
      <div className={styles.form}>
        <PriceFields
          label="The price you know"
          value={price}
          onChange={setPrice}
        />
        {wrong ? (
          <p className={styles.wrong} role="alert">
            {wrong}
          </p>
        ) : null}
        <Button
          variant="primary"
          className={styles.main}
          disabled={busy}
          data-sx-feature="market_rival_price_save"
          onClick={save}
        >
          Save
        </Button>
        <Button
          variant="ghost"
          className={styles.main}
          disabled={busy}
          data-sx-feature="market_rival_away"
          onClick={() => void act(() => changeRival(rival.id, { away: true }))}
        >
          They don’t sell what we sell
        </Button>
      </div>
    </Sheet>
  );
}

/* ---------- Everybody, by price, with you among them ---------- */
export function Ladder({
  market,
  chosen,
  onChoose,
}: {
  market: MarketOn;
  chosen: string | null;
  onChoose: (id: string) => void;
}) {
  const ours = market.asks?.price ?? null;
  const rivals = byPrice(market.rivals, ours);
  const above = rivals.findIndex((rival) => against(rival, ours) !== "less");
  const mine = above < 0 ? rivals.length : above;
  const you = ours ? (
    <li key="you" className={styles.you}>
      <span>You</span>
      <b>{shortFigure(ours)}</b>
    </li>
  ) : null;
  return (
    <ul className={styles.ladder} aria-label="Everybody, lowest price first">
      {rivals.flatMap((rival, at) => [
        ...(at === mine ? [you] : []),
        <li key={rival.id}>
          <button
            type="button"
            data-sx-feature="market_rival_choose"
            data-kind={against(rival, ours)}
            aria-pressed={rival.id === chosen}
            onClick={() => onChoose(rival.id)}
          >
            <span>
              <Slide>{rival.name}</Slide>
              <small>{sourceWords((rival.price ?? rival).source)}</small>
            </span>
            <b>
              {rival.price
                ? rival.price.unit === ours?.unit
                  ? shortFigure(rival.price)
                  : priceWords(rival.price)
                : "No price"}
            </b>
          </button>
        </li>,
      ])}
      {mine === rivals.length ? you : null}
    </ul>
  );
}

/** One he knows himself, or one that customers named on calls. */
export function AddRival({
  market,
  change,
}: {
  market: MarketOn;
  change: Change;
}) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className={styles.adds}>
      {market.also_named.map(({ name, calls: count }) => (
        <button
          key={name}
          type="button"
          data-sx-feature="market_named_add"
          onClick={() => setOpen(name)}
        >
          <PhoneCall size={16} strokeWidth={2.2} aria-hidden="true" />
          <span>
            Customers named {name} on {calls(count)}
          </span>
          <Plus size={18} strokeWidth={2.4} aria-hidden="true" />
        </button>
      ))}
      <button
        type="button"
        data-sx-feature="market_rival_add"
        onClick={() => setOpen("")}
      >
        <span>Add one you know</span>
        <Plus size={18} strokeWidth={2.4} aria-hidden="true" />
      </button>
      <Sheet
        open={open !== null}
        onClose={() => setOpen(null)}
        title="Who else sells this?"
      >
        <AddForm
          key={open ?? "shut"}
          name={open ?? ""}
          unit={market.asks?.price ?? null}
          change={change}
          onDone={() => setOpen(null)}
        />
      </Sheet>
    </div>
  );
}

function AddForm({
  name: first,
  unit,
  change,
  onDone,
}: {
  name: string;
  unit: Price | null;
  change: Change;
  onDone: () => void;
}) {
  const [name, setName] = useState(first);
  const [area, setArea] = useState("");
  const [price, setPrice] = useState({
    ...typed(null),
    unit: unit?.unit ?? ("once" as const),
  });
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState("");
  const save = async () => {
    const known = priceOf(price);
    if (name.trim().length < 2) return setWrong("Say their name.");
    if (known === "wrong")
      return setWrong("The second price is the higher one.");
    setBusy(true);
    try {
      await change(() =>
        addRival({ name: name.trim(), area: area.trim(), price: known }),
      );
      onDone();
    } catch (error) {
      setWrong(error instanceof Error ? error.message : "Try again.");
      setBusy(false);
    }
  };
  return (
    <div className={styles.form}>
      <div className={styles.pair}>
        <label className={styles.plain}>
          <span>Name</span>
          <input
            data-sx-feature="market_rival_name"
            value={name}
            maxLength={60}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className={styles.plain}>
          <span>Area</span>
          <input
            data-sx-feature="market_rival_area"
            value={area}
            maxLength={60}
            onChange={(event) => setArea(event.target.value)}
          />
        </label>
      </div>
      <PriceFields
        label="Their price, if you know it"
        value={price}
        onChange={setPrice}
      />
      {wrong ? (
        <p className={styles.wrong} role="alert">
          {wrong}
        </p>
      ) : null}
      <Button
        variant="primary"
        className={styles.main}
        disabled={busy}
        data-sx-feature="market_rival_add_save"
        onClick={() => void save()}
      >
        Add
      </Button>
    </div>
  );
}

/* ---------- This week ---------- */
export function ThisWeek({ news }: { news: readonly News[] }) {
  return (
    <ol className={styles.week}>
      {news.map((item) => {
        const [day, month] = dayWords(item.source.on ?? item.source.seen).split(
          " ",
        );
        return (
          <li key={item.id}>
            <span className={styles.day} aria-hidden="true">
              <b>{day}</b>
              {month}
            </span>
            <h3>{item.line}</h3>
            <p>
              <span>What you can do</span>
              {item.means}
            </p>
            <FromWhere source={item.source} dayBeside />
          </li>
        );
      })}
    </ol>
  );
}

/* ---------- What to say ---------- */
export function SayCard({
  card,
  can,
  change,
  open,
}: {
  card: Say;
  can: boolean;
  change: Change;
  open: boolean;
}) {
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState("");
  const act = async (work: () => Promise<MarketOn>) => {
    setBusy(true);
    setWrong("");
    try {
      await change(work);
      setText(null);
    } catch (error) {
      setWrong(error instanceof Error ? error.message : "Try again.");
    } finally {
      setBusy(false);
    }
  };
  const given = card.state === "team";
  return (
    <li
      className={styles.say}
      data-given={given ? "" : undefined}
      data-open={open ? "" : undefined}
      id={`say-${card.id}`}
    >
      <h3>
        <span>They name</span> {card.who}
      </h3>
      {text === null ? (
        <blockquote>{card.say}</blockquote>
      ) : (
        <textarea
          aria-label={`What to say about ${card.who}`}
          data-sx-feature="market_say_text"
          autoFocus
          rows={5}
          maxLength={280}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      )}
      {wrong ? (
        <p className={styles.wrong} role="alert">
          {wrong}
        </p>
      ) : null}
      {!can ? null : text !== null ? (
        <div className={styles.acts}>
          <Button
            variant="primary"
            disabled={busy || text.trim().length < 2}
            data-sx-feature="market_say_save"
            onClick={() =>
              void act(() => changeSay(card.id, { say: text.trim() }))
            }
          >
            Save
          </Button>
          <Button
            variant="ghost"
            disabled={busy}
            data-sx-feature="market_say_cancel"
            onClick={() => setText(null)}
          >
            Cancel
          </Button>
        </div>
      ) : (
        <>
          <p className={styles.state}>
            {given
              ? "Your team sees this on the lead’s page"
              : card.by === "ai"
                ? "AI wrote this from your answers. Read it first."
                : "Only you see this"}
          </p>
          <div className={styles.acts}>
            <Button
              variant={given ? "secondary" : "primary"}
              disabled={busy}
              data-sx-feature="market_say_give"
              onClick={() =>
                void act(() =>
                  changeSay(card.id, { state: given ? "draft" : "team" }),
                )
              }
            >
              {given ? "Take back" : "Give to the team"}
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              data-sx-feature="market_say_change"
              onClick={() => setText(card.say)}
            >
              Change
            </Button>
          </div>
        </>
      )}
    </li>
  );
}

/** A card of his own: whose name, and what to say. */
export function WriteCard({
  market,
  change,
}: {
  market: MarketOn;
  change: Change;
}) {
  const [open, setOpen] = useState(false);
  const [who, setWho] = useState("");
  const [say, setSay] = useState("");
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState("");
  const free = market.rivals.filter(
    (rival) => !market.says.some((card) => card.id === rival.id),
  );
  const save = async () => {
    if (who.trim().length < 2) return setWrong("Say whom they name.");
    if (say.trim().length < 2) return setWrong("Say what your seller says.");
    setBusy(true);
    setWrong("");
    try {
      await change(() =>
        addSay({ who: who.trim(), say: say.trim(), team: false }),
      );
      setOpen(false);
      setWho("");
      setSay("");
    } catch (error) {
      setWrong(error instanceof Error ? error.message : "Try again.");
    }
    setBusy(false);
  };
  return (
    <div className={styles.adds}>
      <button
        type="button"
        data-sx-feature="market_say_add"
        onClick={() => setOpen(true)}
      >
        <span>Write one yourself</span>
        <ArrowRight size={18} strokeWidth={2.4} aria-hidden="true" />
      </button>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="When they name another company"
      >
        <div className={styles.form}>
          {free.length ? (
            <div className={styles.units} role="group" aria-label="Whom">
              {free.slice(0, 6).map((rival) => (
                <button
                  key={rival.id}
                  type="button"
                  aria-pressed={who === rival.name}
                  data-sx-feature="market_say_who"
                  onClick={() => setWho(rival.name)}
                >
                  {rival.name}
                </button>
              ))}
            </div>
          ) : null}
          <label className={styles.plain}>
            <span>Whom they name</span>
            <input
              data-sx-feature="market_say_name"
              value={who}
              maxLength={60}
              onChange={(event) => setWho(event.target.value)}
            />
          </label>
          <label className={styles.plain}>
            <span>What your seller says</span>
            <textarea
              data-sx-feature="market_say_words"
              rows={4}
              maxLength={280}
              value={say}
              onChange={(event) => setSay(event.target.value)}
            />
          </label>
          {wrong ? (
            <p className={styles.wrong} role="alert">
              {wrong}
            </p>
          ) : null}
          <Button
            variant="primary"
            className={styles.main}
            disabled={busy}
            data-sx-feature="market_say_add_save"
            onClick={() => void save()}
          >
            Save
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
