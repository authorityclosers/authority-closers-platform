import { describe, expect, it } from "vitest";
import {
  encodeConversationId,
  parseAcquisitionReport,
  parseJobResponse,
  parseJobStatus,
  parseSavedRecordings,
  parseTranscript,
  REPORT_REVIEW_STATUS,
  ReportContractError,
  type ReportCitation,
  type SalesReport,
} from "./report-contract";
import overviewFixture from "../tests/fixtures/dipak-overview.json";
import { getReportUiCopy } from "./report-ui-copy";

const sourceSha256 = "00".repeat(32);
const binding = { sourceSha256, durationMs: 4_000 };
const citation: ReportCitation = { doc: "Doc-1", sections: ["source section"] };
const transcript = {
  source_sha256: sourceSha256,
  revision: "scribe-test-r1",
  timebase_id: "1ms",
  duration_ms: 4_000,
  segments: [
    {
      id: "s1",
      speaker_id: "speaker-1",
      start_ms: 1_000,
      end_ms: 2_200,
      text: "Let us agree on the next step.",
    },
  ],
};

function validReport(): SalesReport {
  return {
    summary: "A source-bound draft.",
    strengths: [],
    missed_opportunities: [],
    improvements: [],
    objection_analysis: [],
    closing_analysis: [],
    verdict: "Try one clearer next step.",
    review_status: REPORT_REVIEW_STATUS,
    source_label: "Server-derived source-bound draft",
    source_sha256: sourceSha256,
    transcript_revision: "scribe-test-r1",
    dimensions: Array.from({ length: 8 }, (_, index) => ({
      dimension_id: `dimension-${index + 1}`,
      label: `Dimension ${index + 1}`,
      status: "unknown",
      observation: "Insufficient evidence.",
      citations: [citation],
    })),
    report_sections: Array.from({ length: 9 }, (_, index) => ({
      number: index + 1,
      title: `Report section ${index + 1}`,
      required: "Keep this grounded in the call.",
      citations: [citation],
    })),
  };
}

function job(report: unknown = validReport()) {
  return {
    id: "run-1",
    state: "completed",
    message: "Report ready.",
    report,
  };
}

describe("CallStudio report contract", () => {
  it("resolves every populated legacy reference at the end of a long transcript without changing the report", () => {
    const original = overviewFixture.transcript;
    const expected = parseJobResponse(job(overviewFixture.report), {
      sourceSha256: original.source_sha256,
      durationMs: original.duration_ms,
      transcript: parseTranscript(original, original.source_sha256),
    });
    const source = parseTranscript(
      {
        ...original,
        segments: [
          ...Array.from(
            { length: 20000 - original.segments.length },
            (_, i) => ({
              id: `padding-${i}`,
              speaker_id: null,
              start_ms: 0,
              end_ms: 1,
              text: "Fictional padding only.",
            }),
          ),
          ...original.segments,
        ],
      },
      original.source_sha256,
    );
    expect(
      parseJobResponse(job(overviewFixture.report), {
        sourceSha256: source.source_sha256,
        durationMs: source.duration_ms,
        transcript: source,
      }),
    ).toEqual(expected);
  });

  it("rechecks source quotes on each read when segment IDs remain the same after withholding", () => {
    const report = {
      ...validReport(),
      summary_evidence: [
        {
          segment_id: "s1",
          quote: "agree on the next step",
          start_ms: 1000,
          end_ms: 2200,
        },
      ],
    };
    const original = parseTranscript(transcript, sourceSha256);
    expect(
      parseJobResponse(job(report), { ...binding, transcript: original })
        .report,
    ).toEqual(report);
    const withheld = parseTranscript(
      {
        ...transcript,
        segments: transcript.segments.map((s) => ({
          ...s,
          text: "[Withheld for privacy]",
        })),
      },
      sourceSha256,
    );
    expect(() =>
      parseJobResponse(job(report), { ...binding, transcript: withheld }),
    ).toThrow("report_summary_evidence_0_quote_mismatch");
    const safeReport = {
      ...report,
      summary_evidence: [
        { ...report.summary_evidence[0], quote: "[Withheld for privacy]" },
      ],
    };
    expect(
      parseJobResponse(job(safeReport), { ...binding, transcript: withheld })
        .report,
    ).toEqual(safeReport);
    expect(
      parseJobResponse(job(report), { ...binding, transcript: original })
        .report,
    ).toEqual(report);
  });

  it.each(["summary_evidence", "verdict_evidence", "overview", "story"])(
    "opens older reports with null %s as an honest absent optional field",
    (field) => {
      const parsed = parseJobResponse(
        job({ ...validReport(), [field]: null }),
        { ...binding, transcript: parseTranscript(transcript, sourceSha256) },
      );
      expect(parsed.report).toEqual(validReport());
      expect(Object.hasOwn(parsed.report!, field)).toBe(false);
    },
  );

  it("normalizes nullable dimension metadata without assigning a skill state", () => {
    const report = validReport();
    const parsed = parseJobResponse(
      job({
        ...report,
        dimensions: report.dimensions.map((dimension) => ({
          ...dimension,
          evidence: null,
          call_state: null,
        })),
      }),
      binding,
    );
    expect(parsed.report).toEqual(report);
    expect(
      parsed.report?.dimensions.every((d) => !Object.hasOwn(d, "call_state")),
    ).toBe(true);
  });

  it("still requires literal evidence for a positive call state beside null metadata", () => {
    const report = validReport();
    const dimensions = report.dimensions.map((dimension) => ({
      ...dimension,
      status: "observed",
      evidence: null,
      call_state: "strongly_demonstrated",
    }));
    expect(() =>
      parseJobResponse(job({ ...report, dimensions }), binding),
    ).toThrow("report_call_state_invalid");
  });

  it.each(["summary_evidence", "verdict_evidence"] as const)(
    "accepts 1–3 source-bound %s refs and leaves legacy reports unchanged",
    (field) => {
      const evidence = {
        segment_id: "s1",
        quote: "agree on the next step",
        start_ms: 1000,
        end_ms: 2200,
      };
      const source = {
        ...binding,
        transcript: parseTranscript(transcript, sourceSha256),
      };
      for (const count of [1, 2, 3]) {
        const report = {
          ...validReport(),
          [field]: Array(count).fill(evidence),
        };
        expect(parseJobResponse(job(report), source).report?.[field]).toEqual(
          report[field],
        );
      }
      expect(parseJobResponse(job(validReport()), source).report).toEqual(
        validReport(),
      );
      for (const refs of [
        [],
        Array(4).fill(evidence),
        [{ ...evidence, start_ms: -1 }],
        [{ ...evidence, end_ms: binding.durationMs + 1 }],
        [{ ...evidence, segment_id: "missing" }],
        [{ ...evidence, quote: "Invented quote." }],
      ]) {
        expect(() =>
          parseJobResponse(job({ ...validReport(), [field]: refs }), source),
        ).toThrow(ReportContractError);
      }
    },
  );

  it("accepts a source-bound partial dimension without changing legacy reports", () => {
    const report = validReport();
    report.dimensions[0] = {
      ...report.dimensions[0]!,
      status: "partial",
      evidence: [
        {
          segment_id: "s1",
          quote: "agree on the next step",
          start_ms: 1000,
          end_ms: 2200,
        },
      ],
    };
    const source = {
      ...binding,
      transcript: parseTranscript(transcript, sourceSha256),
    };
    expect(
      parseJobResponse(job(report), source).report?.dimensions[0]?.status,
    ).toBe("partial");
    expect(parseJobResponse(job(validReport()), binding).report).toEqual(
      validReport(),
    );
    report.dimensions[0].evidence = [];
    expect(() => parseJobResponse(job(report), source)).toThrow(
      "report_dimension_0_evidence_required",
    );
  });

  it("accepts a cited skill without a note, never an uncited one", () => {
    const report = validReport();
    report.dimensions[0] = {
      ...report.dimensions[0]!,
      status: "observed",
      observation: "",
      evidence: [
        {
          segment_id: "s1",
          quote: "agree on the next step",
          start_ms: 1000,
          end_ms: 2200,
        },
      ],
    };
    const source = {
      ...binding,
      transcript: parseTranscript(transcript, sourceSha256),
    };
    expect(
      parseJobResponse(job(report), source).report?.dimensions[0]?.observation,
    ).toBe("");
    report.dimensions[0] = {
      ...validReport().dimensions[0]!,
      observation: "",
    };
    expect(() => parseJobResponse(job(report), source)).toThrow(
      "report_dimension_0_observation_invalid",
    );
  });

  it("does not default required content or source pins alongside null optional metadata", () => {
    const report = {
      ...validReport(),
      summary_evidence: null,
      verdict_evidence: null,
      story: null,
    };
    for (const field of [
      "summary",
      "verdict",
      "source_sha256",
      "transcript_revision",
    ]) {
      expect(() =>
        parseJobResponse(job({ ...report, [field]: null }), binding),
      ).toThrow(ReportContractError);
    }
  });

  it("accepts a v7 conflicted dimension with cited transcript evidence", () => {
    const report = validReport();
    report.dimensions[0] = {
      ...report.dimensions[0]!,
      status: "conflicted",
      evidence: [
        {
          segment_id: "s1",
          quote: "agree on the next step",
          start_ms: 1000,
          end_ms: 2200,
        },
      ],
    };
    const source = {
      ...binding,
      transcript: parseTranscript(transcript, sourceSha256),
    };
    expect(
      parseJobResponse(job(report), source).report?.dimensions[0]?.status,
    ).toBe("conflicted");
  });

  it.each(["en", "hi", "mr", "en-hi-mixed"] as const)(
    "provides partial copy in %s",
    (language) => {
      expect(getReportUiCopy(language).factorStatus.partial).toBeTruthy();
      expect(getReportUiCopy("en").factorStatus.partial).toBe("Partly seen");
    },
  );

  it("accepts the nullable server hold without changing report source checks", () => {
    const payload = { ...job(), execution_hold: null };
    expect(parseJobResponse(payload, binding).report).toBeDefined();
    expect(() =>
      parseJobResponse(payload, { ...binding, sourceSha256: "11".repeat(32) }),
    ).toThrow("report_source_mismatch");
    expect(
      parseJobStatus({
        ...job(null),
        execution_hold: "account_profile_required",
      }).executionHold,
    ).toBe("account_profile_required");
    expect(() =>
      parseJobStatus({ ...job(null), execution_hold: "untrusted_hold" }),
    ).toThrow("job_execution_hold_invalid");
  });

  it.each(["rating", "still_rating", "delayed", "not_rated"])(
    "keeps a source-bound saved report when the rating is %s",
    (status) => {
      const startedAt =
        status === "not_rated" ? null : "2026-12-15T00:00:00+00:00";
      const payload = {
        ...job(),
        recording_id: "recording-1",
        brain4_status: status,
        brain4_started_at: startedAt,
      };
      const expected = { runId: "run-1", recordingId: "recording-1" };
      expect(parseJobStatus(payload, expected).id).toBe(expected.runId);
      expect(parseJobResponse(payload, binding)).toMatchObject({
        report: validReport(),
        brain4Rating: {
          brain4: null,
          brain4Status: status,
          brain4StartedAt: startedAt,
        },
      });
      expect(() =>
        parseJobStatus({ ...payload, unexpected: true }, expected),
      ).toThrow("job_unknown_field");
      expect(() =>
        parseJobResponse(payload, {
          ...binding,
          sourceSha256: "11".repeat(32),
        }),
      ).toThrow("report_source_mismatch");
    },
  );

  it("projects all 18 skills on a saved, source-bound run report", () => {
    const payload = {
      ...job(),
      brain4: {
        status: "beta",
        version: "brain4-review/1",
        dimensions: Array.from({ length: 18 }, (_, index) => ({
          id: `D${String(index + 1).padStart(2, "0")}`,
          label: `Skill ${index + 1}`,
          rating: 3,
        })),
      },
      brain4_status: "saved",
      brain4_started_at: null,
    };
    const parsed = parseJobResponse(payload, { ...binding, transcript });
    expect(parsed.report?.summary).toBe(validReport().summary);
    expect(parsed.brain4Rating?.brain4?.dimensions).toHaveLength(18);
  });

  it("validates recovery metadata on legacy saved-run reports", () => {
    const recovery = {
      version: 1,
      validation_state: "revalidated",
      provider_calls: 0,
      human_approved: false,
      official_score: false,
    };
    expect(parseJobResponse({ ...job(), recovery }, binding).recovery).toEqual(
      recovery,
    );
    expect(() =>
      parseJobResponse(
        { ...job(), recovery: { ...recovery, human_approved: true } },
        binding,
      ),
    ).toThrow("report_recovery_human_approved_invalid");
  });

  it("normalizes a strict report without practice or model review text", () => {
    const parsed = parseJobResponse(job(), binding);
    expect(parsed.report?.review_status).toBe(REPORT_REVIEW_STATUS);
    expect(parsed.report?.strengths).toEqual([]);
    expect(parsed.report?.source_sha256).toBe(sourceSha256);
  });

  it("rejects a report whose source hash differs from the selected file", () => {
    expect(() =>
      parseJobResponse(
        job({ ...validReport(), source_sha256: "11".repeat(32) }),
        binding,
      ),
    ).toThrowError(new ReportContractError("report_source_mismatch"));
  });

  it("rejects evidence outside the selected recording duration", () => {
    const report = validReport();
    report.strengths = [
      {
        title: "Late evidence",
        explanation: "This should not render.",
        evidence: [
          {
            segment_id: "s1",
            quote: "outside the file",
            start_ms: 3_900,
            end_ms: 4_001,
          },
        ],
      },
    ];
    expect(() => parseJobResponse(job(report), binding)).toThrow(
      "report_strength_0_evidence_0_end_ms_out_of_range",
    );
  });

  it("rejects unknown fields and a provider supplied review status", () => {
    expect(() =>
      parseJobResponse(job({ ...validReport(), extra: "untrusted" }), binding),
    ).toThrow("report_unknown_field");
    expect(() =>
      parseJobResponse(
        job({ ...validReport(), review_status: "approved" }),
        binding,
      ),
    ).toThrow("report_review_status_invalid");
  });

  it("binds report evidence to the native transcript span and revision", () => {
    const report = validReport();
    report.strengths = [
      {
        title: "A clear next step",
        explanation: "The seller named the next step.",
        evidence: [
          {
            segment_id: "s1",
            quote: "agree on the next step",
            start_ms: 1_100,
            end_ms: 2_000,
          },
        ],
      },
    ];
    const parsed = parseJobResponse(job(report), {
      sourceSha256,
      durationMs: transcript.duration_ms,
      transcript: parseTranscript(transcript, sourceSha256),
    });
    expect(parsed.report?.transcript_revision).toBe("scribe-test-r1");

    expect(() =>
      parseJobResponse(
        job({
          ...report,
          strengths: [
            {
              ...report.strengths[0],
              evidence: [
                {
                  ...report.strengths[0].evidence[0],
                  quote: "not in the native segment",
                },
              ],
            },
          ],
        }),
        {
          sourceSha256,
          durationMs: transcript.duration_ms,
          transcript: parseTranscript(transcript, sourceSha256),
        },
      ),
    ).toThrow("report_strength_0_evidence_0_quote_mismatch");
  });

  it("preserves optional dimension evidence separately from legacy citations", () => {
    const report = validReport();
    report.dimensions[0] = {
      ...report.dimensions[0]!,
      status: "observed",
      evidence: [
        {
          segment_id: "s1",
          quote: "agree on the next step",
          start_ms: 1_000,
          end_ms: 2_200,
        },
      ],
    };
    report.dimensions[1] = {
      ...report.dimensions[1]!,
      status: "unknown",
      evidence: [],
    };

    const parsed = parseJobResponse(job(report), {
      sourceSha256,
      durationMs: transcript.duration_ms,
      transcript: parseTranscript(transcript, sourceSha256),
    });

    expect(parsed.report?.dimensions[0]?.evidence).toEqual([
      {
        segment_id: "s1",
        quote: "agree on the next step",
        start_ms: 1_000,
        end_ms: 2_200,
      },
    ]);
    expect(parsed.report?.dimensions[0]?.citations).toEqual([citation]);
    expect(parsed.report?.dimensions[1]?.evidence).toEqual([]);
    expect(parsed.report?.dimensions[2]).not.toHaveProperty("evidence");
  });

  it("requires a provided evidence array for observed and conflicted dimensions", () => {
    const legacy = validReport();
    legacy.dimensions[0] = { ...legacy.dimensions[0]!, status: "observed" };
    const legacyParsed = parseJobResponse(job(legacy), binding);
    expect(legacyParsed.report?.dimensions[0]?.status).toBe("observed");
    expect(legacyParsed.report?.dimensions[0]).not.toHaveProperty("evidence");

    for (const status of ["observed", "conflicted"]) {
      const report = validReport();
      report.dimensions[0] = {
        ...report.dimensions[0]!,
        status,
        evidence: [],
      };
      expect(() => parseJobResponse(job(report), binding)).toThrow(
        "report_dimension_0_evidence_required",
      );
    }
  });

  it("rejects invalid dimension evidence IDs, quotes and non-native timings", () => {
    const base = validReport();
    const evidence = {
      segment_id: "s1",
      quote: "agree on the next step",
      start_ms: 1_000,
      end_ms: 2_200,
    };
    const bound = {
      sourceSha256,
      durationMs: transcript.duration_ms,
      transcript: parseTranscript(transcript, sourceSha256),
    };

    const unknownSegment = structuredClone(base);
    unknownSegment.dimensions[0]!.evidence = [
      { ...evidence, segment_id: "missing-segment" },
    ];
    expect(() => parseJobResponse(job(unknownSegment), bound)).toThrow(
      "report_dimension_0_evidence_0_segment_unknown",
    );

    const invalidId = structuredClone(base);
    invalidId.dimensions[0]!.evidence = [
      { ...evidence, segment_id: "../unsafe" },
    ];
    expect(() => parseJobResponse(job(invalidId), binding)).toThrow(
      "report_dimension_0_evidence_0_segment_id_invalid",
    );

    const invalidQuote = structuredClone(base);
    invalidQuote.dimensions[0]!.evidence = [
      { ...evidence, quote: "not in the native segment" },
    ];
    expect(() => parseJobResponse(job(invalidQuote), bound)).toThrow(
      "report_dimension_0_evidence_0_quote_mismatch",
    );

    const nonNativeTiming = structuredClone(base);
    nonNativeTiming.dimensions[0]!.evidence = [
      { ...evidence, start_ms: 1_100, end_ms: 2_100 },
    ];
    expect(() => parseJobResponse(job(nonNativeTiming), bound)).toThrow(
      "report_dimension_0_evidence_0_segment_timing_mismatch",
    );
  });

  it("parses bounded saved recordings and rejects unsafe path IDs", () => {
    const parsed = parseSavedRecordings({
      recordings: [
        {
          id: "recording-1",
          state: "completed",
          source_revision: "source-1",
          source_sha256: sourceSha256,
          source_bytes: 128,
          content_type: "audio/wav",
          created_at: "2026-09-13T00:00:00Z",
          latest_run: {
            id: "run-1",
            state: "completed",
            recipe_revision: "recipe-1",
            provider_calls: 0,
            has_report: true,
          },
          has_report: true,
        },
      ],
    });
    expect(parsed.recordings[0]?.latest_run?.has_report).toBe(true);
    expect(encodeConversationId("recording-1", "recording_id")).toBe(
      "recording-1",
    );
    expect(() => encodeConversationId("../../other", "recording_id")).toThrow(
      "recording_id_invalid",
    );
  });
});

function previewEnvelope() {
  const {
    report_sections: _sections,
    source_sha256,
    transcript_revision,
    source_label,
    review_status,
    ...content
  } = validReport();
  void _sections;
  content.strengths = ["First visible strength", "Second visible strength"].map(
    (title) => ({
      title,
      explanation: "A complete explanation.",
      evidence: [
        {
          segment_id: "s1",
          quote: "Let us agree on the next step.",
          start_ms: 1000,
          end_ms: 2200,
        },
      ],
    }),
  );
  const zero = { visible_count: 0, total_count: 0, hidden_count: 0 };
  return {
    schema: "ac.sales-xray.report-envelope/2",
    submission_id: "submission-1",
    recording_id: "recording-1",
    run_id: "run-1",
    source_sha256,
    transcript_revision,
    source_label,
    report: {
      schema: "ac.sales-xray.report-access/2",
      access: "guest_preview",
      review_status,
      numeric_publication: false,
      content: { ...content, next_action: null },
      sections: [],
      unlock: null,
      preview: {
        version: "guest-findings-v1",
        sections: {
          strengths: { visible_count: 2, total_count: 3, hidden_count: 1 },
          improvements: { ...zero },
          missed_opportunities: { ...zero },
          objection_analysis: { ...zero },
          closing_analysis: { ...zero },
          golden_moments: { ...zero },
          prospect_interpretations: { ...zero },
          rewatch: { ...zero },
          ethics_notes: { ...zero },
        },
      },
    },
  };
}

function recoveredPreviewEnvelope() {
  return {
    ...previewEnvelope(),
    recovery: {
      version: 1,
      validation_state: "revalidated" as const,
      provider_calls: 0 as const,
      human_approved: false as const,
      official_score: false as const,
    },
  };
}
const expectedSubmission = {
  submissionId: "submission-1",
  recordingId: "recording-1",
};

describe("server-withheld guest report preview", () => {
  it("retains the optional report revision and keeps older envelopes unchanged", () => {
    const older = parseAcquisitionReport(
      previewEnvelope(),
      expectedSubmission,
      transcript,
    );
    expect(older.reportRevision).toBeUndefined();
    const current = parseAcquisitionReport(
      { ...previewEnvelope(), report_revision: "a".repeat(64) },
      expectedSubmission,
      transcript,
    );
    expect(current.reportRevision).toBe("a".repeat(64));
    expect(current.report).toEqual(older.report);
    expect(current.claimed).toBe(false);
    expect(() =>
      parseAcquisitionReport(
        {
          ...previewEnvelope(),
          report_revision: "a".repeat(64),
          source_sha256: "f".repeat(64),
        },
        expectedSubmission,
        transcript,
      ),
    ).toThrow("report_envelope_binding");
  });
  it.each([null, "", "A".repeat(64), "a".repeat(63), "a".repeat(65), 0, {}])(
    "rejects an invalid present report revision (%#)",
    (report_revision) => {
      expect(() =>
        parseAcquisitionReport(
          { ...previewEnvelope(), report_revision },
          expectedSubmission,
          transcript,
        ),
      ).toThrow(ReportContractError);
    },
  );
  it("keeps complete source evidence and exact remaining counts without creating hidden findings", () => {
    const value = parseAcquisitionReport(
      previewEnvelope(),
      expectedSubmission,
      transcript,
    );
    expect(value.claimed).toBe(false);
    expect(value.report.strengths).toHaveLength(2);
    expect(value.report.preview?.sections.strengths.hidden_count).toBe(1);
    expect(value.report.strengths[0].evidence[0].quote).toBe(
      transcript.segments[0].text,
    );
    expect(value.report.report_sections).toEqual([]);
  });

  it("accepts the exact server recovery metadata at the envelope boundary", () => {
    const value = parseAcquisitionReport(
      recoveredPreviewEnvelope(),
      expectedSubmission,
      transcript,
    );
    expect(value.recovery).toEqual({
      version: 1,
      validation_state: "revalidated",
      provider_calls: 0,
      human_approved: false,
      official_score: false,
    });
  });

  it.each([
    [
      "unknown field",
      (recovery: Record<string, unknown>) => {
        recovery.extra = "not allowed";
      },
    ],
    [
      "unsupported state",
      (recovery: Record<string, unknown>) => {
        recovery.validation_state = "approved";
      },
    ],
    [
      "provider calls",
      (recovery: Record<string, unknown>) => {
        recovery.provider_calls = 1;
      },
    ],
    [
      "human approval",
      (recovery: Record<string, unknown>) => {
        recovery.human_approved = true;
      },
    ],
    [
      "official score",
      (recovery: Record<string, unknown>) => {
        recovery.official_score = true;
      },
    ],
  ] as const)("rejects recovery metadata with %s", (_, mutate) => {
    const envelope = recoveredPreviewEnvelope();
    mutate(envelope.recovery as unknown as Record<string, unknown>);
    expect(() =>
      parseAcquisitionReport(envelope, expectedSubmission, transcript),
    ).toThrow("report_recovery");
  });

  it("keeps source and evidence binding active when recovery metadata is present", () => {
    const envelope = recoveredPreviewEnvelope();
    envelope.report.content.strengths[0].evidence[0].quote = "Invented words";
    expect(() =>
      parseAcquisitionReport(envelope, expectedSubmission, transcript),
    ).toThrow("quote_mismatch");
    envelope.report.content.strengths[0].evidence[0].quote =
      transcript.segments[0].text;
    envelope.source_sha256 = "ff".repeat(32);
    expect(() =>
      parseAcquisitionReport(envelope, expectedSubmission, transcript),
    ).toThrow("report_envelope_binding");
  });

  it.each([
    { visible_count: 1, total_count: 3, hidden_count: 2 },
    { visible_count: 2, total_count: 3, hidden_count: 2 },
    { visible_count: 2, total_count: 2, hidden_count: 0 },
    { visible_count: 2, total_count: 4, hidden_count: 2 },
    { visible_count: 2, total_count: 3, hidden_count: -1 },
    { visible_count: 2, total_count: 3, hidden_count: 1.5 },
  ])("rejects forged or inconsistent preview counts %j", (counts) => {
    const envelope = previewEnvelope();
    envelope.report.preview.sections.strengths = counts;
    expect(() =>
      parseAcquisitionReport(envelope, expectedSubmission, transcript),
    ).toThrow();
  });

  it("rejects unknown metadata, missing section counts and invented overview counts", () => {
    const unknown = previewEnvelope();
    Object.assign(unknown.report.preview, { hidden_findings: ["Not allowed"] });
    expect(() =>
      parseAcquisitionReport(unknown, expectedSubmission, transcript),
    ).toThrow("unknown_field");
    const missing = previewEnvelope();
    Reflect.deleteProperty(missing.report.preview.sections, "rewatch");
    expect(() =>
      parseAcquisitionReport(missing, expectedSubmission, transcript),
    ).toThrow();
    const invented = previewEnvelope();
    invented.report.preview.sections.golden_moments = {
      visible_count: 0,
      total_count: 1,
      hidden_count: 1,
    };
    expect(() =>
      parseAcquisitionReport(invented, expectedSubmission, transcript),
    ).toThrow("report_preview_count_mismatch");
  });

  it("keeps account reports complete and rejects a claimed projection carrying preview limits", () => {
    const envelope = previewEnvelope();
    envelope.report.access = "claimed_account";
    expect(() =>
      parseAcquisitionReport(envelope, expectedSubmission, transcript),
    ).toThrow("report_preview_account_invalid");
    Object.assign(envelope.report, { preview: null });
    envelope.report.content.strengths.push({
      ...envelope.report.content.strengths[0],
      title: "Third account strength",
    });
    const value = parseAcquisitionReport(
      envelope,
      expectedSubmission,
      transcript,
    );
    expect(value.claimed).toBe(true);
    expect(value.report.strengths).toHaveLength(3);
    expect(value.report.preview).toBeUndefined();
  });

  it("retains historical envelope compatibility without making up remaining counts", () => {
    const envelope = previewEnvelope();
    Reflect.deleteProperty(envelope.report, "preview");
    expect(
      parseAcquisitionReport(envelope, expectedSubmission, transcript).report
        .preview,
    ).toBeUndefined();
  });

  it("does not let preview metadata bypass quote or source validation", () => {
    const wrongQuote = previewEnvelope();
    wrongQuote.report.content.strengths[0].evidence[0].quote = "Invented words";
    expect(() =>
      parseAcquisitionReport(wrongQuote, expectedSubmission, transcript),
    ).toThrow("quote_mismatch");
    const wrongSource = previewEnvelope();
    wrongSource.source_sha256 = "ff".repeat(32);
    expect(() =>
      parseAcquisitionReport(wrongSource, expectedSubmission, transcript),
    ).toThrow("report_envelope_binding");
  });

  it("still rejects dangling overview references after projection", () => {
    const envelope = previewEnvelope();
    envelope.transcript_revision = overviewFixture.transcript.revision;
    const {
      report_sections: _sections,
      source_sha256: _source,
      transcript_revision: _revision,
      source_label: _label,
      review_status: _status,
      ...content
    } = overviewFixture.report;
    void [_sections, _source, _revision, _label, _status];
    Object.assign(envelope.report, { content, preview: null });
    Object.assign(envelope.report.content, {
      overview: {
        ...structuredClone(content.overview),
        golden_moments: [
          { ...content.overview.golden_moments[0], strength_index: 2 },
        ],
      },
    });
    expect(() =>
      parseAcquisitionReport(
        envelope,
        expectedSubmission,
        overviewFixture.transcript,
      ),
    ).toThrow("report_overview_invalid");
  });
});

const previousCallContextExample = {
  schema: "ac.sales-xray.previous-call-context/1",
  composition: "local_source_citations",
  membership_id: "22222222-2222-4222-8222-222222222222",
  prospect_id: "33333333-3333-4333-8333-333333333333",
  sources: [
    {
      membership_id: "44444444-4444-4444-8444-444444444444",
      submission_id: "11111111-1111-4111-8111-111111111111",
      recording_id: "55555555-5555-4555-8555-555555555555",
      call_created_at: "2026-10-06T09:00:00+00:00",
      report_url: "/analysis/calls/11111111-1111-4111-8111-111111111111",
      reference: {
        snapshot_id: "66666666-6666-4666-8666-666666666666",
        snapshot_kind: "c5_checkpoint",
        source_revision: 1,
        source_sha256:
          "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        transcript_revision: "fictional-transcript-r1",
        report_sha256:
          "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        report_created_at: "2026-10-06T09:05:00+00:00",
        transcript_checkpoint_id: "77777777-7777-4777-8777-777777777777",
        transcript_manifest_sha256:
          "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      },
      source_quotes: [
        {
          segment_id: "s1",
          quote: "I will send the proposal on Friday.",
          start_ms: 0,
          end_ms: 900,
        },
      ],
      report_interpretations: [
        {
          source: {
            text: "A next action was stated.",
            evidence: [
              {
                segment_id: "s1",
                quote: "I will send the proposal on Friday.",
                start_ms: 0,
                end_ms: 900,
              },
            ],
          },
          possible_concern: "The prospect may want time to review.",
          interpretation_kind: "inference",
        },
      ],
    },
  ],
};

describe("account report prior-call context compatibility", () => {
  function accountEnvelope() {
    const envelope = previewEnvelope();
    envelope.report.access = "claimed_account";
    Object.assign(envelope.report, { preview: null });
    return envelope;
  }

  it.each([
    [
      "empty",
      {
        schema: "ac.sales-xray.previous-call-context/1",
        composition: "local_source_citations",
        membership_id: null,
        prospect_id: null,
        sources: [],
      },
    ],
    ["published fictional example", previousCallContextExample],
  ])(
    "accepts and ignores %s context without changing the current report",
    (_, context) => {
      const envelope = accountEnvelope();
      const expected = parseAcquisitionReport(
        envelope,
        expectedSubmission,
        transcript,
      );
      const parsed = parseAcquisitionReport(
        { ...envelope, previous_call_context: context },
        expectedSubmission,
        transcript,
      );
      expect(parsed.claimed).toBe(true);
      expect(parsed).toEqual(expected);
    },
  );

  it("keeps unknown envelope fields rejected when prior-call context is present", () => {
    expect(() =>
      parseAcquisitionReport(
        {
          ...accountEnvelope(),
          previous_call_context: previousCallContextExample,
          unknown_field: true,
        },
        expectedSubmission,
        transcript,
      ),
    ).toThrow("report_envelope_unknown_field");
  });

  it("keeps current-call evidence and source validation with prior-call context", () => {
    const envelope = {
      ...accountEnvelope(),
      previous_call_context: previousCallContextExample,
    };
    envelope.report.content.strengths[0].evidence[0].quote =
      "I will send the proposal on Friday.";
    expect(() =>
      parseAcquisitionReport(envelope, expectedSubmission, transcript),
    ).toThrow("quote_mismatch");
    envelope.report.content.strengths[0].evidence[0].quote =
      transcript.segments[0].text;
    envelope.source_sha256 =
      previousCallContextExample.sources[0].reference.source_sha256;
    expect(() =>
      parseAcquisitionReport(envelope, expectedSubmission, transcript),
    ).toThrow("report_envelope_binding");
  });
});
