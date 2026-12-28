"use client";

/**
 * The owner's buyers to practise with: made-up people like the company's real
 * ones. A card is his word, so it needs a yes; ours to begin with wait here and
 * nobody meets them before.
 */
import { ChevronRight, Plus } from "lucide-react";
import { useId, useState } from "react";

import {
  dropBuyer,
  saveBuyer,
  type BuyerWords,
  type CompanyBuyers,
} from "../practice/company-buyers";
import { dayOfTime } from "../practice/say";
import { Problem, useWork, Words } from "./bits";
import css from "./training.module.css";

type AtBuyer = Readonly<{ kind: "buyer"; id?: string; starter?: string }>;

export function BuyersPart({
  data,
  open,
}: {
  data: CompanyBuyers;
  open: (next: AtBuyer) => void;
}) {
  const { buyers = [], starters = [], approves } = data;
  return (
    <section className={css.part}>
      <h1 tabIndex={-1}>Buyers to practise with</h1>
      <p className={css.lead}>
        Made-up people like your real ones. The AI plays them; prices and dates
        are checked against your approved answers.
      </p>
      {buyers.length ? (
        <ul className={css.rows}>
          {buyers.map((one) => (
            <li key={one.id}>
              <button
                data-sx-feature="train_open_buyer"
                type="button"
                className={css.row}
                onClick={() => open({ kind: "buyer", id: one.id })}
              >
                <span>
                  <strong>{one.name}</strong>
                  <small>
                    {one.day ? `Day ${one.day}. ` : ""}“{one.line}”
                  </small>
                </span>
                <ChevronRight size={18} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {approves ? (
        <button
          data-sx-feature="train_add_buyer"
          type="button"
          className={css.add}
          onClick={() => open({ kind: "buyer" })}
        >
          <Plus size={20} aria-hidden="true" />
          Write a buyer
        </button>
      ) : null}
      {approves && starters.length ? (
        <>
          <h2>To begin with</h2>
          <ul className={css.rows}>
            {starters.map((one) => (
              <li key={one.id}>
                <button
                  data-sx-feature="train_open_starter"
                  type="button"
                  className={css.row}
                  onClick={() => open({ kind: "buyer", starter: one.id })}
                >
                  <span>
                    <strong>{one.name}</strong>
                    <small>“{one.line}”</small>
                  </span>
                  <ChevronRight size={18} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

export function BuyerPart({
  data,
  at,
  onDone,
}: {
  data: CompanyBuyers;
  at: AtBuyer;
  onDone: (next: CompanyBuyers) => void;
}) {
  const card = data.buyers?.find(({ id }) => id === at.id);
  const from = card ?? data.starters?.find(({ id }) => id === at.starter);
  const [words, setWords] = useState<BuyerWords>({
    name: from?.name ?? "",
    who: from?.who ?? "",
    line: from?.line ?? "",
    wants: from?.wants ?? "",
  });
  const [day, setDay] = useState(card?.day ?? 0);
  const { busy, problem, run } = useWork();
  const dayId = useId();
  if (at.id && !card) return null;
  if (card && !data.approves)
    return (
      <section className={css.part}>
        <h1 tabIndex={-1}>{card.name}</h1>
        <div className={css.quote}>
          <strong>“{card.line}”</strong>
          <p>{card.who}</p>
          <p>{card.wants}</p>
        </div>
      </section>
    );
  const set = (part: Partial<BuyerWords>) => setWords({ ...words, ...part });
  const ready = Object.values(words).every((one) => one.trim());
  return (
    <form
      className={css.part}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (ready)
          void run(async () =>
            onDone(
              await saveBuyer(card?.id ?? null, {
                ...words,
                day,
                seen: card?.version ?? 0,
              }),
            ),
          );
      }}
    >
      <h1 tabIndex={-1}>{from?.name ?? "A new buyer"}</h1>
      {card?.by && card.at ? (
        <p className={css.lead}>
          Approved by {card.by}, {dayOfTime(card.at)}
        </p>
      ) : (
        <p className={css.lead}>
          Use no real person’s name. Sellers meet this buyer after your yes.
        </p>
      )}
      <Words
        label="Name"
        value={words.name}
        most={40}
        placeholder="Shop owner"
        onChange={(name) => set({ name })}
      />
      <Words
        label="Who they are"
        value={words.who}
        most={400}
        onChange={(who) => set({ who })}
      />
      <Words
        label="Their first words"
        value={words.line}
        most={400}
        onChange={(line) => set({ line })}
      />
      <Words
        label="What they push for"
        value={words.wants}
        most={400}
        onChange={(wants) => set({ wants })}
      />
      <div className={css.field}>
        <label htmlFor={dayId}>In the seven days</label>
        <select
          id={dayId}
          data-sx-feature="train_buyer_day"
          value={day}
          onChange={(event) => setDay(Number(event.target.value))}
        >
          <option value={0}>On no day</option>
          {[1, 2, 3, 4, 5, 6, 7].map((one) => (
            <option key={one} value={one}>
              Day {one}
            </option>
          ))}
        </select>
      </div>
      <Problem words={problem} />
      <button
        data-sx-feature="train_buyer_save"
        type="submit"
        className={css.primary}
        disabled={busy || !ready}
      >
        {card ? "Save" : "Yes, sellers may practise with them"}
      </button>
      {card ? (
        <button
          data-sx-feature="train_buyer_remove"
          type="button"
          className={css.quiet}
          disabled={busy}
          onClick={() => void run(async () => onDone(await dropBuyer(card.id)))}
        >
          Take out
        </button>
      ) : null}
    </form>
  );
}
