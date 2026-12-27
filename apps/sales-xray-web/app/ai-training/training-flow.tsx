"use client";

/**
 * The company teaches its AI: one customer question after another on a paper
 * card, over a reception desk whose eight places light up with the answers.
 * What the company told us before is only confirmed, never asked again.
 *
 * Every answer is saved at once, so any device goes on at the same place, and
 * "Later" is always there. The AI answers nobody before the owner lets it.
 */
import { useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type RefObject,
} from "react";

import { useWorkspaceAccess } from "../workspace-access";
import { haptic } from "../ui/haptics";
import { saveThing } from "../chats/things-client";
import { LeadsError } from "../leads/leads-client";
import {
  readTrades,
  saveAnswer,
  type Question,
  type Trades,
} from "../welcome/company/company-client";
import {
  ClosestScreen,
  SellsScreen,
  Waiting,
} from "../welcome/company/company-screens";
import { AnswerParts, type Said } from "./answer-parts";
import {
  cardOf,
  PLACES,
  readWebsite,
  saveCard,
  saveFact,
  saveMode,
  saveTrial,
  type CardId,
  type CardValue,
  type Fact,
  type PlaceId,
  type PriceLine,
  type Source,
  type TrainingView,
} from "./client";
import type { DeskHandle } from "./desk/desk";
import { QuestionCard } from "./question-card";
import {
  HoursScreen,
  NextScreen,
  OffersScreen,
  PlaceScreen,
  ownWords,
  PricePad,
  PriceWays,
} from "./screens/cards";
import { ReadyScreen } from "./screens/ready";
import { KnowsScreen, NewScreen } from "./screens/start";
import { ThingsScreen } from "./screens/things";
import { TrialScreen } from "./screens/trial";
import { useTraining } from "./store";
import { deskOf, Frame, NotYours, type Refusal } from "./training-frame";
import {
  cardFor,
  firstStep,
  foundCards,
  hourWords,
  missingAfter,
  nextFact,
  spanWords,
  type Step,
} from "./words";
import { carriedAsk, carry, depthOf, HUB, leaveFor, markWay } from "./way";

const HOME = "/dashboard";

/** Where the flow stands, kept on the history entry: Back is one step. */
type At = Readonly<{
  step: Step;
  /** The question asked, under "facts". */
  question?: string;
  /** The product whose price is typed, and the prices typed before it. */
  pad?: number;
  lines?: readonly PriceLine[];
  /** Everything it knows, opened from the hub. */
  all?: boolean;
  /** Opened to change one answer: it goes back where it came from. */
  back?: Step;
  /** What was tried: it is asked again once this answer is changed. */
  tried?: string;
}>;
type Place = { sxTrain?: At } | null;
const placeOf = () => window.history.state as Place;

const ASKS: Partial<Record<Step, string>> = {
  sells: "What do you do?",
  price: "How much is it?",
  hours: "When are you open?",
  place: "Where are you?",
};
/** The card turns and stands, then it flies to its place on the desk. */
const STANDS_MS = 760;
const FLIES_MS = 420;
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const still = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
export const reasonOf = (error: unknown) =>
  error instanceof Error && error.message
    ? error.message
    : "Try again in a moment.";

/** An answer on its way to its place: the desk lights it when it lands. */
type Flight = Readonly<{
  words: string;
  before: TrainingView;
  /** How high the words stood: the desk doesn't drop while the taps leave. */
  room: number;
  end: () => void;
}>;

export function useFlight(card: RefObject<HTMLDivElement | null>) {
  const desk = useRef<DeskHandle>(null);
  const [flight, setFlight] = useState<Flight | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const fly = useCallback(
    (words: string, before: TrainingView, place: PlaceId, then: () => void) => {
      haptic("success");
      if (still() || !card.current) return then();
      const end = () => {
        window.clearTimeout(timer.current);
        setFlight(null);
        then();
      };
      const room =
        card.current.closest<HTMLElement>("[data-words]")?.offsetHeight ?? 0;
      setFlight({ words, before, room, end });
      timer.current = window.setTimeout(() => {
        const paper = card.current;
        const from = paper?.getBoundingClientRect();
        const to = desk.current?.cell(PLACES.indexOf(place));
        if (paper?.animate && from?.width && to)
          paper.animate(
            [
              { transform: "none", opacity: 1 },
              { opacity: 1, offset: 0.7 },
              {
                transform: `translate(${to.x - from.x - from.width / 2}px, ${to.y - from.y - from.height / 2}px) scale(${to.width / from.width})`,
                opacity: 0,
              },
            ],
            { duration: FLIES_MS, easing: EASE, fill: "forwards" },
          );
        timer.current = window.setTimeout(end, FLIES_MS);
      }, STANDS_MS);
    },
    [card],
  );
  return { desk, flight, fly };
}

export function TrainingFlow() {
  const { view, failed, denied, retry, set, read } = useTraining();
  const context = useWorkspaceAccess()?.context ?? null;
  const router = useRouter();
  const params = useSearchParams();
  const asked = params?.get("card") ?? null;
  const askedAbout = params?.get("question") ?? null;
  const cameFrom = params?.get("from") ?? null;
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<At | null>(null);
  const [taken, setTaken] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [tip, setTip] = useState<number | null>(null);
  const [passed, setPassed] = useState<readonly string[]>([]);
  const [said, setSaid] = useState<Said | null>(null);
  const [again, setAgain] = useState<string | null>(null);
  const [yes, setYes] = useState<readonly string[]>([]);
  const [trades, setTrades] = useState<Trades | null>(null);
  const { desk, flight, fly } = useFlight(card);
  const busy = taken !== null || flight !== null;
  const head = { titleId, heading };

  /* ---------- Moving ---------- */
  // The first question, once it is known what is known already.
  if (view && !at) {
    const stood =
      typeof window === "undefined" ? undefined : placeOf()?.sxTrain;
    setAt(stood ?? opening(view, asked, askedAbout, cameFrom));
  }
  /** What stands on the screen, also for an answer that comes back late. */
  const here = useRef<At | null>(null);
  const landing = useRef<(() => void) | undefined>(undefined);
  const leaving = useRef(false);
  useEffect(() => markWay(), []);
  useEffect(() => {
    here.current = at;
    landing.current = flight?.end;
  });
  useEffect(() => {
    if (at && !placeOf()?.sxTrain)
      window.history.replaceState({ ...placeOf(), sxTrain: at }, "");
  }, [at]);
  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const stood = (event.state as Place)?.sxTrain;
      if (!stood || leaving.current) return;
      // Back while an answer is on its way: it is kept, and Back is Back.
      here.current = stood;
      landing.current?.();
      setRefusal(null);
      setSaid(null);
      setAgain(null);
      setAt(stood);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const go = (next: At, ask: string | null = null) => {
    window.history.pushState(
      { ...placeOf(), sxTrain: next, sxTrainDepth: depthOf() + 1 },
      "",
    );
    setRefusal(null);
    setSaid(null);
    setAgain(ask);
    setAt(next);
  };
  const leave = (href: string) => {
    leaving.current = true;
    leaveFor(href, (to) => router.replace(to));
  };
  const back = () => {
    if (busy) return;
    if (depthOf() > 0) window.history.back();
    else leave(HUB);
  };

  /** What is asked after this one. */
  function follow(now: TrainingView, from: At, left = passed) {
    if (from.back) {
      const to = from.back;
      return go(
        { step: to, ...(to === "knows" ? { all: from.all } : {}) },
        to === "trial" ? (from.tried ?? null) : null,
      );
    }
    const step = from.step;
    if (step === "facts") {
      const fact = nextFact(now, left);
      if (fact) return go({ step, question: fact.question });
    }
    const place = PLACES.find((each) => each === step) ?? null;
    enter(now, missingAfter(now, place), left);
  }
  function enter(now: TrainingView, step: Step, left = passed) {
    if (step !== "facts") return go({ step });
    const fact = nextFact(now, left);
    if (fact) go({ step, question: fact.question });
    else enter(now, missingAfter(now, "facts"), left);
  }
  /** After the website or the trade: what was found first, in one list. */
  function begin(now: TrainingView) {
    const step = firstStep(now);
    enter(
      now,
      step === "new" ? (now.trade ? missingAfter(now, null) : "trade") : step,
    );
  }

  /* ---------- Answering ---------- */
  async function refused(error: unknown) {
    haptic("error");
    setRefusal({ message: reasonOf(error) });
    // Changed on another phone: what stands on this screen is old.
    if (error instanceof LeadsError && error.status === 409) await read();
  }

  async function answer(
    act: () => Promise<TrainingView>,
    mark: string,
    words: string,
    place: PlaceId,
  ) {
    if (busy || !view || !at) return;
    setRefusal(null);
    setTaken(mark);
    try {
      const next = await act();
      setTaken(null);
      // He went back meanwhile: the answer is kept and he stays where he is.
      if (here.current !== at) return set(next);
      fly(words, view, place, () => {
        set(next);
        if (here.current === at) follow(next, at);
      });
    } catch (error) {
      await refused(error);
      setTaken(null);
    }
  }
  const keepCard =
    (id: CardId) =>
    (value: CardValue, words: string, source: Source = "typed") => {
      const now = view && cardOf(view, id);
      const same =
        now?.found && JSON.stringify(now.found.value) === JSON.stringify(value);
      void answer(
        () =>
          saveCard(id, {
            value,
            source: same ? "found" : source,
            ref: same ? now.found?.ref : null,
            seen: now?.mark ?? null,
          }),
        id === "next" ? (value.step ?? id) : id,
        words,
        id,
      );
    };
  const keepFact = (fact: Fact, kept: Said | null) =>
    void answer(
      () =>
        saveFact({
          question: fact.question,
          answer: kept?.words ?? null,
          person: kept === null,
          source: kept?.source ?? "typed",
          ref: kept?.source === "found" ? fact.found?.ref : null,
          seen: fact.answer,
        }),
      kept?.words ?? "person",
      kept?.words ?? "A person tells this",
      "facts",
    );

  /** What the company sells is one answer for the whole app. */
  const needsTrades = at?.step === "trade" || at?.step === "closest";
  const [tradesFailed, setTradesFailed] = useState(false);
  const [tradesRead, setTradesRead] = useState(0);
  useEffect(() => {
    if (!needsTrades || trades) return;
    const controller = new AbortController();
    readTrades(controller.signal)
      .then(setTrades)
      .catch(() => {
        if (!controller.signal.aborted) setTradesFailed(true);
      });
    return () => controller.abort();
  }, [needsTrades, trades, tradesRead]);
  async function trade(
    question: Question,
    body: Readonly<Record<string, unknown>>,
    mark: string,
  ) {
    if (busy) return;
    setRefusal(null);
    setTaken(mark);
    try {
      const company = await saveAnswer(question, body, context);
      const now = await read();
      if (question === "sells" && company.steps.includes("closest"))
        go({ step: "closest" });
      else if (now) begin(now);
    } catch (error) {
      await refused(error);
    }
    setTaken(null);
  }

  async function website(address: string | null) {
    if (busy || !view) return;
    setTaken("website");
    setRefusal(null);
    try {
      const next = await readWebsite(address);
      set(next);
      begin(next);
      if (!next.website.read)
        setRefusal({
          message: "We could not read it. Tap your answers.",
          saved: true,
        });
    } catch (error) {
      await refused(error);
    }
    setTaken(null);
  }

  /** "All correct": each place lights with the server's yes. */
  async function allCorrect() {
    if (busy || !view) return;
    setTaken("all");
    setRefusal(null);
    let now = view;
    try {
      for (const found of foundCards(view)) {
        now = await saveCard(found.id, {
          value: { keep: true },
          source: "found",
          ref: found.found?.ref,
          seen: found.mark,
        });
        set(now);
        setYes((all) => [...all, found.id]);
        haptic("tap");
      }
      const site = now.things.find((thing) => thing.id === "website");
      if (site && !site.ready && typeof site.found?.value === "string") {
        // Not taken: it stays grey among the things to send, nothing is lost.
        await saveThing("website", { link: site.found.value }).catch(
          () => undefined,
        );
        now = (await read()) ?? now;
      }
      haptic("success");
      enter(now, missingAfter(now, null));
    } catch (error) {
      await refused(error);
    }
    setTaken(null);
    setYes([]);
  }

  async function settle(act: () => Promise<TrainingView>, mark: string) {
    if (busy) return null;
    setTaken(mark);
    setRefusal(null);
    let next: TrainingView | null = null;
    try {
      next = await act();
      haptic("success");
      set(next);
    } catch (error) {
      await refused(error);
    }
    setTaken(null);
    return next;
  }

  /* ---------- What stands here ---------- */
  const step = at?.step ?? null;
  const shown = view ? (flight?.before ?? view) : null;
  const screen = at
    ? [at.step, at.question ?? at.pad ?? ""]
        .filter((part) => part !== "")
        .join(":")
    : "wait";
  const question = (ask: string, small?: string | null) => (
    <QuestionCard
      ref={card}
      {...head}
      ask={ask}
      answer={flight?.words ?? said?.words ?? null}
      small={flight || said ? null : small}
      tip={tip}
    />
  );
  function body() {
    if (denied || view?.canEdit === false) return <NotYours {...head} />;
    if (!view || !at || (needsTrades && !trades))
      return (
        <Waiting
          {...head}
          failed={failed || tradesFailed}
          onRetry={() => {
            if (!view) return retry();
            setTradesFailed(false);
            setTradesRead((count) => count + 1);
          }}
        />
      );
    const change = (place: PlaceId, question?: string) =>
      go({ step: place, question, back: "knows", all: at.all ?? false });
    switch (at.step) {
      case "new":
        return (
          <NewScreen
            {...head}
            busy={busy}
            onRead={(address) => void website(address)}
            onNone={() => enter(view, view.trade ? "sells" : "trade")}
          />
        );
      case "trade":
        return (
          <SellsScreen
            {...head}
            trades={trades!}
            chosen={null}
            taken={taken}
            talk={null}
            onPick={(id, words) =>
              void trade(
                "sells",
                words ? { trade: id, words } : { trade: id },
                `trade:${id}`,
              )
            }
          />
        );
      case "closest":
        return (
          <ClosestScreen
            {...head}
            branches={
              trades!.trades.find((each) => each.id === view.trade?.id)
                ?.branches ?? []
            }
            chosen={null}
            taken={taken}
            onPick={(id) =>
              void trade(
                "closest",
                { branch: id, trade: view.trade?.id },
                `branch:${id}`,
              )
            }
          />
        );
      case "knows":
        return (
          <KnowsScreen
            {...head}
            view={view}
            all={at.all ?? false}
            lit={yes}
            busy={busy}
            onChange={change}
            onDone={() => (at.all ? leave(HUB) : void allCorrect())}
          />
        );
      case "facts": {
        const fact =
          view.facts.find((each) => each.question === at.question) ??
          ({
            question: at.question ?? "",
            state: "open",
            answer: null,
            taps: [],
            found: null,
          } satisfies Fact);
        const known: Said | null = fact.answer
          ? { words: fact.answer, source: "typed" }
          : fact.found
            ? { words: fact.found.words, source: "found" }
            : null;
        return (
          <>
            {question(fact.question, known?.words)}
            {flight ? null : (
              <AnswerParts
                key={fact.question}
                taps={fact.taps}
                said={said}
                onSaid={setSaid}
                known={known}
                busy={busy}
                saving={taken}
                pass="Skip"
                onPass={() => {
                  const left = [...passed, fact.question];
                  setPassed(left);
                  follow(view, at, left);
                }}
                onKeep={(kept) => keepFact(fact, kept)}
                onPerson={() => keepFact(fact, null)}
              />
            )}
          </>
        );
      }
      case "things":
        return (
          <ThingsScreen
            {...head}
            view={view}
            word="Next"
            busy={busy}
            onCard={(place) => go({ step: place, back: "things" })}
            onSaved={async () => {
              await read();
              haptic("success");
            }}
            onRefused={(error) => void refused(error)}
            onNext={() => follow(view, at)}
          />
        );
      case "trial":
        return (
          <TrialScreen
            {...head}
            view={view}
            first={again}
            busy={busy}
            onGood={() =>
              void settle(saveTrial, "trial").then(
                (next) => next && follow(next, at),
              )
            }
            onChange={(words) => {
              const to = cardFor(words, view);
              go({
                step: to.place,
                question: to.question,
                back: "trial",
                tried: words,
              });
            }}
            onNext={() => go({ step: "ready" })}
          />
        );
      case "ready":
        return (
          <ReadyScreen
            {...head}
            view={view}
            busy={busy}
            taken={taken}
            onMode={(mode) =>
              void settle(() => saveMode(mode), mode).then((next) => {
                if (next && mode === "suggest") leave(HUB);
              })
            }
            onGo={() => {
              setPassed([]);
              enter(view, missingAfter(view, null), []);
            }}
            onHome={() => leave(HOME)}
          />
        );
    }
    const id = at.step;
    const one = cardOf(view, id);
    if (!one) return null;
    const parts = { card: one, busy, save: keepCard(id) };
    // The answer stands on the card alone while it goes to its place.
    if (flight && id !== "next") return question(ASKS[id] ?? "");
    switch (id) {
      case "sells":
        return <OffersScreen {...parts} question={question(ASKS.sells!)} />;
      case "price":
        if (at.pad === undefined)
          return (
            <PriceWays
              {...parts}
              question={question(ASKS.price!)}
              onPad={() => go({ ...at, pad: 0, lines: [] })}
            />
          );
        const lines = at.lines ?? [];
        return (
          <PricePad
            key={at.pad}
            {...head}
            card={one}
            at={at.pad}
            said={lines}
            busy={busy}
            onSaid={(line, name) => {
              const told = [
                ...lines.filter((each) => each.name !== name),
                ...(line ? [line] : []),
              ];
              const pads = one.choices?.products?.length ?? 0;
              if (at.pad! + 1 < Math.min(pads, 3))
                go({ ...at, pad: at.pad! + 1, lines: told });
              else if (told.length)
                keepCard("price")(
                  { tell: true, from: false, lines: told },
                  spanWords(told),
                );
              else go({ ...at, pad: undefined, lines: undefined });
            }}
          />
        );
      case "hours":
        return (
          <HoursScreen
            {...parts}
            question={question(ASKS.hours!, ownWords(one))}
            wordsOf={hourWords}
          />
        );
      case "place":
        return <PlaceScreen {...parts} question={question(ASKS.place!)} />;
      case "next":
        return <NextScreen {...head} {...parts} taken={taken} />;
    }
  }

  const place = PLACES.find((each) => each === step) ?? null;
  const people =
    step === "ready"
      ? 5
      : place && place !== "things" && place !== "next"
        ? 1
        : 0;
  return (
    <Frame
      view={shown}
      desk={deskOf(shown, {
        at: place,
        people,
        // It is awake while it learns; in the hub only while it answers.
        lamp: step !== null && step !== "new" && step !== "trade",
        look: step === "new" || step === "ready" ? "wide" : "desk",
      })}
      deskRef={desk}
      onCustomer={setTip}
      screen={screen}
      titleId={titleId}
      busy={busy}
      refusal={refusal}
      onBack={step === "ready" && view?.mode === "auto" ? null : back}
      side={
        step === "ready"
          ? { word: "Home", onTap: () => leave(HOME) }
          : { word: "Later", onTap: () => leave(HUB) }
      }
      onTap={flight?.end}
      room={flight?.room}
    >
      {body()}
    </Frame>
  );
}

/** The first screen of a visit: the one the address asks for, or the next one
 *  this company needs. */
function opening(
  view: TrainingView,
  asked: string | null,
  about: string | null,
  from: string | null,
): At {
  if (asked === "knows") return { step: "knows", all: true };
  const back: Pick<At, "back" | "tried"> =
    from === "things"
      ? { back: from }
      : from === "trial"
        ? { back: from, tried: carriedAsk() ?? undefined }
        : {};
  carry(null);
  const place = PLACES.find((each) => each === asked);
  const step = asked === "ready" ? "ready" : (place ?? firstStep(view));
  if (step !== "facts") return { step, ...back };
  if (about) return { step, question: about, ...back };
  const fact = nextFact(view) ?? view.facts[0];
  return fact ? { step, question: fact.question } : { step: "ready" };
}
