"use client";

/**
 * Reports with fictional numbers, for the visual matrix: an owner (default),
 * `?role=seller` (no team reports), `?quiet=1` (a new account: nothing stands
 * out, plain lines), `?loading=1` (every line still loading).
 */

import { Suspense, useMemo } from "react";
import { useSearchParams } from "next/navigation";

import { ReportsHub } from "../../reports/reports-hub";
import { REPORTS_FIXTURE } from "../../reports/reports-fixture";
import { CallsReport } from "../../leads/calls-report";
import type { CallReport } from "../../leads/leads-client";
import { NoticeCenter } from "../../notice-center";

function Preview() {
  const params = useSearchParams();
  const manager = params.get("role") !== "seller";
  const failed = params.get("failed") === "1";
  const loading = params.get("loading") === "1";
  const quiet = params.get("quiet") === "1";
  const calls = params.get("calls") === "1";
  const readCalls = useMemo(
    () =>
      (start: string, end: string): Promise<CallReport> => {
        if (failed)
          return Promise.reject(new TypeError("Fictional network failure"));
        if (loading) return new Promise(() => undefined);
        return Promise.resolve({
          start,
          end,
          sellers: quiet
            ? []
            : [
                {
                  person_id: "00000000-0000-4000-8000-000000000001",
                  name: "Example Seller",
                  calls: 4,
                  connected: 2,
                  talk_seconds: 120,
                  missed: 1,
                  days: [
                    {
                      day: start,
                      calls: 4,
                      connected: 2,
                      talk_seconds: 120,
                      missed: 1,
                    },
                  ],
                },
              ],
        });
      },
    [failed, loading, quiet],
  );
  const data = loading
    ? {}
    : failed
      ? {
          ...REPORTS_FIXTURE,
          calls: null,
          errors: {
            calls: {
              status: 0,
              message:
                "The report couldn't load. Check your connection and try again.",
            },
          },
        }
      : quiet
        ? { calls: null, pipeline: null, performance: null, sla: null }
        : REPORTS_FIXTURE;
  return (
    <main style={{ padding: 16, maxWidth: 960, margin: "0 auto" }}>
      <h1 style={{ margin: "0 0 16px" }}>Reports</h1>
      {calls ? (
        <CallsReport read={readCalls} />
      ) : (
        <ReportsHub manager={manager} data={data} />
      )}
      <NoticeCenter />
    </main>
  );
}

export function ReportsPreview() {
  return (
    <Suspense fallback={null}>
      <Preview />
    </Suspense>
  );
}
