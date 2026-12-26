import { describe, expect, it } from "vitest";

import { questionById } from "../ask-dipak/library";
import { sampleCall } from "../analysis/sample/sample-call";
import { reportStoryModel } from "../report-story-model";
import type { SalesReport, Transcript } from "../report-contract";
import { marathiCall } from "../review-fixture/call-story/marathi-call";
import {
  AMIT_SPEAKERS,
  amitReport,
  amitTranscript,
} from "../review-fixture/report/story/amit-call";
import { AMIT_PILLARS } from "../review-fixture/report/story/amit-pillars";
import { LESSON_IDS, lessonFor } from "./lessons";
import {
  clock,
  short,
  spoken,
  storySteps,
  type StoryInput,
  type StoryStep,
} from "./story-steps";
import { landOf, landFrom, stretchAt, STRETCHES } from "./voice-land";

const sample = sampleCall();
const voices = [
  ...new Set(sample.transcript.segments.map((row) => row.speaker_id)),
].map(String);
const tell = (
  report: SalesReport,
  transcript: Transcript,
  roles: StoryInput["roles"],
  more: Partial<StoryInput> = {},
) =>
  storySteps({
    report,
    transcript,
    model: reportStoryModel(report, transcript, {
      roles: roles ?? undefined,
      recorded: null,
      followUp: null,
    }),
    view: null,
    roles,
    ...more,
  });
const amit = (more: Partial<StoryInput> = {}) =>
  tell(
    { ...amitReport, pillars: AMIT_PILLARS } as unknown as SalesReport,
    amitTranscript as unknown as Transcript,
    AMIT_SPEAKERS as unknown as StoryInput["roles"],
    more,
  );
const pick = <K extends StoryStep["key"]>(steps: StoryStep[], key: K) =>
  steps.find((step) => step.key === key) as
    | Extract<StoryStep, { key: K }>
    | undefined;
/** Letters only: quotes may differ in space and marks. */
const plain = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const spokenBy = (transcript: Transcript, id: string) =>
  plain(
    transcript.segments
      .filter((row) => row.speaker_id === id)
      .map((row) => row.text)
      .join(" "),
  );

describe("the steps of a call's story", () => {
  it("keeps the order and never tells a step twice", () => {
    for (const steps of [
      amit(),
      tell(sample.report, sample.transcript, {
        seller: voices[0],
        prospect: voices[1],
      }),
    ]) {
      const keys = steps.map((step) => step.key);
      expect(keys.length).toBeGreaterThan(2);
      expect(keys).toEqual(
        ["result", "moment", "customer", "better", "next"].filter((key) =>
          keys.includes(key as StoryStep["key"]),
        ),
      );
    }
  });

  it("gives the customer only words the customer said", () => {
    const { report, transcript } = marathiCall();
    for (const [steps, call, id] of [
      [amit(), amitTranscript as unknown as Transcript, AMIT_SPEAKERS.prospect],
      [
        tell(report, transcript, { seller: "S0", prospect: "S1" }),
        transcript,
        "S1",
      ],
    ] as const) {
      const lines = pick([...steps], "customer")?.lines ?? [];
      const own = lines.filter((line) => line.own);
      expect(own.length).toBeGreaterThan(0);
      for (const line of own)
        expect(spokenBy(call, String(id))).toContain(plain(line.text));
      // Only one line of a kind: a screen, not a list.
      expect(new Set(lines.map((line) => line.kind)).size).toBe(lines.length);
    }
  });

  it("puts only a sentence in quotation marks, never an instruction", () => {
    const overview = amitReport.overview as unknown as NonNullable<
      SalesReport["overview"]
    >;
    const told = (follow_up: string) =>
      pick(
        tell(
          {
            ...amitReport,
            overview: {
              ...overview,
              improvement_details: [],
              missed_details: [{ ...overview.missed_details![0], follow_up }],
            },
          } as unknown as SalesReport,
          amitTranscript as unknown as Transcript,
          AMIT_SPEAKERS as unknown as StoryInput["roles"],
        ),
        "better",
      )?.change;
    expect(told("Ask what they need to review.")).toMatchObject({
      kind: "do",
      text: "Ask what they need to review.",
    });
    expect(told("What do you need to review?")?.kind).toBe("say");
    expect(told('Ask: "What do you need to review first?"')).toMatchObject({
      kind: "say",
      text: "What do you need to review first?",
    });
  });

  it("leaves out what the workspace's report settings leave out", () => {
    const all = pick(amit(), "customer")!.lines;
    expect(all.some((line) => line.guess)).toBe(true);
    const sure = pick(amit({ guesses: false }), "customer")!.lines;
    expect(sure.length).toBeGreaterThan(0);
    expect(sure.some((line) => line.guess)).toBe(false);
    expect(pick(amit(), "better")!.change).not.toBeNull();
    expect(pick(amit({ advice: false }), "better")).toMatchObject({
      change: null,
      lesson: null,
    });
  });

  it("claims nobody's own words while it is not known who is who", () => {
    const steps = tell(sample.report, sample.transcript, null);
    for (const line of pick(steps, "customer")?.lines ?? [])
      expect(line.own).toBe(false);
    expect(pick(steps, "moment")?.heard.side ?? null).toBeNull();
  });

  it("shows money only from a person's number or a price in the call", () => {
    const money = { amount: "₹2 lakh", words: "quoted, still open" };
    expect(pick(amit({ money }), "result")?.money).toEqual(money);
    const heard = pick(amit(), "result")?.money;
    if (heard) {
      expect(heard.amount).toBeNull();
      expect(heard.words).toMatch(/^A price was said at \d+:\d\d$/);
    }
  });

  it("does not say the next thing twice on the first screen", () => {
    for (const steps of [
      amit(),
      tell(sample.report, sample.transcript, {
        seller: voices[0],
        prospect: voices[1],
      }),
    ]) {
      const result = pick(steps, "result");
      if (result?.meaning && result.next)
        expect(result.meaning).not.toBe(result.next.text);
    }
  });

  it("finds the sentence to say inside the advice", () => {
    const { report, transcript } = marathiCall();
    const better = pick(
      tell(report, transcript, { seller: "S0", prospect: "S1" }),
      "better",
    );
    expect(better?.change).toMatchObject({
      kind: "say",
      text: "महिन्याला किती रक्कम तुम्हाला सोपी जाईल?",
    });
  });

  it("tells nothing when the report holds nothing", () => {
    const empty = {
      ...sample.report,
      summary: "",
      summary_evidence: [],
      strengths: [],
      improvements: [],
      missed_opportunities: [],
      objection_analysis: [],
      closing_analysis: [],
      overview: undefined,
    } as unknown as SalesReport;
    const input = {
      report: empty,
      transcript: sample.transcript,
      model: null,
      view: null,
      roles: null,
    };
    expect(storySteps(input)).toEqual([]);
    // With a lead behind it there is still something to do.
    expect(
      storySteps({ ...input, lead: true }).map((step) => step.key),
    ).toEqual(["next"]);
  });
});

describe("words of the story", () => {
  it("cuts at the end of a sentence, never inside one", () => {
    const text = `${"One two three. ".repeat(14)}End.`;
    const cut = short(text)!;
    expect(cut.length).toBeLessThanOrEqual(150);
    expect(cut.endsWith(".")).toBe(true);
    const long = "word ".repeat(60).trim();
    expect(short(long)).toBe(long);
    expect(short("  ")).toBeNull();
  });

  it("takes a quoted sentence, not a quoted word or an apostrophe", () => {
    expect(spoken(`Ask: "What would your partner need to see?" first.`)).toBe(
      "What would your partner need to see?",
    );
    expect(spoken("Don't say it's fine, that isn't what they're asking")).toBe(
      null,
    );
    expect(spoken(`Avoid the word "discount" here.`)).toBeNull();
  });

  it("tells the time in the call", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(74_900)).toBe("1:14");
    expect(clock(3_725_000)).toBe("1:02:05");
  });
});

describe("the lesson", () => {
  it("names only lessons that are in Ask Dipak", () => {
    for (const id of LESSON_IDS) expect(questionById(id), id).toBeTruthy();
  });
  it("gives none without a plain match", () => {
    expect(lessonFor("Speak of the weather")).toBeNull();
    expect(
      lessonFor("Which area does your husband travel to? Decide the route")?.id,
    ).not.toBe("DM02");
    expect(lessonFor("She must ask her husband")?.id).toBe("DM02");
    expect(lessonFor("You gave a discount before he asked")?.id).toBe("PB05");
  });
});

describe("the street of voices", () => {
  it("is as tall as the words that were said, in their own time", () => {
    const land = landFrom(
      [
        { startMs: 0, endMs: 1_000, words: 10, row: "seller" },
        { startMs: 9_000, endMs: 10_000, words: 5, row: "customer" },
      ],
      10_000,
      10,
    )!;
    expect(land.seller[0]).toBeGreaterThan(0);
    expect(land.seller.slice(1).every((height) => height === 0)).toBe(true);
    expect(land.customer[9]).toBeGreaterThan(0);
    expect(land.customer[9]).toBeLessThan(land.seller[0]);
    expect(land.customer.slice(0, 9).every((height) => height === 0)).toBe(
      true,
    );
  });
  it("stands for a real call and stays inside it", () => {
    const land = landOf(sample.transcript, null)!;
    expect(land.seller).toHaveLength(STRETCHES);
    for (const height of [...land.seller, ...land.customer]) {
      expect(height).toBeGreaterThanOrEqual(0);
      expect(height).toBeLessThanOrEqual(1);
    }
    expect(stretchAt(land, land.durationMs * 2)).toBe(STRETCHES - 1);
    expect(stretchAt(land, 0)).toBe(0);
  });
});

it("reads a made-up report with every newer part, whoever the voices are", () => {
  for (const roles of [
    null,
    { seller: voices[0], prospect: voices[1] },
    { seller: voices[1], prospect: voices[0] },
  ])
    for (const step of tell(sample.report, sample.transcript, roles))
      expect(JSON.stringify(step)).not.toContain("[object Object]");
});
