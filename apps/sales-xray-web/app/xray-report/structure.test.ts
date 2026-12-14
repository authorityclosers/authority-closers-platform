import { expect, it } from "vitest";

import type { Transcript } from "../report-contract";
import { ratingNote, scoringNote } from "./model";
import { brain4Pending, readStructure, scoringPending } from "./structure";

const transcript = {
  source_sha256: "a".repeat(64),
  revision: "r1",
  timebase_id: "t1",
  duration_ms: 43_570,
  segments: [
    {
      id: "s1",
      speaker_id: "speaker_0",
      start_ms: 0,
      end_ms: 5_200,
      text: "Hello, is now a good time?",
    },
    {
      id: "s2",
      speaker_id: "speaker_1",
      start_ms: 5_400,
      end_ms: 10_300,
      text: "Yes. Owners and next steps are often missed.",
    },
  ],
} as Transcript;

const evidence = (id: string, start: number, end: number, quote: string) => ({
  segment_id: id,
  quote,
  start_ms: start,
  end_ms: end,
});

function structure(pointer: Record<string, unknown> = {}) {
  return {
    version: "report-structure/1",
    overview: {
      summary: "A sample review was agreed.",
      evidence: [
        evidence(
          "s2",
          5_400,
          10_300,
          "Owners and next steps are often missed.",
        ),
      ],
      score: null,
      score_status: "not_scored",
      biggest_strength: {
        text: "You checked the timing.",
        evidence: [evidence("s1", 0, 5_200, "Hello, is now a good time?")],
        source: "pillars.strongest_part",
      },
      biggest_improvement: null,
      call_statistics: {
        status: "available",
        duration_ms: 43_570,
        talk_share_percent: { rep: 56.0, prospect: 44.0 },
        questions_asked: { rep: 2, prospect: 1 },
        longest_rep_turn: {
          speaker_id: "speaker_0",
          start_ms: 20_200,
          end_ms: 26_000,
          duration_ms: 5_800,
        },
        speakers: [
          { speaker_id: "speaker_0", role: "rep" },
          { speaker_id: "speaker_1", role: "prospect" },
        ],
      },
    },
    pointers: Array.from({ length: 27 }, (_, index) => ({
      number: index + 1,
      status: "insufficient_evidence",
      score: null,
      score_status: "not_scored",
      observations: [],
      related_dimensions: [],
      ...(index === 0 ? pointer : {}),
    })),
  };
}

it("reads measured call numbers and the analysis' own highlights", () => {
  const view = readStructure(structure(), transcript, null, null)!;
  expect(view.overview.stats).toEqual({
    duration: { value: "00:44", sub: "44 sec" },
    talk: { value: "56 : 44", sub: "Salesperson : Prospect" },
    questions: { value: "2 : 1", sub: "Salesperson : Prospect" },
    longest: { value: "00:06", sub: "6 sec" },
  });
  expect(view.overview.strength?.text).toBe("You checked the timing.");
  expect(view.overview.improvement).toBeUndefined();
  expect(view.overview.score).toBeUndefined();
  expect(view.aiDraft).toBe(false);
});

it("shows an unassessed pointer as not scored, never as a judgement about the call", () => {
  const view = readStructure(
    structure({
      observations: [
        {
          text: "You asked about owners.",
          evidence: [
            evidence(
              "s2",
              5_400,
              10_300,
              "Owners and next steps are often missed.",
            ),
          ],
        },
      ],
    }),
    transcript,
    null,
    null,
  )!;
  const first = view.pointers![0];
  expect(view.pointers).toHaveLength(27);
  expect(first.name).toBe("Call Opening & First Impression");
  expect(first.status).toBeNull();
  expect(first.score).toBeNull();
  expect(first.whatHappened).toBe("You asked about owners.");
  expect(first.evidence[0]).toMatchObject({ who: "prospect", at_ms: 5_400 });
});

it("keeps an analysis score as an AI draft and drops evidence that is not in the transcript", () => {
  const view = readStructure(
    {
      ...structure({
        status: "good",
        score: 82,
        score_status: "ai_draft",
        what_happened: "You opened clearly.",
        how_to_improve: ["Say what the prospect gets from the call."],
        evidence: [
          evidence("s1", 0, 5_200, "Hello, is now a good time?"),
          evidence("missing", 0, 10, "Not in this call"),
        ],
      }),
      overview: {
        ...structure().overview,
        score: 78,
        score_label: "Good",
        score_line: "Handled well.",
      },
    },
    transcript,
    null,
    null,
  )!;
  const first = view.pointers![0];
  expect(view.aiDraft).toBe(true);
  expect(view.overview.score).toEqual({
    value: 78,
    label: "Good",
    line: "Handled well.",
  });
  expect(first).toMatchObject({
    status: "good",
    score: 82,
    howToImprove: ["Say what the prospect gets from the call."],
  });
  expect(first.evidence).toHaveLength(1);
  expect(first.evidence[0].who).toBe("you");
  expect(view.beta).toBeNull();
});

it("marks a calibrated one-pass score as a beta, with its version", () => {
  const overview = {
    ...structure().overview,
    score: 74,
    score_label: "Good",
    score_line: "Handled well.",
  };
  const beta = readStructure(
    {
      ...structure(),
      overview: {
        ...overview,
        score_calibration: {
          version: "one-pass-pointer-calibration/1",
          label: "beta",
        },
      },
    },
    transcript,
    null,
    null,
  )!;
  expect(beta.beta).toEqual({ version: "one-pass-pointer-calibration/1" });
  // Only a "beta" label, and only with a score.
  const other = readStructure(
    {
      ...structure(),
      overview: {
        ...overview,
        score_calibration: { version: "x", label: "final" },
      },
    },
    transcript,
    null,
    null,
  )!;
  expect(other.beta).toBeNull();
  const unscored = readStructure(
    {
      ...structure(),
      overview: {
        ...structure().overview,
        score_calibration: { version: "x", label: "beta" },
      },
    },
    transcript,
    null,
    null,
  )!;
  expect(unscored.beta).toBeNull();
});

it("ignores anything that is not the known structure version", () => {
  expect(
    readStructure({ version: "other" }, transcript, null, null),
  ).toBeNull();
  expect(readStructure(null, transcript, null, null)).toBeNull();
});

it("maps populated outcome details in the call's own words", () => {
  const view = readStructure(
    {
      ...structure(),
      call_outcome_details: {
        stages: ["Discovery", "Initial Contact", "Negotiation"],
        reasons: ["They want a partner's view."],
        objections: [{ text: "It costs too much.", handled: true }],
        next_steps: [
          { text: "Send the proposal.", owner: "you", when: "Friday 4 PM" },
          { text: "Talk to the partner.", owner: "prospect", when: null },
        ],
        notes: ["Team of eight."],
        suggested_action: "Call after Friday.",
      },
    },
    transcript,
    null,
    null,
  )!;
  expect(view.outcome).toEqual({
    stages: ["Initial Contact", "Discovery", "Negotiation"],
    reasons: [{ text: "They want a partner's view.", sources: [] }],
    objections: [{ text: "It costs too much.", sources: [], handled: true }],
    nextSteps: [
      {
        text: "Send the proposal.",
        date: "Friday 4 PM",
        owner: "you",
        source: null,
      },
      {
        text: "Talk to the partner.",
        date: null,
        owner: "prospect",
        source: null,
      },
    ],
    notes: [{ text: "Team of eight.", sources: [] }],
    suggested: "Call after Friday.",
  });
});

it("keeps an objection the call left open as open", () => {
  const view = readStructure(
    {
      ...structure(),
      call_outcome_details: {
        objections: [
          { text: "Needs the partner's yes.", handled: false },
          { text: "Asked about results.", handled: "yes" },
        ],
      },
    },
    transcript,
    null,
    null,
  )!;
  expect(view.outcome?.objections).toEqual([
    { text: "Needs the partner's yes.", sources: [], handled: false },
    // Only an explicit true counts as handled.
    { text: "Asked about results.", sources: [], handled: false },
  ]);
});

it("drops malformed outcome details instead of failing the report", () => {
  const malformed = readStructure(
    {
      ...structure(),
      call_outcome_details: {
        stages: ["Lunch", 4, null],
        reasons: "not a list",
        objections: [null, { handled: true }, "text"],
        next_steps: [
          { owner: "boss" },
          { text: "Call back.", owner: "boss", when: 5 },
        ],
        notes: [7, ""],
        suggested_action: 42,
      },
    },
    transcript,
    null,
    null,
  )!;
  expect(malformed.outcome).toEqual({
    nextSteps: [{ text: "Call back.", date: null, owner: null, source: null }],
  });
  expect(
    readStructure(
      { ...structure(), call_outcome_details: "x" },
      transcript,
      null,
      null,
    )!.outcome,
  ).toBeNull();
  expect(
    readStructure(structure(), transcript, null, null)!.outcome,
  ).toBeNull();
});

it("says a new call is being scored, and keeps the old words for calls before scores", () => {
  const scoring = (status: string, at: string | null = null) =>
    readStructure(
      {
        ...structure(),
        pointer_review: { status, report_created_at: at },
      },
      transcript,
      null,
      null,
    )!.scoring;
  const created = "2026-10-18T10:00:00+00:00";
  expect(scoring("scoring", created)).toEqual({
    status: "scoring",
    reportCreatedAt: created,
  });
  const now = Date.parse(created) + 60_000;
  const soon = scoringNote(scoring("scoring", created), now);
  expect(soon.pending).toBe(true);
  expect(soon.title).toBe("Scoring…");
  expect(soon.body).toContain("about 2 min");
  expect(soon.body).not.toContain("before pointer scores existed");
  const late = scoringNote(scoring("scoring", created), now + 30 * 60_000);
  expect(late.title).toBe("Still scoring…");
  expect(late.body).toBe(
    "Still scoring this call. Check back in a few minutes.",
  );
  expect(scoringNote(scoring("before_scores", created)).body).toContain(
    "before pointer scores existed",
  );
  expect(scoringNote(scoring("not_scored", created)).pending).toBe(false);
  // An older server sends nothing: the old wording stays.
  expect(scoringNote(scoring("unknown"))).toEqual(scoringNote(null));
  expect(
    scoringPending({ ...structure(), pointer_review: { status: "scoring" } }),
  ).toBe(true);
  expect(scoringPending(structure())).toBe(false);
});

it("waits for the Brain 4.0 read (the 18 skills) after the pointer scores land", () => {
  const scored = {
    ...structure(),
    review_status: "ai_draft_not_dipak_reviewed",
  };
  // Scores in, the 18-skill read not yet: keep re-reading the call.
  expect(brain4Pending(scored)).toBe(true);
  // The read is in: stop.
  expect(
    brain4Pending({ ...scored, brain4: { status: "beta", dimensions: [] } }),
  ).toBe(false);
  // Still scoring, no saved review, or not the known structure: not this wait.
  expect(
    brain4Pending({ ...scored, pointer_review: { status: "scoring" } }),
  ).toBe(false);
  expect(brain4Pending(structure())).toBe(false);
  expect(brain4Pending({ ...scored, version: "other" })).toBe(false);
  expect(brain4Pending(null)).toBe(false);
});

it("follows the server's word on the 18-skill read (BRAIN4ALL, 14 Dec 2026)", () => {
  const read = (status: unknown) =>
    readStructure(
      { ...structure(), brain4_status: status },
      transcript,
      null,
      null,
    )!.brain4Status;
  expect(read("queued")).toBe("queued");
  expect(read("retrying")).toBe("retrying");
  expect(read("unavailable")).toBe("unavailable");
  expect(read("saved")).toBe("saved");
  expect(read("nonsense")).toBeNull();
  expect(read(undefined)).toBeNull();
  expect(
    readStructure(
      { ...structure(), brain4_started_at: "2026-12-14T10:05:00+00:00" },
      transcript,
      null,
      null,
    )!.brain4StartedAt,
  ).toBe("2026-12-14T10:05:00+00:00");
  // Queued or retrying: keep re-reading, even before any pointer review.
  expect(brain4Pending({ ...structure(), brain4_status: "queued" })).toBe(true);
  expect(brain4Pending({ ...structure(), brain4_status: "retrying" })).toBe(
    true,
  );
  // Closed without a read, or saved: stop.
  expect(
    brain4Pending({
      ...structure(),
      review_status: "ai_draft_not_dipak_reviewed",
      brain4_status: "unavailable",
    }),
  ).toBe(false);
  expect(brain4Pending({ ...structure(), brain4_status: "saved" })).toBe(false);
});

it("words the top while the 18-skill read is on its way", () => {
  const created = "2026-12-14T10:00:00+00:00";
  const at = (minutes: number) => Date.parse(created) + minutes * 60_000;
  const scoring = { status: "scoring" as const, reportCreatedAt: created };
  const soon = ratingNote("queued", scoring, null, at(1));
  expect(soon).toMatchObject({ title: "Rating…", pending: true });
  expect(soon.body).toContain("18 sales skills, about 2 min");
  expect(ratingNote("queued", null).body).toContain("usually a few minutes");
  const late = ratingNote("queued", scoring, null, at(12));
  expect(late).toMatchObject({ title: "Still rating…", pending: true });
  expect(ratingNote("retrying", null).title).toBe("Still rating…");
  // Retries spent (2 + 4 + 8 min): stop promising, from the queue's start time.
  const queued = "2026-12-14T10:05:00+00:00";
  const delayed = ratingNote("retrying", scoring, queued, at(26));
  expect(delayed).toMatchObject({ title: "Delayed", pending: false });
  expect(ratingNote("retrying", scoring, queued, at(20)).title).toBe(
    "Still rating…",
  );
  const closed = ratingNote("unavailable", scoring, null, at(1));
  expect(closed).toMatchObject({ title: "Not rated", pending: false });
  for (const note of [soon, late, delayed, closed]) {
    expect(note.body).not.toContain("27");
    expect(note.body).not.toContain("/100");
    expect(note.body).not.toContain("taking longer");
  }
});
