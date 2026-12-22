"use client";

/**
 * The real New analysis studio with a stand-in for the Sales Xray API, for tutorial
 * recordings. A generated recording (12 minutes of soft tone bursts) is picked the way
 * a person picks one; the account, workspace, allowance and analysis are fictional and
 * nothing is sent anywhere. No price or cost is answered or shown.
 */

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";

import { useEarlyWords } from "../../early-words";
import { UploadSessionProvider } from "../../hooks/upload-session";
import { UploadIndicator } from "../../shell/upload-indicator";
import { HeardLines } from "../../voice-stage/heard-lines";
import { WorkspaceAccessProvider } from "../../workspace-access";
import type { SalesReport } from "../../report-contract";
import { amitReport, amitTranscript } from "../report/story/amit-call";

export type UploadStep =
  | "start"
  | "picked"
  | "details"
  | "sending"
  | "analysing"
  | "words";

/**
 * Where the stand-in server says the analysis is (`?step=analysing&at=`). `walk`
 * goes through the three steps on its own, a few seconds each, to the report.
 */
const MOMENTS = [
  "waiting",
  "listening",
  "finding",
  "writing",
  "ready",
  "failed",
  "short",
] as const;
type Moment = (typeof MOMENTS)[number];
const WALK: readonly [Moment, number][] = [
  ["listening", 9],
  ["finding", 14],
  ["writing", 11],
];

const ACQUISITION = "/v1/conversation/acquisition";
const TENANT = "00000000-0000-4000-8000-0000000000a1";
const SAVED_CALL = "00000000-0000-4000-8000-0000000000c1";
const RECORDING = "00000000-0000-4000-8000-0000000000d1";
const PLAN = "00000000-0000-4000-8000-0000000000e1";
const FILE_NAME = "Call with Amit Sharma.wav";
const SECONDS = 12 * 60;

const ACCESS = {
  status: "ready" as const,
  authenticated: true,
  context: {
    personId: "fixture-person",
    sessionId: "fixture-session",
    tenantId: TENANT,
  },
  retry: () => {},
};

const ALLOWANCE = {
  allowance_seconds: 6_000,
  committed_seconds: 1_080,
  available_seconds: 4_920,
};

const ENTRY = {
  enabled: true,
  auth_mode: "account",
  site_key: null,
  challenge_action: null,
  policy_revision: "sales-xray-upload-v1",
  allowance_seconds: 6_000,
  report_languages: ["en", "hi-Deva+en", "mr-Deva+en"],
  report_language_default: "en",
};

const POLICY = {
  schema: "ac.sales-xray.private-upload-consent/1",
  policy_sha256: "c".repeat(64),
  title: "Upload your call and get your report",
  description:
    "Upload only a call you have permission to analyse. AC checks its length, " +
    "transcribes it and prepares your report. The call's length comes off your " +
    "minutes only when its report is ready; a call that fails uses none. Your " +
    "recording and report stay private for up to 30 days. Review the privacy " +
    "details before starting your analysis.",
  privacy_details:
    "Approved service providers receive the recording or its transcript only to " +
    "transcribe the call and prepare your report. AC keeps your recording, " +
    "transcript and report privately for up to 30 days, then deletes them. You " +
    "can request deletion from Privacy & support.",
  maximum_file_bytes: 100_000_000,
  maximum_call_seconds: 3_600,
  retention_days: 30,
  max_cost_paise: 0,
};

const STAGES = ["C2", "C4", "C5"].map((stage) => ({
  stage,
  provider: "approved-provider",
  model: "fixture-model",
  max_requests: 1,
  privacy_revision: "sales-xray-processing-plan-v1",
  privacy_notice:
    "An approved provider transcribes the call and prepares its report.",
}));

/** The call's place in the analysis now; `walk` counts from when it was accepted. */
function momentAt(at: string | null, since: number): Moment {
  const fixed = MOMENTS.find((moment) => moment === at);
  if (fixed) return fixed;
  if (at !== "walk") return "finding";
  let gone = (Date.now() - since) / 1_000;
  for (const [moment, seconds] of WALK) {
    if (gone < seconds) return moment;
    gone -= seconds;
  }
  return "ready";
}

const STAGE_AT: Record<Moment, string | null> = {
  waiting: null,
  listening: "C2",
  finding: "C4",
  writing: "C5",
  ready: "C6",
  failed: "C4",
  short: "C2",
};

function plan(moment: Moment, language = "en") {
  const accepted = moment !== "waiting";
  const stopped = moment === "failed" || moment === "short";
  return {
    id: PLAN,
    recording_id: RECORDING,
    plan_fingerprint: "a".repeat(64),
    privacy_revision: "sales-xray-processing-plan-v1",
    accepted,
    state: !accepted
      ? "quoted"
      : moment === "ready"
        ? "completed"
        : stopped
          ? "held"
          : "active",
    cost_label: "₹0 · approved allowance",
    max_cost_paise: 0,
    max_entitlement_seconds: 0,
    expires_at_epoch: 4_102_444_800,
    stages: STAGES,
    current_stage: STAGE_AT[moment],
    report_ready: moment === "ready",
    report_run_id: moment === "ready" ? "fixture-run" : null,
    automatic_progression: true,
    failure_code: null,
    report_language: language,
    coaching_prompt_revision: "coaching-v5",
  };
}

/** Each stage's own time by the server's clock: seconds from the start, to its end. */
const STAGE_TIMES: readonly [string, number, number][] = [
  ["C0", 0, 1],
  ["C1", 1, 3],
  ["C2", 3, 34],
  ["C3", 34, 35],
  ["C4", 35, 57],
  ["C5", 57, 76],
  ["C6", 76, 77],
];

function progress(id: string, moment: Moment, sha = "0".repeat(64)) {
  const bound = {
    submission_id: id,
    recording_id: RECORDING,
    source_sha256: sha,
    local_state: "completed",
    allowance: ALLOWANCE,
    display_name: "Call with Amit Sharma",
    display_name_revision: 1,
  };
  if (moment === "waiting")
    return {
      ...bound,
      state: "ready",
      has_report: false,
      automatic_progression: false,
      duration_ms: SECONDS * 1_000,
      stages: [],
    };
  const ready = moment === "ready";
  const stopped = moment === "failed" || moment === "short";
  const at = STAGE_TIMES.findIndex(([stage]) => stage === STAGE_AT[moment]);
  // The step it is on began a few seconds ago; the ones before it are behind it.
  const start = Date.now() - (STAGE_TIMES[at][1] + (stopped ? 40 : 6)) * 1_000;
  const time = (seconds: number) =>
    new Date(start + seconds * 1_000).toISOString();
  const state = (index: number) =>
    index < at || ready
      ? "completed"
      : index > at
        ? "waiting"
        : stopped
          ? "failed"
          : "running";
  return {
    ...bound,
    state: ready ? "report_ready" : stopped ? "held" : "active",
    has_report: ready,
    automatic_progression: !ready && !stopped,
    duration_ms: amitTranscript.duration_ms,
    failure_code: moment === "failed" ? "stage_failed" : null,
    run_state: ready ? "done" : stopped ? "failed" : "working",
    minute_state: ready ? "delivered" : stopped ? "released" : "reserved",
    retry_available: moment === "failed",
    current_stage: STAGE_AT[moment],
    terminal_state: ready ? "done" : stopped ? "failed" : null,
    stage_progress: STAGE_TIMES.map(([stage, from, to], index) => ({
      stage,
      state: state(index),
      started_at: index <= at || ready ? time(from) : null,
      finished_at: index < at || ready ? time(to) : null,
    })),
    stages: STAGE_TIMES.flatMap(([stage], index) =>
      ["C2", "C4", "C5"].includes(stage) && (index <= at || ready)
        ? [{ stage, state: state(index) }]
        : [],
    ),
    report: {
      id,
      state: ready ? "ready" : moment === "short" ? "short" : "reading",
      eta_s:
        { listening: 95, finding: 55, writing: 25 }[moment as string] ?? null,
    },
    ai_skip:
      moment === "short"
        ? {
            level: "auto",
            reason: "short_call",
            stopped_before: "C4",
            can_upgrade: true,
          }
        : null,
  };
}

/** What the server answers when it can't go on (`&refuse=`): too few minutes
 *  left, signed out, busy, or (`status`) the call that can't be read just now. */
const REFUSALS: Record<string, [number, string]> = {
  minutes: [
    403,
    "Your remaining trial minutes are not enough for this recording. Contact AC for more access.",
  ],
  "signed-out": [401, "Sign in again."],
  busy: [503, "Try again in a minute."],
  status: [503, "Try again in a minute."],
};

/** What was said on the made-up call, bound to the recording that was sent. */
const words = (sha = "0".repeat(64)) => ({
  source_sha256: sha,
  revision: amitTranscript.revision,
  timebase_id: amitTranscript.timebase_id,
  duration_ms: amitTranscript.duration_ms,
  segments: amitTranscript.segments,
});

const quoted = (evidence: { segment_id: string; quote: string }[]) =>
  evidence.map(({ segment_id, quote }) => ({ segment_id, quote }));

/** The made-up call's report, as the server sends one. */
function report(id: string, sha = "0".repeat(64)) {
  const { review_status, source_label, dimensions, story, summary } =
    amitReport as unknown as SalesReport;
  const { summary_evidence, strengths, missed_opportunities, improvements } =
    amitReport;
  const { objection_analysis, closing_analysis, verdict } = amitReport;
  const content = {
    summary,
    summary_evidence,
    strengths,
    missed_opportunities,
    improvements,
    objection_analysis,
    closing_analysis,
    verdict,
    dimensions: dimensions.map((dimension) => ({
      ...dimension,
      citations: [{ doc: "Doc-1", sections: ["Fictional source section"] }],
    })),
    // A story's quotes come without their times (the transcript has them), and a
    // day only in the words of its quote: this made-up one says it in others.
    story: story && {
      ...story,
      outcome: {
        ...story.outcome,
        next_step_when: null,
        evidence: quoted(story.outcome.evidence),
      },
      next_step: story.next_step && {
        ...story.next_step,
        evidence: quoted(story.next_step.evidence),
      },
      prospect_commitments: story.prospect_commitments.map((note) => ({
        ...note,
        evidence: quoted(note.evidence),
      })),
      seller_commitments: story.seller_commitments.map((note) => ({
        ...note,
        due_text: null,
        evidence: quoted(note.evidence),
      })),
    },
  };
  return {
    schema: "ac.sales-xray.report-envelope/2",
    submission_id: id,
    recording_id: RECORDING,
    run_id: "fixture-run",
    source_sha256: sha,
    transcript_revision: amitTranscript.revision,
    source_label,
    display_name: "Call with Amit Sharma",
    display_name_revision: 1,
    report: {
      schema: "ac.sales-xray.report-access/2",
      access: "claimed_account",
      review_status,
      numeric_publication: false,
      content,
    },
  };
}

function json(body: unknown, status = 200) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** How long the stand-in recording is on its way. */
const SENDING_MS = 7_000;

/**
 * The recording itself goes by XMLHttpRequest (upload-transport.ts). Its stand-in
 * answers through the same stand-in server once every byte has "arrived": over a
 * few seconds, or never past `hold` (0-1).
 */
function installSending(hold: number | null) {
  const Real = window.XMLHttpRequest;
  const text = Symbol("answer");
  window.XMLHttpRequest = class extends Real {
    private asked: { url: string; method: string; headers: Headers } | null =
      null;
    private clock = 0;
    private answer: { [text]: string; response: Response } | null = null;

    override open(method: string, url: string | URL, ...rest: unknown[]) {
      const address = new URL(url, window.location.href);
      const ours =
        address.origin === window.location.origin &&
        address.pathname.startsWith(`${ACQUISITION}/`);
      this.asked = ours
        ? { url: address.href, method, headers: new Headers() }
        : null;
      if (!ours)
        Reflect.apply(Real.prototype.open, this, [method, url, ...rest]);
    }
    override setRequestHeader(name: string, value: string) {
      if (this.asked) this.asked.headers.set(name, value);
      else super.setRequestHeader(name, value);
    }
    override send(body?: XMLHttpRequestBodyInit | null) {
      const { asked } = this;
      if (!asked) return super.send(body);
      const total = body instanceof Blob ? body.size : 1;
      const tell = (type: string, part: number) =>
        this.upload.dispatchEvent(
          new ProgressEvent(type, {
            lengthComputable: true,
            loaded: Math.round(total * part),
            total,
          }),
        );
      const began = Date.now();
      tell("loadstart", 0);
      this.clock = window.setInterval(() => {
        const part = Math.min(1, (Date.now() - began) / SENDING_MS);
        tell("progress", Math.min(part, hold ?? 1));
        if (part < 1 || hold !== null) return;
        window.clearInterval(this.clock);
        tell("load", 1);
        void window
          .fetch(asked.url, { method: asked.method, headers: asked.headers })
          .then(async (response) => {
            this.answer = { [text]: await response.text(), response };
            this.dispatchEvent(new ProgressEvent("load"));
          });
      }, 120);
    }
    override abort() {
      window.clearInterval(this.clock);
      if (this.asked) this.dispatchEvent(new ProgressEvent("abort"));
      else super.abort();
    }
    override get status() {
      return this.answer?.response.status ?? super.status;
    }
    override get statusText() {
      return this.answer?.response.statusText ?? super.statusText;
    }
    override get responseText() {
      return this.answer?.[text] ?? super.responseText;
    }
    override get responseURL() {
      return this.asked && this.answer ? this.asked.url : super.responseURL;
    }
    override getAllResponseHeaders() {
      return this.answer
        ? [...this.answer.response.headers]
            .map(([name, value]) => `${name}: ${value}`)
            .join("\r\n")
        : super.getAllResponseHeaders();
    }
  };
}

/**
 * Answers the API reads the studio and shell make, as a signed-in person with a
 * personal workspace would get them. Unknown API paths get a 404, so no real
 * account data can appear in a recording.
 */
function installApi(step: UploadStep, params: URLSearchParams) {
  // A file that is sent goes on through the whole analysis by itself.
  const at = params.get("at") ?? (step === "sending" ? "walk" : null);
  const marked = window as Window & { __uploadFixture?: boolean };
  if (marked.__uploadFixture) return;
  marked.__uploadFixture = true;
  // A call the studio remembers from an earlier visit would open instead.
  try {
    localStorage.removeItem("ac.xray.submission.v1");
    localStorage.removeItem("ac.xray.pending-upload.v1");
  } catch {
    /* storage blocked: nothing remembered either */
  }
  const sent = new Set<string>(step === "analysing" ? [SAVED_CALL] : []);
  /** When each call's analysis was accepted. */
  const accepted = new Map<string, number>(
    step === "analysing" && at !== "waiting" ? [[SAVED_CALL, Date.now()]] : [],
  );
  const moment = (id: string): Moment => {
    const since = accepted.get(id);
    return since === undefined ? "waiting" : momentAt(at, since);
  };
  /** Calls whose state was read once (`&refuse=status`). */
  const read = new Set<string>();
  // The studio checks the server bound exactly the file it sent.
  const shas = new Map<string, string>();
  /** The report's language, as it was chosen with the recording. */
  let language = "en";
  const hold = params.get("sent");
  const asked = params.get("refuse") ?? "";
  const refusal = REFUSALS[asked];
  installSending(hold === null ? null : Number(hold) / 100);
  const real = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const raw =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const url = new URL(raw, window.location.href);
    if (
      url.origin !== window.location.origin ||
      !url.pathname.startsWith("/v1/")
    )
      return real(input, init);
    // Answer after a short wait, as a network does: an instant answer would let
    // the studio's status polling run without ever yielding to the page.
    await new Promise((resolve) => window.setTimeout(resolve, 120));
    const method = (
      init.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const path = url.pathname;
    if (path === "/v1/me/workspaces")
      return json({
        person_id: "fixture-person",
        session_id: "fixture-session",
        selected_tenant_id: TENANT,
        workspaces: [{ tenant_id: TENANT, name: "Personal" }],
      });
    if (path === "/v1/me/sales-xray-workspaces")
      return json({
        selected_tenant_id: TENANT,
        workspaces: [
          {
            tenant_id: TENANT,
            kind: "personal",
            name: "Personal",
            role: null,
            sales_xray_enabled: true,
          },
        ],
      });
    if (path === "/v1/me/sales-xray-profile/write-eligibility")
      return json(null, 204);
    if (path === `${ACQUISITION}/entry`) return json(ENTRY);
    if (path === `${ACQUISITION}/upload-policy`) return json(POLICY);
    if (path === `${ACQUISITION}/session`)
      return json({ state: "claimed", allowance: ALLOWANCE });
    if (path === `${ACQUISITION}/availability`) return json({ paused: false });
    if (path === `${ACQUISITION}/submissions` && method === "GET")
      return json({ submissions: [], next_cursor: null });
    const call = new RegExp(
      `^${ACQUISITION}/submissions/([0-9a-f-]{36})(/.*)?$`,
    ).exec(path);
    if (call) {
      const [, id, rest = ""] = call;
      if (rest === "/source" && method === "PUT") {
        sent.add(id);
        const sha = new Headers(init.headers).get("X-Source-SHA256");
        if (sha) shas.set(id, sha);
        return json(progress(id, "waiting", shas.get(id)), 202);
      }
      if (rest === "/plan/quote" && method === "POST") {
        if (refusal) return json({ detail: refusal[1] }, refusal[0]);
        const chosen = JSON.parse(String(init.body ?? "{}")) as {
          report_language?: string;
        };
        language = chosen.report_language ?? language;
        return json(plan("waiting", language), 201);
      }
      if (rest === "/plan" && method === "POST") {
        accepted.set(id, Date.now());
        return json(plan(moment(id), language), 202);
      }
      if (rest === "/plan")
        return accepted.has(id)
          ? json(plan(moment(id), language))
          : json({}, 404);
      // The words are there from the end of the listening step when asked for
      // early, with the report otherwise.
      if (rest === "/transcript")
        return moment(id) === "ready" ||
          (url.searchParams.get("early") === "true" &&
            ["finding", "writing"].includes(moment(id)))
          ? json(words(shas.get(id)))
          : json({ detail: "Not ready yet." }, 404);
      if (rest === "/report")
        return moment(id) === "ready"
          ? json(report(id, shas.get(id)))
          : json({ detail: "Not ready yet." }, 404);
      // The first read opens the call; the ones after it don't get through.
      if (rest === "" && method === "GET" && asked === "status" && read.has(id))
        return json({ detail: refusal[1] }, refusal[0]);
      if (rest === "" && method === "GET") read.add(id);
      if (rest === "" && method === "GET")
        return sent.has(id)
          ? json(progress(id, moment(id), shas.get(id)))
          : json({}, 404);
    }
    return json({ detail: "Not part of this preview." }, 404);
  };
}

/** A real, playable recording: 12 minutes of soft tone bursts with pauses. */
function recording(): File {
  const rate = 8_000;
  const samples = rate * SECONDS;
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i += 1)
      view.setUint8(at + i, value.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples * 2, true);
  let seed = 7;
  for (let i = 0; i < samples; i += 1) {
    const t = i / rate;
    const phrase = Math.max(0, Math.sin(t * 0.9) * Math.sin(t * 2.3 + 1));
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    const noise = (seed / 2_147_483_648) * 2 - 1;
    const value =
      phrase * (0.5 * Math.sin(2 * Math.PI * 180 * t) + 0.3 * noise) * 9_000;
    view.setInt16(44 + i * 2, Math.round(value), true);
  }
  return new File([buffer], FILE_NAME, { type: "audio/wav" });
}

const STEPS: readonly string[] = ["picked", "details", "sending", "analysing"];

const Studio = dynamic(
  async () => {
    const params = new URLSearchParams(window.location.search);
    const step = params.get("step") ?? "";
    installApi(STEPS.includes(step) ? (step as UploadStep) : "start", params);
    return (await import("../../acquisition-studio")).AcquisitionStudio;
  },
  { ssr: false },
);

/** The call's lines alone, as they stand under its voice (`?step=words`). */
function Words() {
  const words = useEarlyWords(SAVED_CALL, { enabled: true, stage: "C4" });
  return (
    <main
      style={{
        display: "grid",
        gap: "var(--sx-space-2, 8px)",
        boxSizing: "border-box",
        width: "min(100%, 760px)",
        margin: "0 auto",
        padding: "120px 20px",
        textAlign: "center",
      }}
    >
      <h1 style={{ margin: 0, font: "var(--sx-text-title)" }}>
        Finding what matters
      </h1>
      <p style={{ margin: 0, color: "var(--lx-muted)" }}>Ready in ~1 min</p>
      <HeardLines words={words}>
        Finding key moments, objections and next steps
      </HeardLines>
      <p style={{ margin: 0, color: "var(--lx-muted)" }}>
        You can leave this page
      </p>
    </main>
  );
}

const WordsPreview = dynamic(
  async () => {
    installApi("analysing", new URLSearchParams("at=finding"));
    return Words;
  },
  { ssr: false },
);

export function UploadPreview({ step }: { step: UploadStep }) {
  // Pick the recording (tick the terms, press Analyse) as the person would,
  // once the studio's upload page is ready.
  useEffect(() => {
    if (step !== "picked" && step !== "details" && step !== "sending") return;
    let seen = 0;
    let picked = false;
    const timer = window.setInterval(() => {
      const input =
        document.querySelector<HTMLInputElement>('input[type="file"]');
      if (!input || input.disabled) return;
      seen += 1;
      if (!picked) {
        if (seen < 4) return;
        const files = new DataTransfer();
        files.items.add(recording());
        input.files = files.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
        picked = true;
        if (step === "picked") window.clearInterval(timer);
        return;
      }
      const box = document.querySelector<HTMLInputElement>(
        '.studio-consent input[type="checkbox"]',
      );
      if (!box) return;
      if (!box.checked) box.click();
      box.closest(".studio-consent")?.scrollIntoView({ block: "center" });
      if (step === "sending") {
        const analyse = document.querySelector<HTMLButtonElement>(
          '[data-sx-feature="analysis_studio_upload"]',
        );
        if (!analyse || analyse.disabled) return;
        analyse.click();
      }
      window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [step]);
  // `&leave=8`: after so many seconds the person goes to another page.
  const [left, setLeft] = useState(false);
  useEffect(() => {
    const seconds = Number(new URLSearchParams(location.search).get("leave"));
    if (!seconds) return;
    const timer = window.setTimeout(() => setLeft(true), seconds * 1000);
    return () => window.clearTimeout(timer);
  }, []);
  if (step === "words") return <WordsPreview />;
  return (
    <UploadSessionProvider>
      <WorkspaceAccessProvider value={ACCESS}>
        {left ? (
          <UploadIndicator />
        ) : (
          <Studio requestedCallId={step === "analysing" ? SAVED_CALL : null} />
        )}
      </WorkspaceAccessProvider>
    </UploadSessionProvider>
  );
}
