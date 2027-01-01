"use client";

/**
 * "What do I say?" on a lead: the founder's approved answers, those about what
 * this customer wrote last on top, each open with one tap. Nothing here is
 * written by AI. Where no approved answer fits, the question can go to the
 * founder, in words the seller sees first and without the buyer in them; the
 * answer comes back here.
 */

import { ChevronDown, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { HeroCall } from "../../dashboard/hero-call";
import { notify } from "../../notice-center";
import { Skeleton } from "../../ui/kit";
import { Sheet } from "../../ui/sheet";
import { newCommand, ProductsError } from "../products/products-client";
import { FounderWords, TakeWords, type OnWords } from "./founder-words";
import {
  askSay,
  findSay,
  readSay,
  type SayAnswer,
  type SayAsk,
  type SayFound,
  type SayPage,
} from "./say-client";
import styles from "./say.module.css";

const PAUSE_MS = 350;
const told = (error: unknown) =>
  error instanceof ProductsError ? error.message : undefined;

function Answers({
  answers,
  opened,
  onOpen,
  onWords,
}: {
  answers: readonly SayAnswer[];
  opened: string | null;
  onOpen: (key: string | null) => void;
  onWords?: OnWords;
}) {
  return (
    <ul className={styles.answers}>
      {answers.map((one) => {
        const open = opened === one.key;
        return (
          <li key={one.key}>
            <button
              type="button"
              className={styles.question}
              aria-expanded={open}
              data-sx-feature="say_question"
              onClick={() => onOpen(open ? null : one.key)}
            >
              <span>{one.question}</span>
              <ChevronDown size={20} aria-hidden="true" />
            </button>
            {open ? (
              <FounderWords
                answer={one.answer}
                line={one.line}
                by={one.by}
                on={one.approved_at}
                onWords={onWords}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function Asked({ ask, onWords }: { ask: SayAsk; onWords?: OnWords }) {
  return (
    <li>
      <strong>{ask.question}</strong>
      {ask.answer ? (
        <FounderWords
          answer={ask.answer}
          by={ask.by}
          onlyYou={ask.only_you}
          onWords={onWords}
        />
      ) : (
        <>
          <small>Your founder hasn’t answered yet</small>
          {ask.safe ? (
            <div className={styles.line}>
              <p>{ask.safe}</p>
              <TakeWords words={ask.safe} what="this line" onWords={onWords} />
            </div>
          ) : null}
        </>
      )}
    </li>
  );
}

export function SaySheet({
  lead,
  begins = "",
  open,
  onClose,
  onWords,
}: {
  lead: string;
  /** Words to look up at once. */
  begins?: string;
  open: boolean;
  onClose: () => void;
  onWords?: OnWords;
}) {
  const [page, setPage] = useState<SayPage | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [typed, setTyped] = useState(begins);
  const [found, setFound] = useState<(SayFound & { for: string }) | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [goes, setGoes] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const command = useRef<{ said: string; id: string } | null>(null);
  const words = typed.trim();

  useEffect(() => {
    if (!open) return;
    const leaving = new AbortController();
    readSay(lead, leaving.signal).then(
      (next) => {
        setPage(next);
        setFailed(null);
        // It answers what they wrote: it stands open.
        setOpened(
          (now) => now ?? next.answers.find((one) => one.fits)?.key ?? null,
        );
      },
      (error: unknown) => {
        if (!leaving.signal.aborted) setFailed(told(error) ?? "Not loaded");
      },
    );
    return () => leaving.abort();
  }, [lead, open, round]);

  useEffect(() => {
    if (!open || words.length < 2) return;
    let left = false;
    const timer = setTimeout(() => {
      findSay(lead, words).then(
        (next) => {
          if (left) return;
          setFound({ ...next, for: words });
          setGoes(null);
          setOpened(next.answers.find((one) => one.fits)?.key ?? null);
        },
        (error: unknown) => {
          if (!left)
            notify({
              id: "say-find",
              tone: "error",
              title: "Not searched",
              message: told(error),
            });
        },
      );
    }, PAUSE_MS);
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [lead, open, words]);

  const looking = words.length >= 2;
  const here = looking && found?.for === words ? found : null;
  const question = goes ?? here?.ask ?? "";
  const none = here && !here.answers.some((one) => one.fits);
  const take = onWords
    ? (said: string) => {
        onWords(said);
        onClose();
      }
    : undefined;

  const ask = async () => {
    const said = question.trim();
    if (command.current?.said !== said)
      command.current = { said, id: newCommand() };
    setBusy(true);
    try {
      const next = await askSay(lead, command.current.id, said);
      if (next.known) {
        const { known } = next;
        setFound({ answers: [known], ask: said, for: words });
        setOpened(known.key);
      } else {
        setPage((now) => now && { ...now, asks: next.asks });
        setTyped("");
        setFound(null);
        setGoes(null);
      }
    } catch (error) {
      notify({
        id: "say-ask",
        tone: "error",
        title: "Not asked",
        message: told(error),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="What do I say?"
      data-sx-feature="say_sheet"
    >
      <div className={styles.view}>
        <label className={styles.search}>
          <Search size={18} aria-hidden="true" />
          <input
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            maxLength={300}
            placeholder="What did they ask?"
            aria-label="What did they ask?"
            data-sx-feature="say_search"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </label>
        {failed && !page ? (
          <p className={styles.nothing} role="alert">
            {failed}
            <button
              type="button"
              className={styles.quiet}
              data-sx-feature="say_again"
              onClick={() => {
                setFailed(null);
                setRound((now) => now + 1);
              }}
            >
              Try again
            </button>
          </p>
        ) : !page || (looking && !here) ? (
          <div className={styles.loading} aria-busy="true">
            <Skeleton width="86%" height={24} />
            <Skeleton width="64%" height={24} />
            <Skeleton width="78%" height={24} />
          </div>
        ) : here ? (
          <>
            {here.answers.length ? (
              <Answers
                answers={here.answers}
                opened={opened}
                onOpen={setOpened}
                onWords={take}
              />
            ) : null}
            {none ? (
              <section className={styles.ask} aria-label="No answer yet">
                <p>
                  No answer yet.
                  {page.can_ask ? " Ask the founder?" : ""}
                </p>
                {page.can_ask ? (
                  <>
                    <textarea
                      aria-label="What your founder will read"
                      data-sx-feature="say_ask_words"
                      rows={3}
                      maxLength={300}
                      value={question}
                      onChange={(event) => setGoes(event.target.value)}
                    />
                    <HeroCall
                      phone={false}
                      disabled={busy || question.trim().length < 3}
                      data-sx-feature="say_ask"
                      onClick={() => void ask()}
                    >
                      Ask the founder
                    </HeroCall>
                  </>
                ) : null}
              </section>
            ) : null}
          </>
        ) : (
          <>
            {page.asks.length ? (
              <ul className={styles.asks} aria-label="Asked your founder">
                {page.asks.map((one) => (
                  <Asked key={one.id} ask={one} onWords={take} />
                ))}
              </ul>
            ) : null}
            {page.wrote ? <q className={styles.wrote}>{page.wrote}</q> : null}
            {page.answers.length ? (
              <Answers
                answers={page.answers}
                opened={opened}
                onOpen={setOpened}
                onWords={take}
              />
            ) : page.asks.length ? null : (
              <p className={styles.nothing}>No approved answers yet</p>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
