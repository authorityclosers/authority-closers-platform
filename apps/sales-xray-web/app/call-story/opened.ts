/**
 * What opening a call's report means to the rest of the app, the same whether
 * it opens as its story or whole: its "Report ready" line in the bell is read,
 * Home can pick it up again, it counts once as opened, and a call without a
 * name gets one from its own report (report page: acquisition-studio.tsx).
 */
import { useEffect, useMemo } from "react";

import { autoCallTitle, fallbackCallTitle } from "../call-auto-title";
import { callTitle } from "../call-label";
import { renameCall } from "../call-label-client";
import { rememberOpened } from "../pick-up";
import type { SavedReportPreload } from "../report-preload";
import { reportOpened } from "../shell/updates-store";
import { trackOnce } from "../telemetry";
import { useWorkspaceAccess } from "../workspace-access";

type Ready = Extract<SavedReportPreload, { state: "ready" }>;

/** Asked for once in this visit, however often the story opens. */
const named = new Set<string>();

export function useOpened(callId: string, { result, progress }: Ready) {
  const context = useWorkspaceAccess()?.context ?? null;
  const person = context?.personId ?? null;
  const tenant = context?.tenantId ?? null;
  const own = useMemo(() => {
    const began = progress.stage_progress?.find(
      (row) => row.stage === "C0",
    )?.started_at;
    return (
      autoCallTitle(result.report.summary) ??
      fallbackCallTitle({
        outcomeKind: result.report.overview?.outcome?.kind ?? null,
        startedAt: began ? new Date(began) : new Date(),
        durationMs: result.transcript.duration_ms,
      })
    );
  }, [result, progress]);
  const name = callTitle(result.label, own);
  const unnamed = result.claimed && result.label?.revision === 0;

  useEffect(() => {
    reportOpened(callId);
    // The same count as the report page's: going on to it adds nothing.
    trackOnce(`report:${callId}:report`, "sx.report_opened", {
      call_id: callId,
      view: "report",
    });
  }, [callId]);
  useEffect(() => {
    if (person && tenant)
      rememberOpened({ kind: "call", id: callId, name, person, tenant });
  }, [callId, name, person, tenant]);
  useEffect(() => {
    if (!unnamed || named.has(callId)) return;
    named.add(callId);
    // Another name, or a reader who may not name it: the server keeps its own.
    renameCall(callId, own, 0).catch(() => undefined);
  }, [callId, unnamed, own]);
}
