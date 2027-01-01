"use client";

/**
 * Home for somebody without a company: the same page as a team's (hero-home.tsx)
 * with what is theirs. One picture on top (hero-own.tsx); under it, one thing at
 * a time (home-rail.tsx), their calls, what to practise, the last 30 days, and
 * making a company. Before the first call: a sample report and the company.
 */
import {
  AudioLines,
  Building2,
  ChevronRight,
  FileText,
  Target,
  TrendingUp,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";

import type { LibrarySubmission } from "../acquisition-client";
import { CALLS_PATH } from "../analysis-routes";
import { useGo } from "../calls/call-rows";
import { DidntLoad } from "../ui/didnt-load";
import { NEW_COMPANY_PATH } from "../welcome/setup-state";
import type { CallActivity, CallSummary } from "./dashboard-data";
import { callTime } from "./dashboard-visuals";
import { HeroDeck } from "./hero-deck";
import styles from "./hero-home.module.css";
import { ownSteps, ownWeekPicture } from "./hero-own";
import { ownCalls } from "./hero-own-math";
import type { HeroData } from "./hero-types";
import { HomeRail, usePlateCount } from "./home-rail";
import { SAMPLE_REPORT_HREF } from "./home-v2";
import { useOwnPractice } from "./own-practice";
import css from "./personal-home.module.css";
import { RecentCallsList } from "./recent-calls";
import { SetupStep } from "./setup-step";

const PICTURES = [ownSteps, ownWeekPicture];

/** A plate's name, and the page that holds all of it. */
const Head = ({
  id,
  title,
  all,
  href,
}: {
  id: string;
  title: string;
  all: string;
  href: string;
}) => (
  <div className={css.head}>
    <h2 id={id}>{title}</h2>
    <Link data-sx-feature="home_own_all" className={css.all} href={href}>
      {all}
      <ChevronRight size={18} strokeWidth={2.4} aria-hidden="true" />
    </Link>
  </div>
);

function Calls({
  calls,
  look,
  viewerId,
}: {
  calls: LibrarySubmission[];
  /** So many wait for a look. */
  look: number;
  viewerId: string | null;
}) {
  usePlateCount(look, true);
  return (
    <section className={css.own} aria-labelledby="own-calls">
      <Head id="own-calls" title="Your calls" all="See all" href={CALLS_PATH} />
      {look ? (
        <Link
          data-sx-feature="home_own_look"
          className={css.look}
          href={`${CALLS_PATH}?tab=review`}
        >
          <TriangleAlert size={18} strokeWidth={2.2} aria-hidden="true" />
          {look === 1 ? "1 call needs a look" : `${look} calls need a look`}
        </Link>
      ) : null}
      <RecentCallsList calls={calls} viewerId={viewerId} />
    </section>
  );
}

function Practice({ ready }: { ready: number }) {
  const practice = useOwnPractice(ready);
  if (practice === null)
    return (
      <section className={css.wait} aria-busy="true" aria-label="Practice" />
    );
  const focus = practice === "failed" ? null : practice.focus;
  return (
    <SetupStep
      label="Practice"
      sign={<Target strokeWidth={1.8} />}
      title={focus?.label ?? "Your practice"}
      note={
        focus?.todo ??
        (practice === "failed" ? undefined : "Comes from your next reports")
      }
      go={focus ? "Practise" : "Open"}
      href="/coaching"
      feature="home_own_practice"
    />
  );
}

/** The last 30 days beside the 30 before them. */
function Progress({ activity }: { activity: CallActivity }) {
  const seconds = activity.days.reduce(
    (sum, day) => sum + day.analysedSeconds,
    0,
  );
  return (
    <section className={css.own} aria-labelledby="own-progress">
      <Head
        id="own-progress"
        title="Last 30 days"
        all="Reports"
        href="/reports"
      />
      <dl className={css.figures}>
        {[
          ["Calls", activity.analysedLast30Days.toLocaleString("en-IN")],
          ["Talk time", callTime(seconds)],
          [
            "Calls before",
            activity.analysedPrevious30Days.toLocaleString("en-IN"),
          ],
        ].map(([name, figure]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{figure}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function PersonalHome({
  summary,
  activity,
  recent,
  viewerId,
  reading,
  onRetry,
}: {
  summary: CallSummary | null;
  activity: CallActivity | null;
  recent: LibrarySubmission[] | null;
  viewerId: string | null;
  /** Something is being read again. */
  reading: boolean;
  onRetry: () => void;
}) {
  const go = useGo();
  const [now] = useState(() => Date.now());
  const own = useMemo(
    () => ownCalls(summary, activity, recent),
    [summary, activity, recent],
  );
  const data = useMemo<HeroData>(
    () => ({
      now,
      side: "all",
      month: null,
      money: null,
      moneyKnown: false,
      near: [],
      waiting: 0,
      late: null,
      calls: null,
      company: null,
      own,
    }),
    [now, own],
  );
  if (!own)
    return (
      <div className={styles.home} data-home="">
        <DidntLoad
          what="Your calls"
          note="They are safe with us."
          busy={reading}
          onRetry={onRetry}
        />
      </div>
    );
  return (
    <div className={styles.home} data-home="" data-own-home="">
      <HeroDeck
        pictures={PICTURES.filter(({ has }) => has(data))}
        data={data}
        onAct={(act) => {
          if (act.kind === "go") go(act.href);
        }}
      />
      <HomeRail
        id="own"
        label="Yours"
        plates={[
          {
            key: "calls",
            name: "Calls",
            icon: AudioLines,
            body: recent?.length ? (
              <Calls
                calls={recent}
                look={summary?.needsAttention ?? 0}
                viewerId={viewerId}
              />
            ) : null,
          },
          {
            key: "practice",
            name: "Practice",
            icon: Target,
            body: own.ready ? <Practice ready={own.ready} /> : null,
          },
          {
            key: "progress",
            name: "Progress",
            icon: TrendingUp,
            body:
              activity &&
              activity.analysedLast30Days + activity.analysedPrevious30Days >
                0 ? (
                <Progress activity={activity} />
              ) : null,
          },
          {
            key: "sample",
            name: "Sample",
            icon: FileText,
            body: own.calls ? null : (
              <SetupStep
                label="Sample"
                sign={<FileText strokeWidth={1.8} />}
                title="See a call report"
                note="A sample, with made-up people"
                go="See it"
                href={SAMPLE_REPORT_HREF}
                feature="home_v2_sample"
              />
            ),
          },
          {
            key: "company",
            name: "Company",
            icon: Building2,
            body: (
              <SetupStep
                label="Company"
                sign={<Building2 strokeWidth={1.8} />}
                title="Make a company"
                note="Leads, chats and your team in one place"
                go="Start"
                href={NEW_COMPANY_PATH}
                feature="home_setup_organisation"
              />
            ),
          },
        ]}
      />
    </div>
  );
}
