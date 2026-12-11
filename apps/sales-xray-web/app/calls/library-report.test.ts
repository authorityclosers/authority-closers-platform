import { expect, it } from "vitest";

import { parseSubmissionLibraryPage } from "../acquisition-client";

/** The calls list's strict contract takes the opt-in `report` (include_report=true). */
const ID = "00000000-0000-4000-8000-000000000501";
const row = (extra: Record<string, unknown> = {}) => ({
  submission_id: ID,
  created_at: "2026-12-11T05:00:00Z",
  duration_seconds: 548,
  state: "processing",
  has_report: false,
  display_name: null,
  display_name_revision: 0,
  ...extra,
});
const page = (extra?: Record<string, unknown>) => ({
  submissions: [row(extra)],
  next_cursor: null,
});

it("accepts each call's report state when asked for it", () => {
  expect(
    parseSubmissionLibraryPage(
      page({ report: { id: ID, state: "reading", eta_s: 80 } }),
    ).submissions[0].report,
  ).toEqual({ id: ID, state: "reading", etaSeconds: 80 });
  for (const state of ["ready", "short", "none"])
    expect(
      parseSubmissionLibraryPage(
        page({ report: { id: ID, state, eta_s: null } }),
      ).submissions[0].report?.state,
    ).toBe(state);
});

it("reads as before without it", () => {
  expect("report" in parseSubmissionLibraryPage(page()).submissions[0]).toBe(
    false,
  );
});

it("fails the contract on a report outside it", () => {
  for (const report of [
    null,
    { id: ID, state: "done", eta_s: null },
    { id: ID, state: "reading", eta_s: "soon" },
    { id: null, state: "no_recording", eta_s: null },
    { id: ID, state: "ready", eta_s: null, ready_at: "2026-12-11T05:03:00Z" },
  ])
    expect(() => parseSubmissionLibraryPage(page({ report }))).toThrow();
});
