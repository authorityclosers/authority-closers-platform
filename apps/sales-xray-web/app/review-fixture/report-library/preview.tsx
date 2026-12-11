"use client";

/**
 * The Calls list with fictional calls, read-only. `?state=` loading, empty,
 * failed (the default), initial; `entry` and `entry-ready`: one call of each
 * report state (after-call spec S5/S6, 11 Dec 2026), its newest call's report
 * being made, or just ready; with `&view=calls`, the same calls as Your
 * calls (the phone's call rows). Nothing leaves the browser.
 */

import { Suspense, useLayoutEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ReportLibrary } from "../../report-library/report-library";
import type { ReportRow } from "../../report-library/report-filter";
import type { readReports } from "../../report-library/report-rows";
import type { CallReady } from "../../calls/ready-state";
import { DisplayDatesProvider } from "../../display-clock";
import { WorkspaceAccessContext } from "../../workspace-access";

const PERSON = "00000000-0000-4000-8000-000000000901";
const TENANT = "00000000-0000-4000-8000-000000000902";
const SESSION = "00000000-0000-4000-8000-000000000903";
const NAMES = [
  "Asha Example",
  "Ravi Sample",
  "Meera Fictional",
  "Karan Example",
  "Neha Sample",
  "Priya Fictional",
];
const ROWS: ReportRow[] = NAMES.map((prospect, index) => ({
  id: `00000000-0000-4000-8000-0000000009${10 + index}`,
  createdAt: "2026-10-03T10:00:00Z",
  createdMs: Date.parse("2026-10-03T10:00:00Z") - index * 60_000,
  day: "2026-10-03",
  prospect,
  topic: "Follow-up call",
  summary: "Agreed on the next call.",
  durationSeconds: 180,
  status: "Report ready",
  ready: true,
  active: false,
  source: "manual",
  saved: false,
  owner: null,
}));

// ---- One call of each report state (after-call spec S5/S6) ----------------

const AT = Date.parse("2026-10-03T12:00:00Z");
const MINUTE = 60_000;
const call = (n: number) => `00000000-0000-4000-8000-0000000009${50 + n}`;
const ME = null;
type Entry = [
  name: string,
  minutesAgo: number,
  seconds: number,
  state: string,
  ready: boolean,
  owner: string | null,
  report: CallReady,
];

function entries(justReady: boolean): Entry[] {
  return [
    [
      "Sunil Patil",
      2,
      548,
      justReady ? "completed" : "processing",
      justReady,
      ME,
      justReady
        ? { id: call(0), state: "ready", etaSeconds: null }
        : { id: call(0), state: "reading", etaSeconds: 100 },
    ],
    [
      "Swapnil Kale",
      19,
      31,
      "short_call",
      false,
      ME,
      { id: call(1), state: "short", etaSeconds: null },
    ],
    [
      "Meera Deshpande",
      115,
      372,
      "completed",
      true,
      ME,
      { id: call(2), state: "ready", etaSeconds: null },
    ],
    [
      "Rahul Kulkarni",
      140,
      700,
      "processing",
      false,
      ME,
      { id: call(3), state: "reading", etaSeconds: 40 },
    ],
    [
      "Neha Shah",
      165,
      190,
      "data_only",
      false,
      ME,
      { id: call(4), state: "none", etaSeconds: null },
    ],
    [
      "Anil Naik",
      230,
      700,
      "completed",
      true,
      "Rahul Example",
      { id: call(5), state: "ready", etaSeconds: null },
    ],
  ];
}

const STATUS: Record<string, string> = {
  completed: "Report ready",
  processing: "Analysis in progress",
  short_call: "Short call · transcript and lead details",
  data_only: "Data only · no report",
};

function entryRows(justReady: boolean): ReportRow[] {
  return entries(justReady).map(
    ([prospect, ago, seconds, state, ready, owner, report]) => {
      const createdMs = AT - ago * MINUTE;
      return {
        id: report.id ?? "",
        createdAt: new Date(createdMs).toISOString(),
        createdMs,
        day: "2026-10-03",
        prospect,
        topic: "Sales call",
        summary: ready ? "Agreed on the next call." : null,
        durationSeconds: seconds,
        status: STATUS[state] ?? "Saved call",
        ready,
        active: state === "processing",
        source: "inbound_auto",
        saved: false,
        owner,
        needsReview: false,
        report,
      };
    },
  );
}

/** Your calls: the same people as the phone's call rows, with one call not
 *  connected and one talked call with no recording (GET /v1/lead-desk/activity). */
function activity(justReady: boolean) {
  const rows: [
    name: string,
    ago: number,
    seconds: number | null,
    direction: "outgoing" | "incoming",
    submission: string | null,
    report: { id: string | null; state: string; eta_s: number | null } | null,
  ][] = [
    [
      "sunil patil",
      2,
      548,
      "outgoing",
      call(0),
      justReady
        ? { id: call(0), state: "ready", eta_s: null }
        : { id: call(0), state: "reading", eta_s: 100 },
    ],
    [
      "swapnil kale",
      19,
      31,
      "outgoing",
      call(1),
      { id: call(1), state: "short", eta_s: null },
    ],
    [
      "meera deshpande",
      115,
      372,
      "outgoing",
      call(2),
      { id: call(2), state: "ready", eta_s: null },
    ],
    ["rahul kulkarni", 140, null, "outgoing", null, null],
    [
      "neha shah",
      165,
      190,
      "outgoing",
      null,
      { id: null, state: "no_recording", eta_s: null },
    ],
    [
      "anil naik",
      230,
      700,
      "incoming",
      call(5),
      { id: call(5), state: "none", eta_s: null },
    ],
  ];
  const items = rows.map(
    ([lead, ago, seconds, direction, submission, report], index) => ({
      event_id: `00000000-0000-4000-8000-0000000009${70 + index}`,
      lead_id: `00000000-0000-4000-8000-0000000009${80 + index}`,
      lead_name: lead,
      stage_label: "Interested",
      report,
      event: {
        kind: "call",
        at: new Date(AT - ago * MINUTE).toISOString(),
        actor_name: "Asha Example",
        stage: null,
        stage_label: null,
        reason: null,
        reason_label: null,
        connected: seconds !== null,
        note: null,
        next_action_at: null,
        owner_name: null,
        previous_owner_name: null,
        allocation_reason: null,
        source_label: null,
        submission_id: submission,
        simulated: null,
        recording: submission !== null,
        duration_seconds: seconds,
        outcome: seconds !== null ? "connected" : "not_connected",
        via: "phone",
        direction,
      },
    }),
  );
  return {
    schema: "lead-desk/1",
    items,
    next_before: null,
    counts: { call: items.length },
  };
}

/** Answers Your calls' read here; every other API read is refused. */
function installCalls(justReady: boolean) {
  if (typeof window === "undefined") return true;
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const path = url.replace(/^https?:\/\/[^/]+/, "");
    if (path.startsWith("/v1/lead-desk/activity?"))
      return new Response(JSON.stringify(activity(justReady)), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (path.startsWith("/v1/"))
      return new Response(JSON.stringify({ detail: "Sample data only." }), {
        status: 404,
      });
    return real(input, init);
  };
  return true;
}

/** Release only the injected pending reader; never a product or network action. */
function untilReleased(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const clear = () => {
      window.removeEventListener("sx:fixture-library-release", finish);
      signal?.removeEventListener("abort", cancel);
    };
    const finish = () => {
      clear();
      resolve();
    };
    const cancel = () => {
      clear();
      reject(new DOMException("Cancelled", "AbortError"));
    };
    if (signal?.aborted) return cancel();
    window.addEventListener("sx:fixture-library-release", finish, {
      once: true,
    });
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

function Preview() {
  useLayoutEffect(() => {
    // The real list canonicalises filters to /analysis/calls. Keep its native
    // history updates inside this development-only fixture, so AppSession
    // never mistakes the fictional preview for a signed-in live route.
    const replace = window.history.replaceState;
    const isolated: typeof replace = function (data, unused, url) {
      if (url != null) {
        const target = new URL(String(url), window.location.href);
        if (
          target.origin === window.location.origin &&
          target.pathname === "/analysis/calls"
        ) {
          target.pathname = "/review-fixture/report-library";
          return replace.call(window.history, data, unused, target);
        }
      }
      return replace.call(window.history, data, unused, url);
    };
    window.history.replaceState = isolated;
    return () => {
      if (window.history.replaceState === isolated)
        window.history.replaceState = replace;
    };
  }, []);
  const params = useSearchParams();
  const state = params.get("state") ?? "failed";
  const entry = state === "entry" || state === "entry-ready";
  useState(() => (entry ? installCalls(state === "entry-ready") : false));
  const read = useMemo<typeof readReports>(() => {
    let attempts = 0;
    return async (_dates, _viewer, signal, onPage) => {
      // StrictMode's abandoned setup must not consume the first fictional read.
      await Promise.resolve();
      if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
      const attempt = ++attempts;
      if (state === "loading") await untilReleased(signal);
      if (state === "empty") {
        onPage?.([], true);
        return [];
      }
      if (entry) {
        const rows = entryRows(state === "entry-ready");
        onPage?.(rows, true);
        return rows;
      }
      if ((state === "failed" || state === "initial") && attempt === 1) {
        if (state === "failed") onPage?.(ROWS.slice(0, 4), false);
        throw new TypeError("Fictional page failure");
      }
      if ((state === "failed" || state === "initial") && attempt > 1)
        await untilReleased(signal);
      onPage?.(ROWS, true);
      return ROWS;
    };
  }, [entry, state]);
  return (
    <DisplayDatesProvider
      value={{ locale: "en-GB", timeZone: "UTC", today: "2026-10-03" }}
    >
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: {
            personId: PERSON,
            sessionId: `${SESSION}-${state}`,
            tenantId: TENANT,
          },
          workspaces: [
            {
              tenant_id: TENANT,
              kind: "organisation",
              name: "Example workspace",
              role: "owner",
              sales_xray_enabled: true,
            },
          ],
          retry: () => {},
        }}
      >
        <ReportLibrary key={state} read={read} />
      </WorkspaceAccessContext.Provider>
    </DisplayDatesProvider>
  );
}

export function ReportLibraryPreview() {
  return (
    <Suspense fallback={null}>
      <Preview />
    </Suspense>
  );
}
