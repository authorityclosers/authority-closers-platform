"use client";

/**
 * What a new company answers right after its name: what it sells, which kind
 * is closest, what one sale is worth. Its lead stages come from that. One
 * table model stands on top of every question and grows with each answer.
 *
 * Every answer is saved at once and the server says what comes next, so
 * another device goes on at the same question. "Later" is always there, and
 * leaving everything for later leaves the product as it is.
 *
 * The same flow opens from Home for a company that is here already; its own
 * stages stay unless it says otherwise.
 */

import { AlertCircle, ChevronLeft } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";

import { newCallHref } from "../../new-call-navigation";
import { notify } from "../../notice-center";
import { haptic } from "../../ui/haptics";
import { oneGreen } from "../../ui/one/one";
import { DoorBrand } from "../../door/door";
import { ModelWorld } from "../model/model-world";
import type { Stage as ModelStage } from "../model/trades";
import { stoneOf } from "../model/view";
import {
  CompanyError,
  keepStages,
  onThePath,
  readCompany,
  readTrades,
  saveAnswer,
  seenStages,
  stepAfter,
  stepBefore,
  takeStages,
  type CompanyProfile,
  type CompanyStep,
  type Question,
  type Sender,
  type Trades,
} from "./company-client";
import { TestMark } from "../start/test-mark";
import styles from "./company-flow.module.css";
import {
  ClosestScreen,
  NameScreen,
  ReadyScreen,
  SellsScreen,
  Waiting,
} from "./company-screens";
import { PathScreen } from "./path-screen";
import { worldOf } from "./grounds";
import { boardWords, emptyPrice, priceOf, type Price } from "./price";
import { PriceScreen } from "./price-screen";
import { TalkButton, talkOn } from "./talk";

export type Screen = "name" | CompanyStep;

/** Where each question stands: "2 of 4". The kind of business has two pages. */
const COUNT: Readonly<Partial<Record<Screen, number>>> = {
  name: 1,
  sells: 2,
  closest: 2,
  usual_sale: 3,
  path: 4,
};

const GROWN: Readonly<Record<CompanyStep, ModelStage>> = {
  sells: "chosen",
  closest: "chosen",
  usual_sale: "price",
  path: "path",
  ready: "ready",
};

/** The model's own height in a box: drawn whole, 360 to 310. */
const drawn = (width: number, height: number) =>
  Math.min(height, (width * 310) / 360);

/** Every question leaves the model another room. It goes over to its new size
 *  instead of standing there at once. */
function useGliding(shown: string) {
  const box = useRef<HTMLDivElement>(null);
  const was = useRef<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const before = was.current;
    const now = { width: element.offsetWidth, height: element.offsetHeight };
    was.current = now;
    if (
      !before?.height ||
      !now.height ||
      before.height === now.height ||
      before.width !== now.width ||
      !element.animate ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const size =
      drawn(before.width, before.height) / drawn(now.width, now.height);
    element.animate(
      [
        {
          transform: `translateY(${(before.height - now.height) / 2}px) scale(${size})`,
        },
        { transform: "none" },
      ],
      { duration: 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  }, [shown]);
  return box;
}

type Place = { sxCompany?: unknown; sxCompanyDepth?: unknown } | null;
const placeOf = () => window.history.state as Place;
const depthOf = (place: Place) =>
  typeof place?.sxCompanyDepth === "number" ? place.sxCompanyDepth : 0;

/** The question of the company's name, asked before the company exists. */
export type Naming = Readonly<{
  value: string;
  error: string;
  busy: boolean;
  /** The company was made: its name can't change here any more. */
  made: boolean;
  /** The set-up begins here: there is no page to go back to. */
  first: boolean;
  /** The name itself is what's wrong, not the connection. */
  wrong: boolean;
  /** Another company, made to try things out: marked as a test from the start. */
  test?: Readonly<{ on: boolean; onChange: (on: boolean) => void }> | null;
  /** No business: their own calls only. */
  solo: Readonly<{ opening: boolean; onPick: () => void }> | null;
  onChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}>;

export type CompanyFlowProps = Readonly<{
  /** Set while the name is asked; the questions follow once it is null. */
  naming: Naming | null;
  /** The company's name, for the model and the last screen. */
  name: string;
  /** Who answers, and for which company. */
  sender?: Sender | null;
  /** Opened from Home by a company that is here already. */
  fromHome?: boolean;
  /** The last part of a new company's way (start/): its count, not "2 of 3". */
  part?: string;
  /** A company made to try things out: said beside the count. */
  test?: boolean;
  /** Leaves the flow: finished, or for later. */
  onLeave: (mark: "done" | "skipped", href: string) => void;
  /** The first question's Back in a sign-up: the name again. */
  onName?: () => void;
  onScreen?: (screen: Screen, profile: CompanyProfile | null) => void;
  /** The stages are in place or stay: what the company sells is known. */
  onSet?: (profile: CompanyProfile) => void;
}>;

export const HOME = "/dashboard";
export const ADD_LEAD = "/leads#add=lead";
const INVITE = "/settings/team?invite=1";

export function CompanyFlow({
  naming,
  name,
  sender = null,
  fromHome = false,
  part,
  test = false,
  onLeave,
  onName,
  onScreen,
  onSet,
}: CompanyFlowProps) {
  const [trades, setTrades] = useState<Trades | null>(null);
  const [profile, setProfile] = useState<CompanyProfile | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [asked, setAt] = useState<CompanyStep>("sells");
  // The answer that was tapped, while it is saved: the model grows with it.
  const [taken, setTaken] = useState<string | null>(null);
  const [typed, setTyped] = useState<{ ask: string; price: Price } | null>(
    null,
  );
  const [count, setCount] = useState<{ ask: string; count: string } | null>(
    null,
  );
  /** Which stages stand on the screen when the company has its own. */
  const [seen, setSeen] = useState<"mine" | "new">("mine");
  /** Why the last tap was not saved, on the question it was tapped on. */
  const [refusal, setRefusal] = useState<{
    on: CompanyStep;
    message: string;
  } | null>(null);
  const busy = taken !== null;
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const asking = naming === null;
  // An answer can take a question away: then the next one stands here.
  const at =
    profile && asked !== "ready" && !profile.steps.includes(asked)
      ? profile.next
      : asked;
  const screen: Screen = naming ? "name" : at;

  /* ---------- Reading ---------- */
  useEffect(() => {
    if (!asking) return;
    const controller = new AbortController();
    Promise.all([readTrades(controller.signal), readCompany(controller.signal)])
      .then(([list, found]) => {
        if (controller.signal.aborted) return;
        setTrades(list);
        setProfile(found);
        const place = placeOf();
        const stood = found.steps.find((step) => step === place?.sxCompany);
        // What was left for later is what the card on Home asks again.
        const first =
          stood ?? (fromHome && !found.trade ? "sells" : found.next);
        setAt(first);
        window.history.replaceState({ ...place, sxCompany: first }, "");
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        // Someone who may not answer for this company has nothing to do here.
        if (fromHome && error instanceof CompanyError && error.status === 403)
          onLeave("done", HOME);
        else setFailed(true);
      });
    return () => controller.abort();
    // onLeave is a new function on every draw of the page around it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asking, attempt, fromHome]);

  /* ---------- Moving ---------- */
  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const step = (event.state as Place)?.sxCompany;
      if (typeof step === "string") setAt(step as CompanyStep);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const go = useCallback((next: CompanyStep) => {
    const place = placeOf();
    window.history.pushState(
      { ...place, sxCompany: next, sxCompanyDepth: depthOf(place) + 1 },
      "",
    );
    setAt(next);
  }, []);

  /** Back to the question before, also where this visit began half way. */
  function back() {
    if (busy) return;
    if (naming || depthOf(placeOf()) > 0) return window.history.back();
    const before = profile && stepBefore(profile, at);
    if (before) {
      window.history.replaceState({ ...placeOf(), sxCompany: before }, "");
      setAt(before);
    } else if (onName) onName();
    else onLeave("skipped", HOME);
  }

  // A new question takes the focus and stands at its top.
  const shown = `${screen}${profile ? "" : "-wait"}`;
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    window.scrollTo?.(0, 0);
  }, [shown]);
  const box = useGliding(shown);
  const tell = useRef(onScreen);
  useEffect(() => {
    tell.current = onScreen;
  });
  useEffect(() => {
    if (naming || profile) tell.current?.(screen, profile);
    // Once for each screen, not for each letter typed on it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);

  /* ---------- Answering ---------- */
  async function refused(error: unknown) {
    haptic("error");
    const message =
      error instanceof CompanyError ? error.message : "Try again in a moment.";
    const over = document.querySelector("dialog[open]");
    let on = at;
    // Changed on another phone: what stands on this screen is old.
    if (error instanceof CompanyError && error.status === 409) {
      const now = await readCompany().catch(() => null);
      if (now) {
        setProfile(now);
        if (!now.steps.includes(at)) on = now.next;
      }
    }
    // Over an open sheet it is the app's own notice; else it stands right
    // above the question and covers none of its taps.
    if (over)
      notify({
        id: "welcome-setup",
        tone: "error",
        title: "Not saved",
        message,
      });
    else setRefusal({ on, message });
  }

  /** One answer; the next question opens with the server's yes. */
  async function answer(
    question: Question,
    body: Readonly<Record<string, unknown>>,
    mark: string,
  ) {
    if (busy || !profile) return;
    setRefusal(null);
    setTaken(mark);
    try {
      const next = await saveAnswer(question, body, sender);
      setProfile(next);
      go(stepAfter(next, question));
    } catch (error) {
      await refused(error);
    }
    setTaken(null);
  }

  async function later() {
    if (busy) return;
    if (naming || !profile || at === "path" || at === "ready")
      return onLeave("skipped", HOME);
    const question = at;
    setRefusal(null);
    setTaken("later");
    let next = profile;
    try {
      next = await saveAnswer(question, { later: true }, sender);
      setProfile(next);
    } catch {
      // It was only for later: nobody is held here by a weak connection.
    }
    setTaken(null);
    if (fromHome && question === "sells") onLeave("skipped", HOME);
    else go(stepAfter(next, question));
  }

  /** A change to the path: it stays on this screen. */
  async function change(
    question: "good_call" | "path",
    body: Readonly<Record<string, unknown>>,
  ): Promise<boolean> {
    if (busy || !profile?.path) return false;
    setRefusal(null);
    setTaken(question);
    try {
      const stages = seenStages(profile.path);
      setProfile(await saveAnswer(question, { ...body, stages }, sender));
      haptic("tap");
      return true;
    } catch (error) {
      await refused(error);
      return false;
    } finally {
      setTaken(null);
    }
  }

  async function settle(choice: "use" | "keep") {
    if (busy || !profile?.path) return;
    setRefusal(null);
    setTaken(choice);
    try {
      const next =
        choice === "keep"
          ? await keepStages(sender)
          : await takeStages(profile.path, sender);
      haptic("success");
      setProfile(next);
      onSet?.(next);
      go("ready");
    } catch (error) {
      await refused(error);
    }
    setTaken(null);
  }

  /** Answers that were said and tapped, in the order they were proposed. */
  async function said(
    answers: readonly {
      question: Question;
      body: Readonly<Record<string, unknown>>;
    }[],
  ): Promise<boolean> {
    if (busy || !profile || !answers.length) return false;
    setRefusal(null);
    setTaken("talk");
    let next = profile;
    let last: Question | null = null;
    try {
      for (const { question, body } of answers) {
        next = await saveAnswer(question, { ...body, source: "talk" }, sender);
        last = question;
      }
    } catch (error) {
      await refused(error);
    }
    setTaken(null);
    if (!last) return false;
    setProfile(next);
    go(next.next);
    return true;
  }

  /* ---------- The model ---------- */
  const company = profile?.company || name;
  const answered = profile?.answers.usual_sale;
  const ask = profile?.sale.ask ?? "";
  const price: Price =
    typed?.ask === ask
      ? typed.price
      : answered?.low
        ? priceOf(answered.low, answered.high)
        : emptyPrice(profile?.sale.unit ?? null);
  const counts = profile?.sale.counts ?? ["once"];
  const picked =
    counts.find((each) => count?.ask === ask && each === count.count) ??
    counts.find((each) => each === answered?.count) ??
    counts[0];
  const tapped =
    screen === "sells" && taken?.startsWith("trade:")
      ? trades?.trades.find((trade) => `trade:${trade.id}` === taken)
      : undefined;
  const trade = tapped ?? profile?.trade ?? null;
  const begun = trade !== null || (asking && screen !== "sells");
  const path = profile?.path ?? null;
  // Only what stays can stand there: with leads there is no other list.
  const list = path?.mine
    ? path.choices.includes("use") && seen === "new"
      ? path.stages
      : path.mine
    : (path?.stages ?? []);
  const steps = onThePath(list);
  const good = steps.findIndex((stage) => stage.good_call);
  const plate =
    screen === "usual_sale" || (answered && answered.state !== "later")
      ? boardWords(price, picked)
      : "";

  const loading = asking && (!profile || !trades);
  // A company that is here already has its name.
  const place = COUNT[screen];
  const grown: ModelStage =
    screen === "name" || loading || !begun ? "nothing" : GROWN[at];

  return (
    <main
      {...oneGreen(styles.page)}
      data-screen={screen}
      aria-labelledby={titleId}
      aria-busy={loading && !failed}
    >
      <div className={styles.table}>
        <span
          className={styles.haze}
          data-full={screen === "path" || screen === "ready" ? "" : undefined}
          aria-hidden="true"
        />
        <div ref={box} className={styles.room}>
          <ModelWorld
            className={styles.model}
            world={begun ? worldOf(trade?.scene) : null}
            stage={grown}
            name={company}
            price={plate}
            flag={good < 0 ? undefined : stoneOf(good, steps.length)}
          />
        </div>
        <div className={styles.bar}>
          {screen === "ready" || naming?.first ? (
            <DoorBrand markOnly />
          ) : (
            <button
              data-sx-feature="welcome_company_back"
              type="button"
              className={styles.back}
              aria-label="Back"
              disabled={busy}
              onClick={back}
            >
              <ChevronLeft size={26} aria-hidden="true" />
            </button>
          )}
          {place ? (
            <span className={styles.count}>
              {part ?? (fromHome ? `${place - 1} of 3` : `${place} of 4`)}
              {test ? <TestMark after /> : null}
            </span>
          ) : null}
          <button
            data-sx-feature="welcome_company_later"
            type="button"
            className={styles.later}
            disabled={busy}
            onClick={() =>
              screen === "ready" ? onLeave("done", HOME) : void later()
            }
          >
            {screen === "ready" ? "Home" : "Later"}
          </button>
        </div>
      </div>
      <div className={styles.words} key={shown}>
        <div className={styles.refusal} role="alert">
          {refusal && refusal.on === screen && !busy ? (
            <p>
              <AlertCircle size={18} strokeWidth={2.4} aria-hidden="true" />
              <span>
                <strong>Not saved.</strong> {refusal.message}
              </span>
            </p>
          ) : null}
        </div>
        {naming ? (
          <NameScreen naming={naming} titleId={titleId} heading={heading} />
        ) : !profile || !trades ? (
          <Waiting
            failed={failed}
            titleId={titleId}
            heading={heading}
            onRetry={() => {
              setFailed(false);
              setAttempt((value) => value + 1);
            }}
          />
        ) : screen === "sells" ? (
          <SellsScreen
            trades={trades}
            chosen={profile.answers.sells}
            taken={taken}
            titleId={titleId}
            heading={heading}
            onPick={(id, words) =>
              void answer(
                "sells",
                words ? { trade: id, words } : { trade: id },
                `trade:${id}`,
              )
            }
            talk={talkOn() ? <TalkButton busy={busy} onSaid={said} /> : null}
          />
        ) : screen === "closest" ? (
          <ClosestScreen
            branches={
              trades.trades.find((each) => each.id === profile.trade?.id)
                ?.branches ?? []
            }
            chosen={profile.answers.closest?.branch ?? null}
            taken={taken}
            titleId={titleId}
            heading={heading}
            onPick={(id) =>
              void answer(
                "closest",
                { branch: id, trade: profile.trade?.id },
                `branch:${id}`,
              )
            }
          />
        ) : screen === "usual_sale" ? (
          <PriceScreen
            ask={ask}
            price={price}
            counts={counts}
            count={picked}
            busy={busy}
            saving={taken === "price"}
            titleId={titleId}
            heading={heading}
            onPrice={(next) => setTyped({ ask, price: next })}
            onCount={(next) => setCount({ ask, count: next })}
            onDone={(body) =>
              void answer("usual_sale", { ...body, asked: ask }, "price")
            }
            talk={talkOn() ? <TalkButton busy={busy} onSaid={said} /> : null}
          />
        ) : screen === "path" && path ? (
          <PathScreen
            path={path}
            steps={steps}
            seen={seen}
            taken={taken}
            titleId={titleId}
            heading={heading}
            onSee={setSeen}
            onChange={change}
            onSettle={(choice) => void settle(choice)}
          />
        ) : (
          <ReadyScreen
            company={company}
            titleId={titleId}
            heading={heading}
            onGo={(where) =>
              onLeave(
                "done",
                where === "lead"
                  ? ADD_LEAD
                  : where === "seller"
                    ? INVITE
                    : newCallHref("/"),
              )
            }
          />
        )}
      </div>
    </main>
  );
}
