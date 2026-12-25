"use client";

/**
 * What customers asked and the AI did not know. One tap teaches it, and it
 * knows from the next message on. `?lead=&channel=` opens the question of one
 * chat.
 */
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";

import { chatHref } from "../chats/chats-client";
import { LeadsError } from "../leads/leads-client";
import { haptic } from "../ui/haptics";
import flow from "../welcome/company/company-flow.module.css";
import { Heading, once } from "../welcome/company/company-screens";
import { AnswerParts, type Said } from "./answer-parts";
import {
  answerAsked,
  readAskedOf,
  type Asked,
  type AskedAnswer,
  type AskedDone,
} from "./client";
import { QuestionCard } from "./question-card";
import { useTraining } from "./store";
import { deskOf, Frame, NotYours, type Refusal } from "./training-frame";
import { reasonOf, useFlight } from "./training-flow";
import styles from "./training.module.css";
import { HUB, leaveFor, markWay } from "./way";

const MOST = 7;
export const askedWords = (count: number) =>
  `${count} new ${count === 1 ? "question" : "questions"}`;
export const askedBy = (leads: number) =>
  leads > 1 ? `${leads} asked` : "1 asked";

export function AskedScreen() {
  const { view, failed, denied, retry, read, set } = useTraining();
  const router = useRouter();
  const params = useSearchParams();
  const lead = params?.get("lead") ?? null;
  const channel = params?.get("channel") ?? "whatsapp";
  const wanted = params?.get("ask") ?? null;
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<Asked | null>(null);
  const [looked, setLooked] = useState(!lead && !wanted);
  const [said, setSaid] = useState<Said | null>(null);
  const [taken, setTaken] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [done, setDone] = useState<AskedDone | null>(null);
  const [tip, setTip] = useState<number | null>(null);
  const { desk, flight, fly } = useFlight(card);
  const busy = taken !== null || flight !== null;
  const head = { titleId, heading };
  useEffect(() => markWay(), []);
  const leave = () => leaveFor(HUB, (to) => router.replace(to));

  // A tap in a chat opens that chat's own question.
  useEffect(() => {
    if (!lead) return;
    const controller = new AbortController();
    readAskedOf(lead, channel, controller.signal)
      .then(({ card: found }) => setOpen(found))
      .catch(() => undefined)
      .finally(() => !controller.signal.aborted && setLooked(true));
    return () => controller.abort();
  }, [lead, channel]);
  if (!looked && !lead && view) {
    setOpen(view.asked.cards.find((each) => each.id === wanted) ?? null);
    setLooked(true);
  }

  async function answer(body: AskedAnswer, mark: string) {
    if (busy || !view || !open) return;
    setTaken(mark);
    setRefusal(null);
    try {
      const next = await answerAsked(open.id, body);
      setTaken(null);
      const over = () => {
        set(next.training);
        setSaid(null);
        setOpen(null);
        setDone(next.waiting.length || next.warn ? next : null);
      };
      if (body.what === "answer" && body.answer)
        fly(body.answer, view, "facts", over);
      else {
        haptic("tap");
        over();
      }
    } catch (error) {
      haptic("error");
      setRefusal({ message: reasonOf(error) });
      // Another admin was quicker: this card is no longer open.
      if (error instanceof LeadsError && error.status === 409) {
        setSaid(null);
        setOpen(null);
        await read();
      }
      setTaken(null);
    }
  }
  const back = () => {
    if (busy) return;
    if (open && !lead) {
      setOpen(null);
      setSaid(null);
      setRefusal(null);
    } else leave();
  };

  const cards = (view?.asked.cards ?? []).slice(0, MOST);
  const screen = open
    ? `asked:${open.id}`
    : done
      ? "asked:done"
      : `asked:${view && looked ? "all" : "wait"}`;
  function body() {
    if (denied || view?.canEdit === false) return <NotYours {...head} />;
    if (!view || !looked)
      return failed ? (
        <div role="alert">
          <Heading {...head}>This didn’t load</Heading>
          <button
            data-sx-feature="ai_training_try_again"
            type="button"
            className={flow.primary}
            onClick={retry}
          >
            Try again
          </button>
        </div>
      ) : (
        <div role="status">
          <h1 id={titleId} ref={heading} tabIndex={-1} className={styles.heard}>
            Loading
          </h1>
          <span className={flow.ghostTitle} aria-hidden="true" />
          <span className={flow.ghostWide} aria-hidden="true" />
          <span className={flow.ghostWide} aria-hidden="true" />
        </div>
      );
    if (open) {
      const mate: Said | null = open.found
        ? { words: open.found.words, source: "found" }
        : null;
      return (
        <>
          <QuestionCard
            ref={card}
            {...head}
            ask={open.question}
            answer={flight?.words ?? said?.words ?? null}
            small={
              flight || said
                ? null
                : open.found
                  ? `${open.found.by ?? "Your team"} wrote: ${open.found.words}`
                  : askedBy(open.leads)
            }
            tip={tip}
          />
          {flight ? null : (
            <>
              <AnswerParts
                key={open.id}
                taps={open.yesNo ? ["Yes", "No"] : []}
                said={said}
                onSaid={setSaid}
                known={mate}
                busy={busy}
                saving={taken}
                pass="Later"
                onPass={() => void answer({ what: "later" }, "later")}
                onKeep={({ words }) =>
                  void answer(
                    { what: "answer", question: open.question, answer: words },
                    words,
                  )
                }
                onPerson={() => void answer({ what: "person" }, "person")}
              />
              <button
                data-sx-feature="ai_training_asked_not_ours"
                data-sx-kind="change"
                type="button"
                className={`${styles.plain} ${styles.middle}`}
                disabled={busy}
                onClick={once(() => void answer({ what: "no" }, "no"))}
              >
                Not ours
              </button>
            </>
          )}
        </>
      );
    }
    if (done) {
      const count = done.waiting.length;
      return (
        <>
          <Heading {...head}>
            {count
              ? `Asked by ${count} who still ${count === 1 ? "waits" : "wait"}`
              : "It knows this now"}
          </Heading>
          {done.warn === "price_off" ? (
            <p className={styles.note} data-start="">
              A person tells your prices, so a person sends this answer.
            </p>
          ) : null}
          {count ? (
            <ul className={flow.rows}>
              {done.waiting.map((one) => (
                <li key={`${one.leadId}:${one.channel}`}>
                  <Link
                    data-sx-feature="ai_training_asked_chat"
                    className={`${flow.row} ${styles.row}`}
                    href={chatHref(one.channel, one.leadId)}
                  >
                    <strong>{one.name}</strong>
                    <ChevronRight size={22} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
          <button
            data-sx-feature="ai_training_asked_next"
            type="button"
            className={`${flow.primary} ${styles.last}`}
            onClick={once(() => (cards.length ? setDone(null) : leave()))}
          >
            {cards.length ? "Next question" : "Done"}
          </button>
        </>
      );
    }
    if (!cards.length)
      return (
        <>
          <Heading {...head}>Questions it can’t answer will come here</Heading>
          <button
            data-sx-feature="ai_training_asked_done"
            type="button"
            className={flow.primary}
            onClick={once(leave)}
          >
            Done
          </button>
        </>
      );
    return (
      <>
        <Heading {...head}>{askedWords(view.asked.count)}</Heading>
        <AskedCards cards={cards} busy={busy} onOpen={setOpen} />
      </>
    );
  }
  const shown = flight?.before ?? view;
  return (
    <Frame
      view={shown}
      desk={deskOf(shown, {
        at: open ? "facts" : null,
        people: open ? Math.min(5, Math.max(1, open.leads)) : 1,
        asks: open ? 0 : Math.min(2, cards.length),
        lamp: true,
      })}
      deskRef={desk}
      onCustomer={setTip}
      screen={screen}
      titleId={titleId}
      busy={busy}
      refusal={refusal}
      onBack={back}
      side={null}
      onTap={flight?.end}
      room={flight?.room}
    >
      {body()}
    </Frame>
  );
}

/** The questions as they lie on the desk. */
export function AskedCards({
  cards,
  busy = false,
  onOpen,
}: {
  cards: readonly Asked[];
  busy?: boolean;
  onOpen: (card: Asked) => void;
}) {
  return (
    <ul className={styles.news}>
      {cards.map((card) => (
        <li key={card.id}>
          <button
            data-sx-feature="ai_training_asked_open"
            type="button"
            className={styles.paper}
            data-small=""
            disabled={busy}
            onClick={once(() => onOpen(card))}
          >
            <strong className={styles.ask}>{`“${card.question}”`}</strong>
            <span className={styles.asked}>{askedBy(card.leads)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
