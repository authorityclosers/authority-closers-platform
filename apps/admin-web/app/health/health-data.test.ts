import { describe, expect, it } from "vitest";

import { normalizeHealth, rupees, span } from "./health-data";

describe("analysis health data", () => {
  it("defaults every missing field and joins stuck plans and runs", () => {
    const health = normalizeHealth({
      jobs: {
        by_status: { dead_letter: 2 },
        by_stage: { C5: { succeeded: 4 } },
        retried: { C2: 1, C5: 2 },
      },
      stuck: {
        plans: [
          {
            plan_id: "p1",
            recording_id: "r1",
            state: "active",
            budget_expires_at: "2026-10-10T00:00:00Z",
          },
        ],
        unfinished_runs: [
          { run_id: "u1", recording_id: null, state: "running" },
        ],
        calls: [
          {
            event_id: "e1",
            tenant_id: "t1",
            workspace: "Example Sales",
            seller: "Alex Example",
            at: "2026-10-30T01:00:00Z",
            seconds: 45,
            reason: "no_recording",
          },
          {
            event_id: "e2",
            tenant_id: "t1",
            workspace: "Example Sales",
            seller: "Alex Example",
            at: "2026-10-30T02:00:00Z",
            seconds: 60,
            reason: "refused",
          },
        ],
      },
      failed: [
        {
          job_id: "j1",
          stage: "C2",
          code: "provider_timeout",
          retryable: true,
        },
      ],
      cost: {
        estimated_paise: 1250,
        priced_minutes: 10,
        paise_per_minute: 125,
      },
    });
    expect(health.byStatus.dead_letter).toBe(2);
    expect(health.byStatus.succeeded).toBe(0);
    expect(health.byStage).toEqual([
      {
        stage: "C5",
        counts: {
          queued: 0,
          leased: 0,
          retry_wait: 0,
          held: 0,
          succeeded: 4,
          dead_letter: 0,
        },
      },
    ]);
    expect(health.retried).toBe(3);
    expect(health.stuck.map((item) => item.kind)).toEqual([
      "plan",
      "run",
      "call",
      "call",
    ]);
    // A lead call with no recording 30 minutes after it ended (owner order, 30 Oct 2026).
    expect(health.stuck[2]).toMatchObject({
      id: "e1",
      state: "no recording",
      since: "2026-10-30T01:00:00Z",
      workspace: "Example Sales",
      seller: "Alex Example",
      seconds: 45,
    });
    // The phone found this one's recording and the server refused it.
    expect(health.stuck[3]).toMatchObject({
      id: "e2",
      state: "recording refused",
    });
    expect(health.failed[0]).toMatchObject({
      jobId: "j1",
      retryable: true,
      attempts: 0,
    });
    expect(health.cost.paisePerMinute).toBe(125);
    expect(normalizeHealth(undefined).daily).toEqual([]);
  });

  it("reads prompt versions with defaults, and none when the field is missing", () => {
    expect(normalizeHealth({}).versions).toEqual([]);
    const [row, bare] = normalizeHealth({
      versions: [
        {
          prompt_revision: "coaching-v5",
          provider: "google",
          model: "gemini-3.8-pro",
          analyses: 4,
          completed: 3,
          running: 1,
          held: 2,
          failed_steps: 1,
          retried_steps: 2,
          report_p50_ms: 40_000,
          priced_minutes: 12.5,
          paise_per_minute: 125,
        },
        {},
      ],
    }).versions;
    expect(row).toEqual({
      promptRevision: "coaching-v5",
      provider: "google",
      model: "gemini-3.8-pro",
      analyses: 4,
      completed: 3,
      running: 1,
      held: 2,
      failedSteps: 1,
      retriedSteps: 2,
      reportP50: 40_000,
      pricedMinutes: 12.5,
      paisePerMinute: 125,
    });
    expect(bare).toMatchObject({
      promptRevision: null,
      model: null,
      analyses: 0,
      reportP50: null,
      paisePerMinute: null,
    });
  });

  it("formats money in rupees and time in plain units", () => {
    expect(rupees(125)).toBe("₹1.25");
    expect(rupees(null)).toBe("–");
    expect(span(950)).toBe("950 ms");
    expect(span(42_000)).toBe("42 s");
    expect(span(185_000)).toBe("3 min 5 s");
    expect(span(null)).toBe("–");
  });
});
