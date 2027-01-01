"use client";

/**
 * A company's first five steps: here, first lead, first call, first yes, first
 * sale. Full from the first minute, with one thing to press (owner, 26 Dec
 * 2026). When nothing else on Home has anything to say, the same steps stand
 * done and it brings back who waits.
 */
import {
  Building2,
  Check,
  IndianRupee,
  Phone,
  ThumbsUp,
  UserPlus,
  type LucideIcon,
} from "lucide-react";
import { useMemo, type ReactNode } from "react";

import { HeroCall } from "./hero-call";
import { closestOf, firstName, hasNumber } from "./hero-closest-rule";
import { freshOf } from "./hero-fresh-rule";
import type { Stairs } from "./hero-month-math";
import styles from "./hero-month.module.css";
import { PATH, pathOf, pathStairs, type PathKey } from "./hero-path-math";
import { OnStep, StairsScene, useDrawn } from "./hero-stairs";
import {
  heroAct,
  type HeroData,
  type HeroPicture,
  type HeroPictureProps,
} from "./hero-types";
import { displayName } from "../display-name";
import { weekSum } from "./hero-week-math";

const STEP: Record<PathKey, { word: string; icon: LucideIcon }> = {
  company: { word: "Company", icon: Building2 },
  lead: { word: "Lead", icon: UserPlus },
  call: { word: "Call", icon: Phone },
  yes: { word: "Yes", icon: ThumbsUp },
  sale: { word: "Sale", icon: IndianRupee },
};

const COUNT = new Intl.NumberFormat("en-IN");
const ADD = "/leads#add=lead";
const SHEET = "/leads?import=file";

export type PathWords = {
  head: string;
  more: string;
  /** What the button does: calls this lead, or goes there. */
  press: string;
  lead: HeroData["near"][number] | null;
  /** This lead has no number yet: the button asks for it. */
  ask?: HeroData["near"][number];
  href: string;
  /** The other way in. */
  second: { word: string; href: string } | null;
};

export function pathWords(data: HeroData): PathWords | null {
  const { company } = data;
  if (!company) return null;
  const { next, done } = pathOf(company);
  const now = new Date(data.now);
  const wait = (count: number) =>
    `${COUNT.format(count)} ${count === 1 ? "lead waits" : "leads wait"}`;
  const calls = (lead: HeroData["near"][number] | undefined) => {
    if (lead && !hasNumber(lead))
      return {
        press: "Add phone number",
        lead: null,
        ask: lead,
        href: "/leads",
        second: null,
      };
    const known = lead ?? null;
    const name = known && firstName(displayName(known.name));
    return {
      press: known ? (name ? `Call ${name}` : "Call") : "Open leads",
      lead: known,
      href: "/leads",
      second: null,
    };
  };
  const add = {
    press: "Add a lead",
    lead: null,
    href: ADD,
    second: { word: "Import a sheet", href: SHEET },
  };
  const step = `Step ${done + 1} of ${PATH.length}`;
  if (next === "lead") return { head: "Your first lead", more: step, ...add };
  if (next === "call")
    return {
      head: "The first call",
      more: data.waiting ? `${step}, ${wait(data.waiting)}` : step,
      ...calls(freshOf(data.near, 1)[0]),
    };
  if (next === "yes")
    return {
      head: "The first yes",
      more: step,
      ...calls(freshOf(data.near, 1)[0]),
    };
  if (next === "sale")
    return {
      head: "The first sale",
      more: step,
      ...calls(closestOf(data.near, now, 1)[0]),
    };
  // Every step is done and nothing else speaks: who waits, or nobody.
  if (!company.open)
    return { head: "Nobody waits", more: "Bring in the next ones", ...add };
  return {
    head: wait(company.open),
    more:
      company.week.length && !weekSum(company.week).calls
        ? "No call in 7 days"
        : "Call them again",
    ...calls(undefined),
  };
}

/** Steps with their words and one thing to press: a company's here, those of
 *  somebody without one in hero-own.tsx. */
export function StepsPicture({
  stairs,
  steps,
  done,
  head,
  more,
  stage,
  live,
  children,
}: {
  stairs: Stairs;
  steps: readonly { key: string; word: string; icon: LucideIcon }[];
  /** So many of them are. */
  done: number;
  head: string;
  more: string;
  stage: ReactNode;
  live: boolean;
  /** What to press. */
  children: ReactNode;
}) {
  const [box, drawn] = useDrawn(stairs);
  return (
    <div
      className={`${styles.month} ${styles.path}`}
      data-live={live ? "" : undefined}
    >
      <StairsScene box={box} drawn={drawn} stage={stage} />
      {drawn ? (
        <ol className={styles.steps} aria-label="First steps">
          {steps.map(({ key, word, icon: Icon }, index) => {
            const at = drawn.steps[index];
            const is = index < done;
            return at ? (
              <OnStep
                key={key}
                at={at}
                kind={is ? "won" : index === done ? "next" : "open"}
              >
                {is ? (
                  <Check strokeWidth={3} aria-hidden="true" />
                ) : (
                  <Icon strokeWidth={2.2} aria-hidden="true" />
                )}
                <span>{word}</span>
                <i>{is ? "done" : index === done ? "now" : "later"}</i>
              </OnStep>
            ) : null;
          })}
        </ol>
      ) : null}
      <header className={styles.head}>
        <strong>{head}</strong>
        <span>{more}</span>
      </header>
      <div className={styles.press}>{children}</div>
    </div>
  );
}

const STEPS = PATH.map((key) => ({ key, ...STEP[key] }));

function Picture({ data, active, onAct, stage, live }: HeroPictureProps) {
  const { company } = data;
  const path = useMemo(() => company && pathOf(company), [company]);
  const stairs = useMemo(() => path && pathStairs(path), [path]);
  const words = pathWords(data);
  if (!path || !stairs || !words) return null;
  const stop = active ? undefined : -1;
  const { lead, ask, second } = words;
  return (
    <StepsPicture
      stairs={stairs}
      steps={STEPS}
      done={path.done}
      head={words.head}
      more={words.more}
      stage={stage}
      live={live}
    >
      <HeroCall
        {...heroAct("path", lead ? "call" : "open")}
        phone={lead !== null}
        tabIndex={stop}
        onClick={() =>
          onAct(
            lead
              ? { kind: "call", lead }
              : ask
                ? { kind: "number", lead: ask }
                : { kind: "go", href: words.href },
          )
        }
      >
        {words.press}
      </HeroCall>
      {second ? (
        <button
          type="button"
          className={styles.second}
          tabIndex={stop}
          {...heroAct("path", "open")}
          onClick={() => onAct({ kind: "go", href: second.href })}
        >
          {second.word}
        </button>
      ) : null}
    </StepsPicture>
  );
}

export const pathPicture: HeroPicture = {
  key: "path",
  title: "First steps",
  // All of them done is said only where nobody else is there to call.
  has: ({ company, near, late }) =>
    company !== null &&
    (pathOf(company).next !== null || (!near.length && !late)),
  Picture,
  scene: () => import("./hero-path-scene"),
};
