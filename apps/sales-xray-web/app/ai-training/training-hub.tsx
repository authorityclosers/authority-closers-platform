"use client";

/**
 * The front door of AI answers in Settings: the desk as it stands now, one
 * thing to do, and what customers asked that it does not know. The old fields
 * are all there, behind "All details".
 */
import {
  BookOpen,
  Brain,
  ChevronRight,
  MessagesSquare,
  Paperclip,
  SlidersHorizontal,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { notify } from "../notice-center";
import { haptic } from "../ui/haptics";
import { oneGreen } from "../ui/one/one";
import flow from "../welcome/company/company-flow.module.css";
import { once, Turning } from "../welcome/company/company-screens";
import { worldOf } from "../welcome/company/grounds";
import { NEEDED, saveMode, toGo, type TrainingView } from "./client";
import { Desk } from "./desk/desk";
import { useTraining } from "./store";
import { deskOf } from "./training-frame";
import { askedBy } from "./asked-screen";
import { BetterCard } from "./better";
import { reasonOf } from "./training-flow";
import styles from "./training.module.css";
import { comesFromHub, HUB } from "./way";

const TRAIN = `${HUB}/train`;
const TRY = `${HUB}/try`;

type Act = Readonly<{ word: string; href?: string; mode?: "auto" | "suggest" }>;
/** What it says about itself, and the one or two things to do. */
export function hubSays(view: TrainingView): {
  title: string;
  main: Act | null;
  second: Act | null;
} {
  const { gate, places, mode, available, website, cards } = view;
  if (!available)
    return { title: "AI answers are not on yet", main: null, second: null };
  const tryIt = { word: "Try it", href: TRY };
  const stop = { word: "Stop it", mode: "suggest" } as const;
  if (mode === "auto")
    return {
      title: view.paused ? "AI answers are paused" : "AI answers",
      main: gate.open ? tryIt : { word: "Teach it more", href: TRAIN },
      second: stop,
    };
  if (gate.open)
    return {
      title: "Ready to answer",
      main: { word: "Let it answer", mode: "auto" },
      second: tryIt,
    };
  // It answered by itself before it was ever taught here: that stays theirs.
  if (gate.ran)
    return {
      title: "It writes drafts now",
      main: { word: "Let it answer", mode: "auto" },
      second: { word: "Teach it more", href: TRAIN },
    };
  const nothing = !NEEDED.some((place) => places[place]);
  if (nothing && !website.host && !cards.some((card) => card.state === "found"))
    return {
      title: "Your AI is new here",
      main: { word: "Teach it", href: TRAIN },
      second: null,
    };
  return {
    title: toGo(view),
    main: { word: nothing ? "Teach it" : "Go on", href: TRAIN },
    second: nothing ? null : tryIt,
  };
}

const ROWS = [
  { word: "Things to send", href: `${HUB}/things`, Icon: Paperclip },
  { word: "What it knows", href: `${TRAIN}?card=knows`, Icon: BookOpen },
  { word: "What it may use", href: `${HUB}/uses`, Icon: Brain },
  { word: "All details", href: `${HUB}/details`, Icon: SlidersHorizontal },
] as const;

export function TrainingHub() {
  const { view, failed, denied, retry, set, read } = useTraining();
  const [taken, setTaken] = useState<string | null>(null);

  async function choose(mode: "auto" | "suggest") {
    if (taken) return;
    setTaken(mode);
    try {
      set(await saveMode(mode));
      haptic("success");
      if (mode === "suggest")
        notify({
          id: "ai-training-mode",
          tone: "success",
          title: "It only writes drafts now",
          message: "You read each one and send it.",
        });
    } catch (error) {
      haptic("error");
      notify({
        id: "ai-training-mode",
        tone: "error",
        title: "Not saved",
        message: reasonOf(error),
      });
    }
    setTaken(null);
  }

  if (!view)
    return (
      <div {...oneGreen(`${flow.page} ${styles.hub}`)}>
        <div className={styles.stand}>
          <span className={flow.haze} aria-hidden="true" />
          <Desk world={null} name="" shown={deskOf(null, { look: "wide" })} />
        </div>
        <div className={styles.hubWords}>
          {denied ? (
            <h2 className={styles.hubTitle}>
              Only the owner or an admin teaches the AI
            </h2>
          ) : failed ? (
            <div role="alert" className={styles.hubWords}>
              <h2 className={styles.hubTitle}>This didn’t load</h2>
              <button
                data-sx-feature="ai_training_try_again"
                type="button"
                className={`${flow.primary} ${styles.lead}`}
                onClick={retry}
              >
                Try again
              </button>
              {/* The fields as they always were have a read of their own. */}
              <Link
                data-sx-feature="ai_training_hub_row"
                className={`${styles.plain} ${styles.middle}`}
                href={`${HUB}/details`}
              >
                All details
              </Link>
            </div>
          ) : (
            <div role="status">
              <span className={styles.heard}>Loading</span>
              <span className={flow.ghostTitle} aria-hidden="true" />
              <span className={flow.ghostWide} aria-hidden="true" />
            </div>
          )}
        </div>
      </div>
    );

  const { title, main, second } = hubSays(view);
  const act = (what: Act, look: string) =>
    what.href ? (
      <Link
        key={what.word}
        data-sx-feature="ai_training_hub_open"
        className={look}
        href={what.href}
        onClick={comesFromHub}
      >
        <span>{what.word}</span>
      </Link>
    ) : (
      <button
        key={what.word}
        data-sx-feature="ai_training_hub_mode"
        data-sx-kind="change"
        type="button"
        className={look}
        disabled={taken !== null}
        onClick={once(() => void choose(what.mode!))}
      >
        {taken === what.mode ? <Turning /> : null}
        <span>{what.word}</span>
      </button>
    );
  return (
    <div {...oneGreen(`${flow.page} ${styles.hub}`)} data-mode={view.mode}>
      <div className={styles.stand}>
        <span className={flow.haze} aria-hidden="true" />
        <Desk
          world={view.trade ? worldOf(view.trade.scene) : null}
          name={view.company}
          shown={deskOf(view, {
            asks: Math.min(2, view.asked.count),
            people: view.mode === "auto" ? 3 : 0,
            look: "wide",
          })}
        />
      </div>
      <div className={styles.hubWords}>
        <h2 className={styles.hubTitle}>{title}</h2>
        {!view.canEdit ? (
          <p className={styles.note} data-start="">
            Only the owner or an admin teaches the AI.
          </p>
        ) : main ? (
          <div className={second ? styles.pair : undefined}>
            {second ? act(second, flow.quiet) : null}
            {act(main, `${flow.primary} ${styles.lead}`)}
          </div>
        ) : null}
        {view.canEdit && view.asked.cards.length ? (
          <section aria-label="New questions">
            <ul className={styles.news}>
              {view.asked.cards.slice(0, 2).map((card) => (
                <li key={card.id}>
                  <Link
                    data-sx-feature="ai_training_hub_asked"
                    className={styles.paper}
                    data-small=""
                    href={`${HUB}/asked?ask=${encodeURIComponent(card.id)}`}
                    onClick={comesFromHub}
                  >
                    <strong className={styles.ask}>
                      {`“${card.question}”`}
                    </strong>
                    <span className={styles.asked}>{askedBy(card.leads)}</span>
                  </Link>
                </li>
              ))}
            </ul>
            {view.asked.count > 2 ? (
              <Link
                data-sx-feature="ai_training_hub_asked_all"
                className={`${styles.plain} ${styles.middle}`}
                href={`${HUB}/asked`}
                onClick={comesFromHub}
              >
                {`All ${view.asked.count} questions`}
              </Link>
            ) : null}
          </section>
        ) : null}
        {view.canEdit && view.better?.cards.length ? (
          <BetterCard
            card={view.better.cards[0]}
            count={view.better.count}
            onDone={set}
            onChanged={read}
          />
        ) : null}
        {view.canEdit ? (
          <ul className={styles.ways}>
            {view.practice ? (
              <li>
                <Link
                  data-sx-feature="ai_training_hub_practice"
                  href={`${HUB}/practice`}
                  onClick={comesFromHub}
                >
                  <MessagesSquare
                    size={21}
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                  <strong>Training chat</strong>
                  <span className={styles.score}>
                    {`${view.practice.can} of ${view.practice.of}`}
                  </span>
                  <ChevronRight size={20} aria-hidden="true" />
                </Link>
              </li>
            ) : null}
            {ROWS.map(({ word, href, Icon }) => (
              <li key={word}>
                <Link
                  data-sx-feature="ai_training_hub_row"
                  href={href}
                  onClick={
                    /\/(details|uses)$/.test(href) ? undefined : comesFromHub
                  }
                >
                  <Icon size={21} strokeWidth={2} aria-hidden="true" />
                  <strong>{word}</strong>
                  <ChevronRight size={20} aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
