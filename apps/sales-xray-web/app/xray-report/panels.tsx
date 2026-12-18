"use client";

import {
  ChartNoAxesColumnIncreasing,
  ListChecks,
  UserRound,
} from "lucide-react";
import { Component, useContext, useMemo, type ReactNode } from "react";

import { computeCallMetrics } from "../call-metrics";
import type { DocumentReportData } from "../report-document-data";
import {
  VERSION_1_LOOK,
  lookPointers,
  useReportLook,
  type ReportLook,
} from "../report-settings";
import { useCallOutcome } from "../report-outcome-context";
import { SpeakerProfilesContext } from "../speaker-profiles";
import { useStory, type Select } from "../report-sections/shared";
import { TargetArrow } from "./icons";
import {
  clock,
  outcomeFromStory,
  ratingNote,
  spelled,
  unscoredPointers,
  type XrayView,
} from "./model";
import type { TalkLine } from "./ai-notes";
import { useApplyUpdates, useCallLead } from "./apply-updates";
import { OverviewScore } from "./overview";
import { readStructure } from "./structure";
import { Brain4Analysis, Brain4Pending } from "./brain4-view";
import { FinalOutcome } from "./outcome";
import { CallAnalysis, PointerProgress } from "./pointers";
import { ProspectPart } from "./prospect";
import styles from "./xray.module.css";

export type XrayPanel = {
  id: string;
  label: string;
  compactLabel: string;
  summary: string;
  icon: ReactNode;
  aside?: ReactNode;
  content: ReactNode;
};

const EMPTY_OUTCOME: XrayView["outcome"] = {
  kind: null,
  label: null,
  origin: null,
  detail: null,
  value: null,
  date: null,
  stages: [],
  reasons: [],
  objections: [],
  nextSteps: [],
  notes: [],
  suggested: null,
};

/** The Report's three parts for one call: measured numbers, the analysis' own words, the person's outcome. */
export function useXrayView(
  data: DocumentReportData,
  callId: string | null,
  illustration: XrayView | null,
): XrayView {
  const { model, people } = useStory(data, callId);
  const transcript = data.transcript;
  const seller = people.roles?.seller ?? null;
  const prospect = people.roles?.prospect ?? null;
  // Every voice has a role on the call map (marked from Call Statistics, say):
  // the numbers the report read without roles fill in now, by the rule the
  // server keeps for its next read (Dipak, 18 Dec 2026).
  const speakerMap = useContext(SpeakerProfilesContext);
  const marked = useMemo(() => {
    if (!transcript || !speakerMap || speakerMap.callId !== callId)
      return false;
    const ids = new Set(transcript.segments.map((row) => row.speaker_id));
    return (
      ids.size > 1 &&
      [...ids].every((id) => id && speakerMap.profiles[id]?.role)
    );
  }, [transcript, speakerMap, callId]);
  const savedRoles = useMemo(
    () =>
      marked && speakerMap
        ? Object.fromEntries(
            Object.entries(speakerMap.profiles).map(([id, profile]) => [
              id,
              profile.role,
            ]),
          )
        : undefined,
    [marked, speakerMap],
  );
  return useMemo(() => {
    if (illustration) return illustration;
    const story = model && model !== "unavailable" ? model : null;
    const metrics = transcript
      ? computeCallMetrics(transcript.segments, transcript.duration_ms || null)
      : null;
    const durationMs = metrics?.time_used_ms ?? 0;
    const you = seller ? metrics?.speakers[seller] : undefined;
    const them = prospect ? metrics?.speakers[prospect] : undefined;
    const pair = you && them;
    const talkTotal = pair ? you.talk_ms + them.talk_ms : 0;
    const yourShare =
      pair && talkTotal > 0
        ? Math.round((you.talk_ms / talkTotal) * 100)
        : null;
    const api = readStructure(
      data.report?.structure,
      transcript,
      seller,
      prospect,
      savedRoles,
    );
    return {
      illustrative: false,
      guest: Boolean(data.report?.preview),
      aiDraft: api?.aiDraft ?? false,
      beta: api?.beta ?? null,
      brain4: api?.brain4 ?? null,
      brain4Status: api?.brain4Status ?? null,
      brain4StartedAt: api?.brain4StartedAt ?? null,
      scoring: api?.scoring ?? null,
      overview: {
        summary:
          story?.picture.summary ??
          api?.overview.summary ??
          (data.report?.summary
            ? { text: data.report.summary, sources: [] }
            : null),
        score: api?.overview.score ?? null,
        stats: withRoles(api?.overview.stats, marked, {
          duration:
            durationMs > 0
              ? { value: clock(durationMs), sub: spelled(durationMs) }
              : null,
          talk:
            yourShare !== null
              ? {
                  value: `${yourShare} : ${100 - yourShare}`,
                  sub: "Salesperson : Prospect",
                }
              : null,
          questions: pair
            ? {
                value: `${you.questions} : ${them.questions}`,
                sub: "Salesperson : Prospect",
              }
            : null,
          longest:
            you && you.longest_monologue_ms > 0
              ? {
                  value: clock(you.longest_monologue_ms),
                  sub: spelled(you.longest_monologue_ms),
                }
              : null,
        }),
        strength: api?.overview.strength ?? story?.picture.strongest ?? null,
        improvement:
          api?.overview.improvement ?? story?.picture.concern ?? null,
      },
      pointers: api?.pointers ?? unscoredPointers(),
      outcome: {
        ...(story ? outcomeFromStory(story) : EMPTY_OUTCOME),
        ...(api?.outcome ?? {}),
      },
    };
  }, [
    illustration,
    model,
    transcript,
    seller,
    prospect,
    data.report,
    marked,
    savedRoles,
  ]);
}

type Stats = XrayView["overview"]["stats"];

/** The report's own numbers; where it had no roles and the map now has, ours. */
export function withRoles(
  server: Stats | null | undefined,
  marked: boolean,
  local: Stats,
) {
  if (!server) return local;
  if (!marked) return server;
  return {
    duration: server.duration ?? local.duration,
    talk: server.talk ?? local.talk,
    questions: server.questions ?? local.questions,
    longest: server.longest ?? local.longest,
  };
}

/** The call's talk for the AI notes: the seller's share and each side's longest turn. */
function useTalkLine(
  data: DocumentReportData,
  callId: string | null,
): TalkLine | null {
  const { people } = useStory(data, callId);
  const transcript = data.transcript;
  const seller = people.roles?.seller ?? null;
  const prospect = people.roles?.prospect ?? null;
  return useMemo(() => {
    if (!transcript || !seller || !prospect) return null;
    const metrics = computeCallMetrics(
      transcript.segments,
      transcript.duration_ms || null,
    );
    const you = metrics.speakers[seller];
    const them = metrics.speakers[prospect];
    if (!you || !them) return null;
    const total = you.talk_ms + them.talk_ms;
    return {
      you: total > 0 ? Math.round((you.talk_ms / total) * 100) : null,
      yourLongestMs: you.longest_monologue_ms || null,
      theirLongestMs: them.longest_monologue_ms || null,
    };
  }, [transcript, seller, prospect]);
}

/** One part's render error stays inside that part. */
class PartBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <p className={`${styles.card} ${styles.empty}`} role="status">
        This part of the report couldn&rsquo;t be shown. The rest of the report
        is fine.
      </p>
    ) : (
      this.props.children
    );
  }
}

type PartProps = {
  data: DocumentReportData;
  callId: string | null;
  illustration: XrayView | null;
  onSelect?: Select;
};

function OverviewPart(props: PartProps) {
  const view = useXrayView(props.data, props.callId, props.illustration);
  const talk = useTalkLine(props.data, props.callId);
  // The AI notes' Apply chips, over the call's own lead when the viewer may
  // change it (competitor teardown 24): each opens a filled-in sheet. Only a
  // saved call of a signed-in team asks (never a fixture, preview or example).
  const outcome = useCallOutcome().state;
  const bound = outcome.status !== "off" && outcome.key !== "fixture";
  const [lead, setLead] = useCallLead(
    bound && !view.illustrative ? props.callId : null,
  );
  const { apply, applicable, sheets } = useApplyUpdates({
    lead,
    amount: view.outcome.value?.amount?.trim() || null,
    date: view.outcome.nextSteps[0]?.date ?? view.outcome.date ?? null,
    onChanged: setLead,
  });
  return (
    <>
      <OverviewScore
        view={view}
        onSelect={props.onSelect}
        talk={talk}
        callKey={props.callId}
        onApply={apply}
        applicable={applicable}
      />
      {sheets}
    </>
  );
}

/**
 * The Analysis. With Report settings scoring "brain4_beta" (owner, 22 Oct 2026: the
 * coaching lead's report structure "to be live only") the 18 skills are the Analysis;
 * the 27-point review shows only for a call that has no Brain 4.0 read.
 */
function AnalysisPart(props: PartProps) {
  const view = useXrayView(props.data, props.callId, props.illustration);
  const look = useReportLook();
  const pointers = (
    <CallAnalysis
      pointers={view.pointers}
      illustrative={view.illustrative}
      aiDraft={view.aiDraft}
      scoring={view.scoring}
      onSelect={props.onSelect}
    />
  );
  if (look.scoring !== "brain4_beta" || view.illustrative) return pointers;
  // Every call gets its Brain 4.0 read (owner, 14 Dec 2026); until it lands the part
  // says so and waits, never falling back to the 27 pointers.
  if (!view.brain4)
    return (
      <Brain4Pending
        note={ratingNote(view.brain4Status, view.scoring, view.brain4StartedAt)}
      />
    );
  return <Brain4Analysis view={view.brain4} onSelect={props.onSelect} />;
}

function ProspectSection(props: PartProps) {
  const view = useXrayView(props.data, props.callId, props.illustration);
  return (
    <ProspectPart
      data={props.data}
      callId={props.callId}
      view={view}
      onSelect={props.onSelect}
    />
  );
}

function AnalysisProgress(props: PartProps) {
  const view = useXrayView(props.data, props.callId, props.illustration);
  const look = useReportLook();
  if (look.scoring === "brain4_beta" && !view.illustrative) return null;
  return <PointerProgress pointers={lookPointers(view.pointers, look)} />;
}

function OutcomePart(props: PartProps) {
  const view = useXrayView(props.data, props.callId, props.illustration);
  return <FinalOutcome view={view} onSelect={props.onSelect} />;
}

/** The part head (images 2, 6 and 8): icon square, number and title, one line, optional aside. */
export function PartHead({
  number,
  icon,
  title,
  summary,
  aside,
  headingId,
}: {
  number: number;
  icon: ReactNode;
  title: string;
  summary: string;
  aside?: ReactNode;
  headingId: string;
}) {
  // Guided (version 1) explains each part; compact and scorecard just name it.
  const look = useReportLook();
  return (
    <header className={`${styles.xr} ${styles.partHead}`}>
      <div className={styles.head}>
        <span
          className={`${styles.square} ${styles.squareTone} ${styles.blue}`}
        >
          {icon}
        </span>
        <div className={styles.headText}>
          <h2 id={headingId} tabIndex={-1} className={styles.headTitle}>
            <span className={styles.partNumber}>{number}. </span>
            {title}
          </h2>
          {look.style === "guided" ? (
            <p className={styles.headSub}>{summary}</p>
          ) : null}
        </div>
      </div>
      {aside}
    </header>
  );
}

export function xrayReportPanels(
  data: DocumentReportData,
  onSelect?: Select,
  options: {
    callId?: string | null;
    illustration?: XrayView | null;
    /** The report settings version's look (names and counts follow it). */
    look?: ReportLook;
  } = {},
): XrayPanel[] {
  if (!data.report) return [];
  const look = options.look ?? VERSION_1_LOOK;
  const props: PartProps = {
    data,
    callId: options.callId ?? null,
    illustration: options.illustration ?? null,
    onSelect,
  };
  return [
    {
      id: "overview",
      label: look.scores ? "Overview & Score" : "Overview",
      compactLabel: "Overview",
      summary: "A quick snapshot of the call.",
      icon: <ChartNoAxesColumnIncreasing />,
      content: (
        <PartBoundary>
          <OverviewPart {...props} />
        </PartBoundary>
      ),
    },
    {
      id: "analysis",
      label:
        look.scoring === "brain4_beta"
          ? "AI Coaching Score"
          : "Detailed Call Analysis",
      compactLabel:
        look.scoring === "brain4_beta" ? "Coaching score" : "Analysis",
      summary:
        look.scoring === "brain4_beta"
          ? "18 sales skills in 3 areas, each rated 1 to 5 by AI on the coaching lead's Brain 4.0 rubric. Open a skill to see what happened, the moment in the call and what to do next time."
          : `Analysis based on ${lookPointers(unscoredPointers(), look).length} key sales conversation pointers. Expand each one to see detailed feedback, examples, and recommendations.`,
      icon: <ListChecks />,
      aside: <AnalysisProgress {...props} />,
      content: (
        <PartBoundary>
          <AnalysisPart {...props} />
        </PartBoundary>
      ),
    },
    {
      id: "outcome",
      label: "Final Call Outcome",
      compactLabel: "Outcome",
      summary: "Here’s what happened commercially and what’s next.",
      icon: <TargetArrow />,
      content: (
        <PartBoundary>
          <OutcomePart {...props} />
        </PartBoundary>
      ),
    },
  ];
}

/**
 * Prospect's Information as its own top tab (owner, 19 Oct: Report | Prospect |
 * Coaching), not a part of the Report. Guest previews and illustrations have
 * no saved prospect behind them.
 */
export function prospectPanel(
  data: DocumentReportData,
  onSelect?: Select,
  options: { callId?: string | null } = {},
): XrayPanel | null {
  if (!data.report || data.report.preview) return null;
  return {
    id: "prospect-information",
    label: "Prospect’s Information",
    compactLabel: "Prospect",
    summary:
      "Who they are, what they want, what’s stopping them and what happens next.",
    icon: <UserRound />,
    content: (
      <PartBoundary>
        <ProspectSection
          data={data}
          callId={options.callId ?? null}
          illustration={null}
          onSelect={onSelect}
        />
      </PartBoundary>
    ),
  };
}
