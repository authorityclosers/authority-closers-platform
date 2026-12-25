"use client";

/**
 * A call's story with made-up calls, one per address: ?case=amit, sample,
 * marathi, plain (a report without the newer parts), listening, words,
 * writing, queued, retrying, budget, waits, failed, short, nobody. &flat=1 keeps the flat street. No
 * reads, no sends: the buttons lead nowhere.
 */
import { useMemo, useState, useSyncExternalStore } from "react";

import type { Progress } from "../../acquisition-client";
import { sampleCall } from "../../analysis/sample/sample-call";
import { ReportStory } from "../../call-story/report-story";
import { StoryWait } from "../../call-story/story-wait";
import { wordsOf } from "../../early-words";
import type { LeadDetail } from "../../leads/leads-client";
import type { SalesReport, Transcript } from "../../report-contract";
import { SpeakerProfilesContext } from "../../speaker-profiles";
import {
  AMIT_SPEAKERS,
  amitReport,
  amitTranscript,
} from "../report/story/amit-call";
import { AMIT_PILLARS } from "../report/story/amit-pillars";
import { AMIT_STRUCTURE } from "../report/story/amit-structure";
import { marathiCall } from "./marathi-call";

const CALL = "00000000-0000-4000-8000-000000000078";

type Case = Readonly<{
  report: SalesReport;
  transcript: Transcript;
  seller: readonly [id: string, name: string];
  customer: readonly [id: string, name: string];
  lead: LeadDetail | null;
  audio: string | null;
}>;

/** Only what the story reads of a lead; nobody real. */
const lead = (name: string, more: Partial<LeadDetail> = {}) =>
  ({
    lead: {
      lead_id: "00000000-0000-4000-8000-000000000079",
      name,
      stage: "interested",
      revision: 1,
      next_action_at: null,
    },
    phone: "+910000000000",
    can_edit: true,
    work_hours: null,
    moves: [],
    events: [],
    price: { said: "quoted", amount: 200_000, at: "2026-12-20T10:00:00Z" },
    ...more,
  }) as unknown as LeadDetail;

function caseOf(name: string): Case {
  const sample = sampleCall();
  const [first, second] = [
    ...new Set(sample.transcript.segments.map((row) => row.speaker_id)),
  ].map(String);
  if (name === "sample")
    return {
      report: sample.report,
      transcript: sample.transcript,
      seller: [first, "Karan"],
      customer: [second, "Meera"],
      lead: null,
      audio: sample.audioSrc ?? null,
    };
  if (name === "marathi") {
    const call = marathiCall();
    return {
      ...call,
      seller: ["S0", "Arjun"],
      customer: ["S1", ""],
      lead: lead(
        "Chandrashekhar Venkatanarasimharajuvaripeta Deshpande-Kulkarni",
      ),
      audio: null,
    };
  }
  return {
    report: {
      ...amitReport,
      ...(name === "plain"
        ? {}
        : { pillars: AMIT_PILLARS, structure: AMIT_STRUCTURE }),
    } as SalesReport,
    transcript: amitTranscript as unknown as Transcript,
    seller: [AMIT_SPEAKERS.seller, "Arjun"],
    customer: [AMIT_SPEAKERS.prospect, "Amit Sharma"],
    lead: name === "plain" ? null : lead("Amit Sharma"),
    audio: null,
  };
}

const progress = (more: Partial<Progress>): Progress => ({
  state: "processing",
  local_state: null,
  failure_code: null,
  has_report: false,
  automatic_progression: true,
  stages: [],
  run_state: "working",
  ...more,
});
const WAITS: Record<string, Progress> = {
  queued: progress({ run_state: "queued", current_stage: "C0" }),
  listening: progress({
    current_stage: "C2",
    report: { id: CALL, state: "reading", etaSeconds: 170 },
  }),
  words: progress({
    current_stage: "C4",
    report: { id: CALL, state: "reading", etaSeconds: 95 },
  }),
  writing: progress({
    current_stage: "C5",
    report: { id: CALL, state: "reading", etaSeconds: 30 },
  }),
  retrying: progress({ run_state: "retrying", current_stage: "C4" }),
  budget: progress({
    current_stage: "C4",
    failure_code: "budget_cap_reached",
  }),
  waits: progress({
    state: "ready",
    local_state: "completed",
    automatic_progression: false,
    run_state: undefined,
  }),
  failed: progress({
    run_state: "failed",
    failure_code: "conversation_deadline",
    retry_available: true,
    recording_id: CALL,
  }),
  short: progress({
    run_state: "failed",
    ai_skip: {
      level: "auto",
      reason: "short_call",
      stopped_before: "C4",
      can_upgrade: false,
    },
  }),
  nobody: progress({
    run_state: "failed",
    ai_skip: {
      level: "auto",
      reason: "no_conversation",
      stopped_before: "C4",
      can_upgrade: false,
    },
  }),
};

const nothing = () => {};
const subscribe = () => () => {};

export function CallStoryPreview() {
  const search = useSyncExternalStore(
    subscribe,
    () => window.location.search,
    () => null,
  );
  if (search === null) return null;
  const asked = new URLSearchParams(search);
  const name = asked.get("case") ?? "amit";
  const still = asked.has("flat");
  const wait = WAITS[name];
  if (wait)
    return (
      <StoryWait
        callId={CALL}
        progress={wait}
        name="Amit Sharma"
        reportHref="#report"
        actions={{ whatsapp: "#whatsapp", call: { href: "#call" } }}
        onLeave={nothing}
        words={
          ["words", "writing"].includes(name)
            ? wordsOf(sampleCall().transcript)
            : null
        }
        still={still}
      />
    );
  return <Told key={name} name={name} still={still} />;
}

function Told({ name, still }: { name: string; still: boolean }) {
  const call = useMemo(() => caseOf(name), [name]);
  const [held, setHeld] = useState(call.lead);
  return (
    <SpeakerProfilesContext.Provider
      value={{
        callId: CALL,
        profiles: {
          [call.seller[0]]: { name: call.seller[1], role: "you", icon: null },
          [call.customer[0]]: {
            name: call.customer[1],
            role: "prospect",
            icon: null,
          },
        },
        drafts: {},
        save: () => false,
        canSave: false,
        error: null,
        server: true,
      }}
    >
      <ReportStory
        callId={CALL}
        report={call.report}
        transcript={call.transcript}
        lead={held}
        setLead={setHeld}
        audioSrc={call.audio}
        onLeave={nothing}
        still={still}
      />
    </SpeakerProfilesContext.Provider>
  );
}
