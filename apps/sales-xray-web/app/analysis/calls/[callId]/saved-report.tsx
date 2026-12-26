"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react";
import type { AcquisitionStudio } from "../../../acquisition-studio";
import { AcquisitionShell } from "../../../acquisition-shell";
import { AcquisitionError } from "../../../acquisition-client";
import { identityOf } from "../../../calls-cache";
import { earlyFetch, startEarlyReads } from "../../../early-reads";
import { notify } from "../../../notice-center";
import {
  preloadSavedReport,
  type SavedReportPreload,
  type ScopedSavedReport,
} from "../../../report-preload";
import {
  forgetName,
  keepExact,
  keepNewest,
  keptNow,
  refusedKept,
  useKept,
} from "../../../shell/kept-data";
import { useWorkspaceAccess } from "../../../workspace-access";
import { CallOpeningSkeletonContent } from "../../../shell/call-opening-skeleton";
import { OpeningCurtain } from "./opening-curtain";

type Details = typeof AcquisitionStudio;
let detailsModule: Promise<
  typeof import("../../../acquisition-studio")
> | null = null;

function loadDetails() {
  // Share code loading across a workspace change; private report data is
  // still held only in the identity-scoped component state below.
  return (detailsModule ??= import("../../../acquisition-studio").catch(
    (error: unknown) => {
      detailsModule = null;
      throw error;
    },
  ));
}

const KEPT_REPORT = "report:";
/** The last reports opened. */
const KEPT_REPORTS_MOST = 10;

/** A whole report of this very call: anything else is read again. */
function isReady(value: SavedReportPreload, callId: string): boolean {
  try {
    return (
      value.state === "ready" &&
      value.submission.id === callId &&
      value.progress.has_report &&
      value.result.recordingId === value.submission.recordingId &&
      Array.isArray(value.result.transcript.segments)
    );
  } catch {
    return false;
  }
}

/** The same call, transcript and report, whatever the optional coaching. */
function sameReport(a: SavedReportPreload, b: SavedReportPreload): boolean {
  const words = (value: SavedReportPreload) =>
    JSON.stringify(
      value.state === "ready"
        ? { ...value, result: { ...value.result, callCoaching: undefined } }
        : value,
    );
  return words(a) === words(b);
}

/**
 * A saved call's report: its data first, then the page that shows it. The
 * report's outline stands from the first moment until the report itself does.
 */
export function SavedReportPage({ callId }: { callId: string }) {
  const access = useWorkspaceAccess();
  const context =
    access?.authenticated && access.status === "ready" ? access.context : null;
  const identityKey = context
    ? JSON.stringify([context.personId, context.sessionId, context.tenantId])
    : null;
  const key = identityKey ? `${identityKey}:${callId}` : null;
  const [read, setLoaded] = useState<{
    key: string;
    value: SavedReportPreload;
    /** It took the place of another version that stood here. */
    instead: boolean;
    /** Nothing was read, for a bad line: a kept report still stands. */
    bad: boolean;
  } | null>(null);
  // A report opened before stands at once, exactly as it was, while it is read
  // again behind it: once the server has said in this start who is here.
  const confirmed = access?.confirmed !== false;
  const owner = identityOf(context);
  const last = useKept<SavedReportPreload>(owner, `${KEPT_REPORT}${callId}`);
  const kept = useMemo(
    () =>
      confirmed && last && key && isReady(last, callId)
        ? { key, value: last }
        : null,
    [confirmed, last, key, callId],
  );
  const mine = read?.key === key ? read : null;
  const loaded = mine && !(mine.bad && kept) ? mine : kept;
  // Whether the kept one is on screen, for a read that lands now.
  const stands = useRef(false);
  useEffect(() => {
    stands.current = kept !== null;
  }, [kept]);
  const [Details, setDetails] = useState<ComponentType<
    Parameters<Details>[0]
  > | null>(null);
  const [round, setRound] = useState(0);
  const value = loaded?.key === key ? loaded.value : null;

  useEffect(() => {
    // Give the small, authorised summary reads the connection first. Starting
    // the large details download immediately competes with them on phones.
    if (!value) return;
    let cancelled = false;
    void loadDetails().then(
      (module) => {
        if (!cancelled) setDetails(() => module.AcquisitionStudio);
      },
      () => {
        if (!cancelled)
          notify({
            id: "report-details-load",
            tone: "error",
            title: "Report details didn't load",
            message: "Your report is safe. Try again.",
            action: {
              label: "Try again",
              run: () => setRound((value) => value + 1),
            },
          });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [round, value]);

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const name = `${KEPT_REPORT}${callId}`;
    // The call, its transcript and its report together, as a page load does:
    // not the last two after the first.
    startEarlyReads(`/analysis/calls/${callId}`);
    // The server's own no to this call, not a bad line.
    let refused: unknown = null;
    void preloadSavedReport(
      callId,
      async (path, signal) => {
        const response = await earlyFetch(path, {
          signal,
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          headers: { accept: "application/json" },
        });
        if (!response.ok) {
          const error = new AcquisitionError(response.status);
          if (path.includes(`/submissions/${callId}`)) refused ??= error;
          throw error;
        }
        return response.json();
      },
      controller.signal,
    ).then((value) => {
      if (controller.signal.aborted) return;
      const before = keptNow<SavedReportPreload>(owner, name);
      if (value.state === "ready") {
        // The same report: nothing on screen is touched.
        if (before && stands.current && sameReport(before, value)) {
          keepExact(owner, name, before);
          return;
        }
        keepExact(owner, name, value);
        keepNewest(owner, KEPT_REPORT, KEPT_REPORTS_MOST);
      } else if (value.state === "processing") forgetName(owner, name);
      // A bad line leaves the report that stands; a no takes it away.
      else if (!refusedKept(owner, name, refused) && before) {
        if (!stands.current)
          setLoaded({ key, value, instead: false, bad: true });
        return;
      }
      setLoaded({
        key,
        value,
        instead: before !== null && stands.current,
        bad: false,
      });
    });
    return () => controller.abort();
  }, [key, callId, owner]);

  const seed = useMemo<ScopedSavedReport | undefined>(
    () =>
      value?.state === "ready" && identityKey
        ? { callId, identityKey, value }
        : undefined,
    [callId, identityKey, value],
  );
  // Processing, permission errors and retries keep the studio's existing flow.
  if (Details && value)
    return (
      <>
        <Details
          // Another version of the report starts afresh, never half of each.
          key={
            loaded !== mine
              ? "first"
              : mine?.bad
                ? "none"
                : mine?.instead
                  ? "read"
                  : "first"
          }
          requestedCallId={callId}
          initialSavedReport={seed}
        />
        {seed ? <OpeningCurtain key={callId} /> : null}
      </>
    );
  return (
    <AcquisitionShell
      authenticated={access?.authenticated === true}
      active="calls"
      mobileFit
      pageName="Report"
      loading={!context}
    >
      <CallOpeningSkeletonContent />
    </AcquisitionShell>
  );
}
