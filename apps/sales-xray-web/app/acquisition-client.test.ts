import { afterEach, describe, expect, it, vi } from "vitest";
import { parseAcquisitionReport, parseTranscript } from "./report-contract";
import {
  acquisition,
  callHref,
  clearRequestedSubmission,
  AcquisitionError,
  parseAllowance,
  parseEntry,
  parsePolicy,
  parseProgress,
  parseSubmission,
  rememberSubmission,
  requestedSubmissionId,
  savedSubmissionId,
} from "./acquisition-client";
import {
  allowance,
  entry,
  envelope,
  policy,
  progress,
  submissionId,
  recordingId,
  transcript,
} from "../tests/acquisition-fixture";

afterEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

it("accepts additive live-stage metadata from the owner progress read", () => {
  const live = {
    ...progress,
    current_stage: "C4",
    plan_state: "active",
    terminal_state: null,
    stage_progress: [
      {
        stage: "C2",
        state: "completed",
        started_at: "2026-10-10T12:00:00+00:00",
        finished_at: "2026-10-10T12:00:03+00:00",
      },
      { stage: "C4", state: "queued", started_at: null, finished_at: null },
    ],
  };
  // The original contract is unchanged; the additive timeline is kept for the
  // progress screen. Missing historical timestamps do not break the read.
  expect(parseProgress(live, parseSubmission(progress))).toEqual({
    ...parseProgress(progress, parseSubmission(progress)),
    current_stage: "C4",
    terminal_state: null,
    stage_progress: [
      {
        stage: "C2",
        state: "completed",
        started_at: "2026-10-10T12:00:00+00:00",
        finished_at: "2026-10-10T12:00:03+00:00",
      },
      { stage: "C4", state: "queued", started_at: null, finished_at: null },
    ],
  });
});

it("drops malformed live-stage fields instead of failing the read", () => {
  const odd = parseProgress(
    {
      ...progress,
      current_stage: "C9",
      terminal_state: "maybe",
      stage_progress: [
        { stage: "C2", state: "completed", started_at: "yesterday" },
        { stage: "X", state: "completed" },
        "not a row",
      ],
    },
    parseSubmission(progress),
  );
  expect(odd.current_stage).toBeUndefined();
  expect(odd.terminal_state).toBeUndefined();
  expect(odd.stage_progress).toEqual([
    { stage: "C2", state: "completed", started_at: null, finished_at: null },
  ]);
  // Older servers send none of them.
  expect(
    parseProgress(progress, parseSubmission(progress)).stage_progress,
  ).toBeUndefined();
});

it("binds the retry status to the saved source and rejects contradictory facts", () => {
  const failed = {
    ...progress,
    run_state: "failed",
    minute_state: "released",
    retry_available: true,
  };
  expect(parseProgress(failed, parseSubmission(progress))).toMatchObject({
    recording_id: recordingId,
    run_state: "failed",
    minute_state: "released",
    retry_available: true,
  });
  for (const change of [
    { run_state: "invented" },
    { run_state: "done" },
    { minute_state: "charged_twice" },
    { run_state: "working", retry_available: true },
  ])
    expect(() =>
      parseProgress({ ...failed, ...change }, parseSubmission(progress)),
    ).toThrow();
});
describe("acquisition permission recovery", () => {
  const path = `/submissions/${submissionId}/plan`;
  const allowanceDetail =
    "This recording's approved provider allowance is used.";

  it("keeps sign-in recovery specific to 401", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("", { status: 401 })),
    );
    await expect(acquisition(path)).rejects.toMatchObject({
      status: 401,
      message: expect.stringContaining("guest session is no longer active"),
    });
  });

  it.each(["", "/quote"])(
    "translates the exact plan%s allowance denial",
    async (suffix) => {
      const fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: allowanceDetail }), {
          status: 403,
        }),
      );
      vi.stubGlobal("fetch", fetch);
      await expect(
        acquisition(path + suffix, { method: "POST" }),
      ).rejects.toMatchObject({
        status: 403,
        message: expect.stringContaining(
          "This analysis allowance has been used",
        ),
      });
      expect(
        new AcquisitionError(403, "provider_allowance_used").message,
      ).not.toContain("review its approval");
      expect(fetch).toHaveBeenCalledOnce();
      expect(fetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          method: "POST",
        }),
      );
    },
  );

  it.each([
    JSON.stringify({
      detail:
        "Your remaining trial minutes are not enough for this recording. Contact AC for more access.",
    }),
  ])("explains an insufficient remaining trial allowance", async (body) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(body, { status: 403 })),
    );
    await expect(
      acquisition(`/submissions/${submissionId}/source`, { method: "PUT" }),
    ).rejects.toMatchObject({
      status: 403,
      reason: "trial_allowance_insufficient",
      message: expect.stringContaining("remaining analysis minutes"),
    });
  });

  it.each([
    [
      "Your free trial has ended. Contact AC for more access.",
      "trial_ended",
      "Your free trial has ended.",
    ],
    // A server before v1.98 said "free month": still the trial's end.
    [
      "Your free month has ended. Contact AC for more access.",
      "trial_ended",
      "Your free trial has ended.",
    ],
    [
      "You've used your 3 free hours. Contact AC for more access.",
      "trial_used",
      "You've used your 3 free hours.",
    ],
  ])("says how the free trial ended: %s", async (detail, reason, shown) => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ detail }), { status: 403 }),
        ),
    );
    await expect(
      acquisition(`/submissions/${submissionId}/source`, { method: "PUT" }),
    ).rejects.toMatchObject({
      status: 403,
      reason,
      message: expect.stringContaining(shown),
    });
    expect(
      new AcquisitionError(403, reason as "trial_ended").message,
    ).toContain("Contact AC for more access.");
  });

  it.each([
    JSON.stringify({ detail: "private-provider-context" }),
    JSON.stringify({ detail: `${allowanceDetail} private-provider-context` }),
    JSON.stringify([{ detail: allowanceDetail }]),
    "<html>private-provider-context</html>",
    "null",
  ])(
    "uses controlled plan copy for an unknown or malformed denial %#",
    async (body) => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(new Response(body, { status: 403 })),
      );
      await expect(acquisition(path)).rejects.toMatchObject({
        status: 403,
        message: new AcquisitionError(403, "plan_permission").message,
      });
    },
  );

  it("translates the exact allowance denial on Try again", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: allowanceDetail }), {
          status: 403,
        }),
      ),
    );
    await expect(
      acquisition(`/submissions/${submissionId}/retry`, { method: "POST" }),
    ).rejects.toMatchObject({
      status: 403,
      reason: "provider_allowance_used",
      message: new AcquisitionError(403, "provider_allowance_used").message,
    });
  });

  it("keeps the generic access copy for any other denial on Try again", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: "private-provider-context" }), {
          status: 403,
        }),
      ),
    );
    await expect(
      acquisition(`/submissions/${submissionId}/retry`, { method: "POST" }),
    ).rejects.toMatchObject({
      status: 403,
      reason: undefined,
      message: new AcquisitionError(403).message,
    });
  });

  it("does not infer an allowance denial outside the plan endpoints", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: allowanceDetail }), {
          status: 403,
        }),
      ),
    );
    await expect(
      acquisition(`/submissions/${submissionId}`),
    ).rejects.toMatchObject({
      status: 403,
      message: new AcquisitionError(403).message,
    });
  });

  it("says a call over the limit is too long, not an access problem (bug report 201)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            detail:
              "This recording is longer than 60 minutes, the longest call Sales XRay analyses. Split it and try again.",
          }),
          { status: 403 },
        ),
      ),
    );
    await expect(
      acquisition(`/submissions/${submissionId}/source`, { method: "PUT" }),
    ).rejects.toMatchObject({
      status: 403,
      reason: "call_too_long",
      message: expect.stringContaining(
        "This recording is longer than 60 minutes",
      ),
    });
  });

  it("knows a recording that is already on another call, and no other 409", async () => {
    const answer = (detail: string) =>
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValue(
            new Response(JSON.stringify({ detail }), { status: 409 }),
          ),
      );
    const start = () =>
      acquisition(`/submissions/${submissionId}/plan`, { method: "POST" });
    answer(
      "This recording is already on another of your calls. Tap Analyse the call to analyse it again.",
    );
    await expect(start()).rejects.toMatchObject({
      status: 409,
      reason: "same_recording",
      message:
        "This recording is already on another of your calls. Tap Analyse the call to analyse it again.",
    });
    answer("private infrastructure detail");
    await expect(start()).rejects.toMatchObject({
      status: 409,
      reason: undefined,
      message: new AcquisitionError(409).message,
    });
  });

  it("preserves the server request reference without exposing arbitrary denial text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({ detail: "private infrastructure detail" }),
            {
              status: 403,
              headers: { "x-request-id": "req-safe-123" },
            },
          ),
        ),
      ),
    );
    let error: AcquisitionError | undefined;
    try {
      await acquisition(path);
    } catch (value) {
      error = value as AcquisitionError;
    }
    expect(error).toMatchObject({
      requestId: "req-safe-123",
      message: expect.stringContaining("Request reference: req-safe-123"),
    });
    expect(error?.message).not.toContain("private infrastructure detail");
  });

  it.each([
    [
      "The audio length could not be verified. Try another file.",
      "source_verification",
      "We couldn’t read this recording’s audio. Try an MP3 or M4A copy",
    ],
    [
      "Choose an audio or video file up to 100 MB and accept the current upload terms.",
      "source_invalid",
      "Choose one bounded audio file and accept the current upload terms.",
    ],
    [
      "The complete recording was not received.",
      "source_incomplete",
      "The complete recording was not received.",
    ],
    [
      "The recording could not be verified in private storage.",
      "source_storage",
      "The recording could not be verified in private storage.",
    ],
    // A refused file says why, never "Check your connection" (bug report 201).
    [
      "Choose a supported audio or video file up to 100 MB.",
      "source_unsupported",
      "This file type can’t be read. Choose an MP3 or M4A copy of the call.",
    ],
    [
      "Choose an audio or video file up to 100 MB.",
      "source_too_big",
      "This file is too big: the most is 100 MB.",
    ],
    [
      "This file has no sound track.",
      "source_silent",
      "This file has no sound.",
    ],
  ] as const)(
    "translates a controlled source denial (%s)",
    async (detail, reason, copy) => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          new Response(JSON.stringify({ detail }), {
            status: 422,
            headers: { "x-request-id": "req-source-123" },
          }),
        ),
      );
      await expect(
        acquisition(`/submissions/${submissionId}/source`),
      ).rejects.toMatchObject({
        status: 422,
        reason,
        requestId: "req-source-123",
        message: expect.stringContaining(copy),
      });
    },
  );
});

it("validates the earlier-report signal and builds a same-page call link", () => {
  const upload = {
    submission_id: submissionId,
    recording_id: recordingId,
    source_sha256: "0".repeat(64),
  };
  expect(
    parseSubmission({ ...upload, earlier_report_submission_id: submissionId })
      .earlierReportSubmissionId,
  ).toBe(submissionId);
  expect(parseSubmission(upload).earlierReportSubmissionId).toBeNull();
  expect(() =>
    parseSubmission({ ...upload, earlier_report_submission_id: "not-a-uuid" }),
  ).toThrow();
  expect(callHref(submissionId, "/?new=1")).toBe(
    `/analysis/calls/${submissionId}`,
  );
});
describe("acquisition source-bound presentation", () => {
  it("preserves the full overview and mixed-script evidence through the v2 projection", () => {
    const parsed = parseAcquisitionReport(
      envelope,
      { submissionId, recordingId },
      parseTranscript(transcript, transcript.source_sha256),
    );
    expect(parsed.claimed).toBe(false);
    expect(parsed.report.overview).toEqual(envelope.report.content.overview);
    expect(parsed.report.report_sections).toEqual([]);
    expect(parsed.report.strengths).toEqual(envelope.report.content.strengths);
    // An envelope from a server without labels still opens (C1 is additive).
    expect(parsed.label).toBeNull();
  });
  it("opens a report envelope that carries the C1 call name", () => {
    const parsed = parseAcquisitionReport(
      { ...envelope, display_name: "Renewal review", display_name_revision: 5 },
      { submissionId, recordingId },
      parseTranscript(transcript, transcript.source_sha256),
    );
    expect(parsed.label).toEqual({
      displayName: "Renewal review",
      revision: 5,
    });
    expect(() =>
      parseAcquisitionReport(
        { ...envelope, display_name: "Half present" },
        { submissionId, recordingId },
        parseTranscript(transcript, transcript.source_sha256),
      ),
    ).toThrow("report_envelope_label");
  });
  it.each([
    "source",
    "recording",
    "submission",
    "transcript",
    "numeric",
    "quote",
  ])("rejects a mismatched %s without presenting a report", (kind) => {
    const value = structuredClone(envelope);
    if (kind === "source") value.source_sha256 = "a".repeat(64);
    if (kind === "recording") value.recording_id = submissionId;
    if (kind === "submission") value.submission_id = recordingId;
    if (kind === "transcript") value.transcript_revision = "another-revision";
    if (kind === "numeric") value.report.numeric_publication = true;
    if (kind === "quote")
      value.report.content.strengths[0].evidence[0].quote =
        "An invented quotation";
    expect(() =>
      parseAcquisitionReport(
        value,
        { submissionId, recordingId },
        parseTranscript(transcript, transcript.source_sha256),
      ),
    ).toThrow();
  });
  it("rejects forged quota, paid upload policy and mismatched progress", () => {
    expect(parseAllowance(allowance).available_seconds).toBe(6000);
    // Audited minute grants can lift a balance above the advertised trial.
    expect(
      parseAllowance({
        allowance_seconds: 39600,
        committed_seconds: 3120,
        available_seconds: 36480,
      }).available_seconds,
    ).toBe(36480);
    expect(
      parsePolicy({ ...policy, maximum_file_bytes: 100_000_000 })
        .maximum_file_bytes,
    ).toBe(100_000_000);
    expect(
      parsePolicy({
        ...policy,
        privacy_details:
          "Approved service providers may process the recording.",
      }).privacy_details,
    ).toContain("Approved service providers");
    expect(() =>
      parsePolicy({ ...policy, maximum_file_bytes: 100_000_000 + 1 }),
    ).toThrow();
    expect(parseEntry(entry).site_key).toBe(entry.site_key);
    expect(() =>
      parseAllowance({ ...allowance, available_seconds: 5999 }),
    ).toThrow();
    expect(() => parsePolicy({ ...policy, max_cost_paise: 1 })).toThrow();
    expect(
      parsePolicy({ ...policy, retention_days: 3650 }).retention_days,
    ).toBe(3650);
    expect(() => parsePolicy({ ...policy, retention_days: 3651 })).toThrow();
    const kept = parsePolicy({
      ...policy,
      retention_days: 3650,
      retention_mode: "until_deleted",
      privacy_details:
        "AC keeps your recording, transcript and report privately until you delete the call or ask us to delete it.",
    });
    expect(kept.retention_mode).toBe("until_deleted");
    expect(kept.privacy_details).toContain("until you delete the call");
    expect(parsePolicy(policy).retention_mode).toBeUndefined();
    expect(() =>
      parseProgress(
        { ...progress, source_sha256: "a".repeat(64) },
        parseSubmission(progress),
      ),
    ).toThrow();
  });
  it("remembers only a UUID and rejects injected paths", () => {
    rememberSubmission(submissionId);
    expect(localStorage.length).toBe(1);
    expect(savedSubmissionId()).toBe(submissionId);
    localStorage.setItem(
      "ac.xray.submission.v1",
      "https://other.example/private",
    );
    expect(savedSubmissionId()).toBeNull();
  });
  it("uses a validated call selector and clears it without losing other navigation state", () => {
    window.history.replaceState(
      { marker: true },
      "",
      `/?call=${submissionId}&view=report#overview`,
    );
    expect(requestedSubmissionId()).toBe(submissionId);
    clearRequestedSubmission();
    expect(window.location.search).toBe("?view=report");
    expect(window.location.hash).toBe("#overview");
    expect(window.history.state).toEqual({ marker: true });
    window.history.replaceState(
      null,
      "",
      "/?call=https://other.example/private",
    );
    expect(requestedSubmissionId()).toBeNull();
  });
  it("keeps historical consumption visible when the server reduces the trial to sixty minutes", () => {
    expect(
      parseAllowance({
        allowance_seconds: 3600,
        committed_seconds: 4000,
        available_seconds: 0,
      }),
    ).toEqual({
      allowance_seconds: 3600,
      committed_seconds: 4000,
      available_seconds: 0,
    });
  });
  it("accepts the explicit unlimited internal tester allowance", () => {
    expect(
      parseAllowance({
        allowance_seconds: 3600,
        committed_seconds: 7200,
        available_seconds: 0,
        unlimited: true,
      }),
    ).toEqual({
      allowance_seconds: 3600,
      committed_seconds: 7200,
      available_seconds: 0,
      unlimited: true,
    });
    expect(() =>
      parseAllowance({
        allowance_seconds: 3600,
        committed_seconds: 7200,
        available_seconds: 0,
        unlimited: "true",
      }),
    ).toThrow();
  });
  it("accepts the authenticated learner entry without enabling a guest challenge", () => {
    const accountEntry = {
      ...entry,
      auth_mode: "account",
      site_key: null,
      challenge_action: null,
    };
    expect(parseEntry(accountEntry)).toMatchObject({
      enabled: true,
      site_key: null,
      challenge_action: null,
    });
    expect(() => parseEntry({ ...entry, site_key: null })).toThrow();
    expect(() => parseEntry({ ...accountEntry, auth_mode: "guest" })).toThrow();
    expect(() =>
      parseEntry({ ...accountEntry, site_key: entry.site_key }),
    ).toThrow();
    // The three-hour trial is an entry (owner, 13 Nov 2026); past it, none.
    expect(
      parseEntry({ ...accountEntry, allowance_seconds: 10_800 })
        .allowance_seconds,
    ).toBe(10_800);
    expect(
      parseEntry({ ...entry, allowance_seconds: 10_800 }).allowance_seconds,
    ).toBe(10_800);
    expect(() =>
      parseEntry({ ...accountEntry, allowance_seconds: 10_801 }),
    ).toThrow();
  });
});

it("accepts a two-hour policy while preserving smaller approved limits", () => {
  expect(
    parsePolicy({ ...policy, maximum_call_seconds: 7200 }).maximum_call_seconds,
  ).toBe(7200);
  expect(parsePolicy(policy).maximum_call_seconds).toBe(
    policy.maximum_call_seconds,
  );
  expect(() =>
    parsePolicy({ ...policy, maximum_call_seconds: 7201 }),
  ).toThrow();
});

it("names a release hold as an update, not paused analysis", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(
        "Authority Closers production is completing a reviewed release.",
        {
          status: 503,
          headers: {
            "content-type": "text/plain",
            "retry-after": "30",
            "x-authority-closers-route": "release-hold-production",
          },
        },
      ),
    ),
  );
  const failed = await acquisition("/submissions", {
    method: "POST",
    body: "{}",
  }).catch((error: unknown) => error);
  expect(failed).toBeInstanceOf(AcquisitionError);
  expect(failed).toMatchObject({ status: 503, reason: "release_hold" });
  expect(String((failed as Error).message)).toContain("Sales XRay is updating");
});

it("says upload checking is down when the server's audio checker is down", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ detail: "Upload checking is down, we're on it." }),
          { status: 503, headers: { "x-request-id": "req-down-1" } },
        ),
      ),
  );
  const failed = await acquisition(`/submissions/${submissionId}/source`).catch(
    (error: unknown) => error,
  );
  expect(failed).toMatchObject({
    status: 503,
    reason: "upload_checking_down",
    requestId: "req-down-1",
  });
  const message = String((failed as Error).message);
  expect(message).toContain("Upload checking is down, we're on it.");
  expect(message).not.toContain("Try another file");
});
