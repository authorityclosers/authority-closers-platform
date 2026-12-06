"use client";

import { Suspense, useLayoutEffect, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { ReportLibrary } from "../../report-library/report-library";
import type { ReportRow } from "../../report-library/report-filter";
import type { readReports } from "../../report-library/report-rows";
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
      if ((state === "failed" || state === "initial") && attempt === 1) {
        if (state === "failed") onPage?.(ROWS.slice(0, 4), false);
        throw new TypeError("Fictional page failure");
      }
      if ((state === "failed" || state === "initial") && attempt > 1)
        await untilReleased(signal);
      onPage?.(ROWS, true);
      return ROWS;
    };
  }, [state]);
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
