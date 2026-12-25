"use client";

/**
 * The story of a saved call at /analysis/calls/<id>/story: read exactly as its
 * report is (the same reads, the same access), shown over the whole screen.
 * While the report is made the same screen says where it is and looks again by
 * itself; whatever cannot be told here opens the call's own page.
 */
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import {
  ACQUISITION,
  AcquisitionError,
  acquisition,
  parseProgress,
  submissionPath,
  type Progress,
  type Submission,
} from "../acquisition-client";
import { AcquisitionShell } from "../acquisition-shell";
import { CALLS_PATH, callPath } from "../analysis-routes";
import { openInCallWorkspace } from "../call-workspace";
import { pollDelay } from "../calls/ready-state";
import { earlyFetch } from "../early-reads";
import { CallOutcomeProvider } from "../report-outcome-context";
import { preloadSavedReport, type SavedReportPreload } from "../report-preload";
import { reportLook, useReportSettings } from "../report-settings";
import { stepBack } from "../shell/step-back";
import { SpeakerServerProfiles } from "../speaker-server-profiles";
import { useWorkspaceAccess } from "../workspace-access";
import { useCallLead } from "../xray-report/apply-updates";
import { useOpened } from "./opened";
import { ReportStory, useWaysOn } from "./report-story";
import { StoryOpening } from "./story-opening";
import { StoryNote, StoryWait, standingOf } from "./story-wait";
import styles from "./call-story-page.module.css";

type Ready = Extract<SavedReportPreload, { state: "ready" }>;
/** "again": the call has a report, and it is being made anew just now. */
type Loaded = SavedReportPreload | { state: "again" };
/** A report made again is asked for this often, for ten minutes at most. */
const AGAIN_MS = 8_000;
const AGAIN_MOST = 75;

const readJson = async (path: string, signal: AbortSignal) => {
  const response = await earlyFetch(path, {
    signal,
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new AcquisitionError(response.status);
  return response.json();
};

/** The whole screen, over the app's frame: the frame rests under it. */
function Layer({ children }: { children: ReactNode }) {
  useEffect(() => {
    const name = styles.under;
    document.body.classList.add(name);
    return () => document.body.classList.remove(name);
  }, []);
  return createPortal(
    <div className={styles.layer}>{children}</div>,
    document.body,
  );
}

export function CallStoryPage({ callId }: { callId: string }) {
  const access = useWorkspaceAccess();
  const router = useRouter();
  const context =
    access?.authenticated && access.status === "ready" ? access.context : null;
  const key = context
    ? JSON.stringify([
        context.personId,
        context.sessionId,
        context.tenantId,
        callId,
      ])
    : null;
  const [loaded, setLoaded] = useState<{
    key: string;
    value: Loaded;
  } | null>(null);
  const [round, setRound] = useState(0);
  const value = loaded?.key === key ? loaded.value : null;

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const { signal } = controller;
    // The read answers "unavailable" for everything; the server's own word
    // says which: not in this workspace, or its report is being made again.
    let refused: number | null = null;
    let itself = true;
    const read = async (path: string, stop: AbortSignal) => {
      try {
        return await readJson(path, stop);
      } catch (error) {
        if (error instanceof AcquisitionError && refused === null) {
          refused = error.status;
          itself = path === ACQUISITION + submissionPath(callId);
        }
        throw error;
      }
    };
    void preloadSavedReport(callId, read, signal).then(async (next) => {
      if (signal.aborted) return;
      let value: Loaded = next;
      if (next.state === "unavailable" && refused !== null) {
        const gone = refused === 404;
        // A link to a call of another of the person's workspaces opens there.
        if (itself && (gone || refused === 403)) {
          if (await openInCallWorkspace(callId, signal)) return;
        } else if (!itself && (gone || refused === 409))
          value = { state: "again" };
      }
      if (!signal.aborted) setLoaded({ key, value });
    });
    return () => controller.abort();
  }, [key, callId, round]);

  const remade = value?.state === "again";
  useEffect(() => {
    if (!remade || round > AGAIN_MOST) return;
    const timer = window.setTimeout(() => setRound((now) => now + 1), AGAIN_MS);
    return () => window.clearTimeout(timer);
  }, [remade, round]);

  // Signing in and everything after it is the report's own page's.
  const guest = access?.status === "unauthenticated";
  useEffect(() => {
    if (guest) router.replace(callPath(callId));
  }, [guest, router, callId]);

  const leave = useCallback(() => stepBack(CALLS_PATH, router), [router]);
  const again = useCallback(() => setRound((now) => now + 1), []);
  let screen: ReactNode = null;
  if (value?.state === "ready")
    screen = (
      <SpeakerServerProfiles
        key={`${key}:${value.result.transcript.revision}`}
        callId={callId}
        transcriptRevision={value.result.transcript.revision}
        enabled={value.result.claimed}
        transcript={value.result.transcript}
      >
        <CallOutcomeProvider callId={callId}>
          <ReadyStory callId={callId} ready={value} onLeave={leave} />
        </CallOutcomeProvider>
      </SpeakerServerProfiles>
    );
  else if (value?.state === "processing")
    screen = (
      <Making
        key={key}
        callId={callId}
        submission={value.submission}
        first={value.progress}
        onReady={again}
        onLeave={leave}
      />
    );
  else if (remade)
    screen = (
      <StoryNote
        title="The report is being made again"
        words="It opens here by itself. You can leave."
        reportHref={callPath(callId)}
        onLeave={leave}
      />
    );
  else if (value || access?.status === "unavailable")
    screen = (
      <StoryNote
        title="This call did not open"
        words="It may be the connection, or this call is not yours to open."
        reportHref={callPath(callId)}
        onAgain={value ? again : access?.retry}
        onLeave={leave}
      />
    );
  return (
    <AcquisitionShell
      authenticated={access?.authenticated === true}
      active="calls"
      immersive
      pageName="Report"
      loading={!context}
    >
      {screen ? <Layer>{screen}</Layer> : <StoryOpening />}
    </AcquisitionShell>
  );
}

/** Looks at the call again until its report is there, or it stopped. */
function Making({
  callId,
  submission,
  first,
  onReady,
  onLeave,
}: {
  callId: string;
  submission: Submission;
  first: Progress;
  onReady: () => void;
  onLeave: () => void;
}) {
  const [progress, setProgress] = useState(first);
  const [lead] = useCallLead(callId);
  // One that waits for a person can be started elsewhere: it is looked at too.
  const standing = standingOf(progress);
  const resting = standing === "skipped" || standing === "stopped";
  useEffect(() => {
    if (resting) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let tries = 0;
    const look = async () => {
      try {
        const next = parseProgress(
          await acquisition(submissionPath(callId), {
            signal: controller.signal,
          }),
          submission,
        );
        if (controller.signal.aborted) return;
        if (next.has_report) return onReady();
        setProgress(next);
        tries = 0;
      } catch {
        // No connection for a moment: what is known stays, and it asks again.
        if (controller.signal.aborted) return;
        tries += 1;
      }
      plan();
    };
    const plan = () => {
      window.clearTimeout(timer);
      if (!document.hidden)
        timer = window.setTimeout(
          () => void look(),
          tries ? pollDelay(tries, null) : LOOK_MS,
        );
    };
    plan();
    document.addEventListener("visibilitychange", plan);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", plan);
    };
  }, [resting, callId, submission, onReady]);
  const ways = useWaysOn(lead);
  return (
    <StoryWait
      callId={callId}
      sha={submission.sha}
      progress={progress}
      name={lead?.lead.name ?? null}
      reportHref={callPath(callId)}
      actions={ways}
      onLeave={onLeave}
    />
  );
}
const LOOK_MS = 4_000;

/** The lead behind the call is asked for beside the story, never before it. */
function ReadyStory({
  callId,
  ready,
  onLeave,
}: {
  callId: string;
  ready: Ready;
  onLeave: () => void;
}) {
  const [lead, setLead] = useCallLead(callId);
  const settings = useReportSettings(true);
  const look = reportLook(settings);
  useOpened(callId, ready);
  return (
    <ReportStory
      callId={callId}
      report={ready.result.report}
      transcript={ready.result.transcript}
      lead={lead}
      setLead={setLead}
      audioSrc={`${ACQUISITION}${submissionPath(callId)}/source`}
      facts={settings.prospect}
      guesses={look.prospect.inferred}
      advice={settings.coaching && look.tips}
      onLeave={onLeave}
    />
  );
}
