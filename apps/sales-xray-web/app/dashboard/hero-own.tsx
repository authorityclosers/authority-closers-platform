"use client";

/**
 * The one picture on top of Home for somebody without a company: their first
 * call, its report and the next call as steps with one thing to press; from
 * the second report on, the calls of their last seven days.
 */
import { AudioLines, FileText, Repeat2 } from "lucide-react";

import { storyHref } from "../acquisition-client";
import { CALLS_PATH, NEW_ANALYSIS_PATH } from "../analysis-routes";
import { HeroCall } from "./hero-call";
import {
  OWN_STEPS,
  ownDone,
  ownStairs,
  ownWeek,
  type OwnCalls,
  type OwnStep,
} from "./hero-own-math";
import { StepsPicture } from "./hero-path";
import { heroAct, type HeroPicture, type HeroPictureProps } from "./hero-types";
import { WeekPicture } from "./hero-week";
import { weekSum } from "./hero-week-math";

const WORD: Record<
  OwnStep,
  Omit<Parameters<typeof StepsPicture>[0]["steps"][number], "key">
> = {
  call: { word: "Call", icon: AudioLines },
  report: { word: "Report", icon: FileText },
  next: { word: "Next call", icon: Repeat2 },
};
const STEPS = OWN_STEPS.map((key) => ({ key, ...WORD[key] }));

const UPLOAD = { press: "Upload a call", href: NEW_ANALYSIS_PATH };

export function ownWords(own: OwnCalls) {
  const done = ownDone(own);
  if (done === STEPS.length)
    return own.week
      ? { head: "No new calls", more: "in 7 days", ...UPLOAD }
      : {
          head: "Your next call",
          more: `${own.ready} reports ready`,
          ...UPLOAD,
        };
  const more = `Step ${done + 1} of ${STEPS.length}`;
  if (done === 1)
    return {
      head: own.making ? "Nearly ready" : "First report",
      more,
      press: "Open the call",
      href: own.newest ? storyHref(own.newest) : CALLS_PATH,
    };
  return { head: done ? "Your next call" : "Your first call", more, ...UPLOAD };
}

function Steps({ data, active, onAct, stage, live }: HeroPictureProps) {
  const own = data.own;
  const stairs = own && ownStairs(own);
  if (!own || !stairs) return null;
  const { head, more, press, href } = ownWords(own);
  return (
    <StepsPicture
      steps={STEPS}
      done={ownDone(own)}
      {...{ stairs, head, more, stage, live }}
    >
      <HeroCall
        {...heroAct("path", "open")}
        phone={false}
        tabIndex={active ? undefined : -1}
        onClick={() => onAct({ kind: "go", href })}
      >
        {press}
      </HeroCall>
    </StepsPicture>
  );
}

function Week({ data, active, onAct, stage, live }: HeroPictureProps) {
  const week = data.own && ownWeek(data.own);
  if (!week) return null;
  const { calls } = weekSum(week);
  return (
    <WeekPicture
      {...{ week, active, onAct, stage, live }}
      head={`${calls.toLocaleString("en-IN")} ${calls === 1 ? "call" : "calls"}`}
      more="analysed in 7 days"
      href={CALLS_PATH}
    />
  );
}

const scene = () => import("./hero-own-scene");

export const ownSteps: HeroPicture = {
  key: "path",
  title: "First steps",
  has: ({ own }) => Boolean(own && !ownWeek(own)),
  Picture: Steps,
  scene,
};

export const ownWeekPicture: HeroPicture = {
  key: "week",
  title: "This week",
  has: ({ own }) => Boolean(own && ownWeek(own)),
  Picture: Week,
  scene,
};
