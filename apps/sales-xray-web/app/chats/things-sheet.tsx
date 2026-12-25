"use client";

/**
 * "Things to send" from a chat: one list with the company's price list, places,
 * links and answers, and the ready messages under them. A tap shows the message
 * as the customer will get it, with room for other words and for answers to
 * tap; Send is the second tap. Only what is ready stands here.
 */

import { ChevronLeft, Plus, SendHorizontal, Zap } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { Skeleton } from "../ui/kit";
import { Sheet } from "../ui/sheet";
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
  type Shelf,
  type Thing,
} from "./things-client";
import styles from "./things.module.css";

/** A message on its way to be read and sent: words, a thing, answers to tap. */
export type Along = {
  words: string;
  thing: Thing | null;
  choices: Choice[];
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

/** The message as they will get it, to change and to send. */
function Look({
  start,
  shelf,
  buttons,
  most,
  onBack,
  onSend,
}: {
  start: Along;
  shelf: Shelf | null;
  /** The channel takes answers to tap. */
  buttons: boolean;
  most?: number;
  onBack?: () => void;
  onSend: (what: Along) => void;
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
    <div className={styles.step}>
      {onBack ? (
        <button
          data-sx-feature="chats_things_back"
          type="button"
          className={styles.back}
          onClick={onBack}
        >
          <ChevronLeft size={20} aria-hidden="true" />
          Back
        </button>
      ) : null}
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
          onSend({ words: words.trim(), thing, choices });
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
  leadName,
  onWords,
  onSend,
}: {
  open: boolean;
  /** Straight to one message, e.g. the one that stood ready. */
  start?: Along | null;
  onClose: () => void;
  detail: ChatDetail;
  leadName?: string | null;
  /** A ready message goes into the reply box. */
  onWords: (words: string) => void;
  onSend: (what: Along) => void;
}) {
  const whatsapp = detail.channel === "whatsapp";
  const { shelf, failed, again } = useShelf(open);
  const [picked, setPicked] = useState<Along | null>(null);
  const look = start ?? picked;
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
  return (
    <Sheet
      wide="center"
      open={open}
      onClose={onClose}
      title={look ? (look.thing?.name ?? "Ask with buttons") : "Things to send"}
    >
      {look ? (
        <Look
          key={look.thing?.id ?? "ask"}
          start={look}
          shelf={shelf}
          buttons={whatsapp}
          most={
            whatsapp ? undefined : detail.channel === "instagram" ? 1000 : 2000
          }
          onBack={start ? undefined : () => setPicked(null)}
          onSend={(what) => {
            onClose();
            onSend(what);
          }}
        />
      ) : (
        <div className={styles.body}>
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
