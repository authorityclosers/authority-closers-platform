"use client";

/**
 * Where one call's report is, as the server says it: the step it is at and the
 * time left, in the words of the call's own screen (processing-steps.ts). Read
 * for one call at a time, the one just made (wrap-up.tsx); a list of calls
 * says what its own read already has.
 */

import { useEffect, useState } from "react";

import {
  acquisition,
  AcquisitionError,
  parseProgress,
  parseSubmission,
  submissionPath,
} from "../acquisition-client";
import { livePlanFromProgress, stepIndexForStage } from "../processing-steps";

export type ReportStep = Readonly<{
  /** 0 listening, 1 finding what matters, 2 writing; null: not said yet. */
  step: number | null;
  /** The server's own seconds left; null when it has no estimate. */
  etaSeconds: number | null;
  state: "making" | "ready" | "stopped";
}>;

/** Asked again this often while the report is being made and the screen shows. */
export const STEP_EVERY_MS = 8_000;

export async function readReportStep(
  submissionId: string,
  signal?: AbortSignal,
): Promise<ReportStep> {
  const answer = await acquisition(submissionPath(submissionId), { signal });
  const progress = parseProgress(answer, parseSubmission(answer));
  const plan = livePlanFromProgress(progress);
  const stopped =
    progress.run_state === "failed" || progress.terminal_state === "failed";
  return {
    step: stepIndexForStage(plan?.stage ?? null),
    etaSeconds: progress.report?.etaSeconds ?? null,
    state: progress.has_report ? "ready" : stopped ? "stopped" : "making",
  };
}

/** The call's step while its report is being made; null until the server has
 *  said it. Quiet while the screen is hidden, and done once the report is. */
export function useReportStep(submissionId: string | null): ReportStep | null {
  const [said, setSaid] = useState<{ id: string; step: ReportStep } | null>(
    null,
  );
  useEffect(() => {
    if (!submissionId) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const read = async () => {
      let over = false;
      if (document.visibilityState !== "hidden")
        try {
          const step = await readReportStep(submissionId, controller.signal);
          if (controller.signal.aborted) return;
          setSaid({ id: submissionId, step });
          over = step.state !== "making";
        } catch (error) {
          if (controller.signal.aborted) return;
          // Not theirs to read, or not there: asking again changes nothing.
          over =
            error instanceof AcquisitionError &&
            [401, 403, 404, 422].includes(error.status);
        }
      if (!over) timer = window.setTimeout(() => void read(), STEP_EVERY_MS);
    };
    void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [submissionId]);
  return said?.id === submissionId ? said.step : null;
}
