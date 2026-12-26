"use client";

/** The training's first screens: nothing known yet, and what it found. */
import { Globe, Pencil } from "lucide-react";
import { useState, type FormEvent } from "react";

import flow from "../../welcome/company/company-flow.module.css";
import {
  Heading,
  once,
  Turning,
  type Head,
} from "../../welcome/company/company-screens";
import { cardOf, type PlaceId, type TrainingView } from "../client";
import { PLACE_ICONS, PLACE_NAMES } from "../desk/places";
import styles from "../training.module.css";

export function NewScreen({
  busy,
  onRead,
  onNone,
  ...head
}: Head & {
  busy: boolean;
  onRead: (address: string) => void;
  onNone: () => void;
}) {
  const [address, setAddress] = useState("");
  const [wrong, setWrong] = useState("");
  const read = (event: FormEvent) => {
    event.preventDefault();
    const site = address.trim();
    if (/^(https?:\/\/)?[^\s/.]+(\.[^\s/.]+)+(\/\S*)?$/i.test(site))
      onRead(site);
    else setWrong("Type it like yourcompany.com");
  };
  return (
    <form className={flow.form} onSubmit={read} noValidate>
      <Heading {...head}>Your AI is new here</Heading>
      <div className={styles.site}>
        <input
          data-sx-feature="ai_training_website"
          type="url"
          inputMode="url"
          autoCapitalize="none"
          autoComplete="url"
          enterKeyHint="go"
          className={flow.field}
          placeholder="yourcompany.com"
          aria-label="Your website"
          aria-invalid={wrong ? true : undefined}
          value={address}
          readOnly={busy}
          onChange={(event) => {
            setAddress(event.target.value);
            setWrong("");
          }}
        />
        <button
          data-sx-feature="ai_training_website_read"
          data-sx-kind="submit"
          type="submit"
          disabled={busy || !address.trim()}
        >
          {busy ? <Turning /> : null}
          Read it
        </button>
      </div>
      {wrong ? (
        <p className={flow.wrong} role="alert">
          {wrong}
        </p>
      ) : null}
      <div className={flow.below}>
        <button
          data-sx-feature="ai_training_no_website"
          type="button"
          className={flow.quiet}
          disabled={busy}
          onClick={once(onNone)}
        >
          No website
        </button>
      </div>
      <p className={styles.note}>It answers nobody until you say so.</p>
    </form>
  );
}

const FOUND: readonly PlaceId[] = ["sells", "hours", "place", "next"];
const ALL: readonly PlaceId[] = [
  "sells",
  "price",
  "hours",
  "place",
  "facts",
  "next",
];

export function KnowsScreen({
  view,
  all,
  lit,
  busy,
  onChange,
  onDone,
  ...head
}: Head & {
  view: TrainingView;
  /** Everything it knows, not only what waits for a yes. */
  all: boolean;
  /** Said yes to a moment ago, while the others are saved. */
  lit: readonly string[];
  busy: boolean;
  onChange: (place: PlaceId, question?: string) => void;
  onDone: () => void;
}) {
  type Row = Readonly<{
    id: PlaceId;
    words: string;
    from: string;
    question?: string;
  }>;
  const rows = (all ? ALL : FOUND).flatMap((id): Row[] => {
    // Every question by itself: each one can be read and changed.
    if (id === "facts")
      return view.facts.map(({ question, state, answer }) => ({
        id,
        question,
        words:
          state !== "done" ? "Not told yet" : (answer ?? "A person tells this"),
        from: question,
      }));
    const card = cardOf(view, id as "sells");
    if (!all && card?.state !== "found") return [];
    const words = card?.words ?? card?.found?.words;
    return [
      {
        id,
        words: words ?? "Not told yet",
        from:
          card?.state === "found"
            ? (card.found?.fromWords ?? PLACE_NAMES[id])
            : PLACE_NAMES[id],
      },
    ];
  });
  return (
    <>
      <Heading {...head}>
        {all ? "What it knows" : "It knows this already"}
      </Heading>
      <ul className={`${flow.rows} ${styles.knows}`}>
        {rows.map(({ id, words, from, question }) => {
          const Icon = PLACE_ICONS[id];
          return (
            <li key={question ?? id}>
              <button
                data-sx-feature="ai_training_known_change"
                type="button"
                className={`${flow.row} ${styles.row}`}
                data-lit={lit.includes(id) || undefined}
                disabled={busy}
                aria-label={`${question ? `${question} ` : ""}${words}. Change`}
                onClick={once(() => onChange(id, question))}
              >
                <Icon size={22} strokeWidth={2.1} aria-hidden="true" />
                <span>
                  <strong>{words}</strong>
                  <small>{from}</small>
                </span>
                <Pencil size={17} aria-hidden="true" />
              </button>
            </li>
          );
        })}
        {!all && view.website.host ? (
          <li>
            <div className={`${flow.row} ${styles.row}`}>
              <Globe size={22} strokeWidth={2.1} aria-hidden="true" />
              <span>
                <strong>{view.website.host}</strong>
                <small>Your website</small>
              </span>
            </div>
          </li>
        ) : null}
      </ul>
      <button
        data-sx-feature={all ? "ai_training_known_done" : "ai_training_correct"}
        data-sx-kind="submit"
        type="button"
        className={`${flow.primary} ${styles.last}`}
        disabled={busy}
        onClick={once(onDone)}
      >
        {busy ? <Turning /> : null}
        {all ? "Done" : "All correct"}
      </button>
    </>
  );
}
