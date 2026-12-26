import { parseClips, type CoachingClip } from "./media-contract";
import {
  parseCoaching,
  parseEvidence,
  parseStrength,
  shownCallLabel,
  type Coaching,
  type Evidence,
  type Strength,
  type TextLesson,
} from "./coaching-client";
import { parseTeamCoaching, type TeamCoaching } from "./team-contract";
import { requestedCall } from "./call-request";
import { PAGE } from "./coaching-copy";
export { requestedCall } from "./call-request";

export type CallCoaching = {
  schema: "ac.sales-xray.call-coaching/1";
  person_id: string;
  tenant_id: string;
  session_id?: string | null;
  submission_id: string;
  recording_id: string;
  source_sha256: string;
  transcript_revision: string;
  report_revision: string;
  call_label: string;
  state: "ready" | "unavailable";
  basis:
    | "skill_evidence"
    | "report_suggestion"
    | "general_practice"
    | "unavailable";
  focus: Coaching["focus"];
  evidence: Evidence[];
  root_cause: Coaching["root_cause"];
  lesson: (Omit<TextLesson, "own_call"> & { own_call: Evidence | null }) | null;
  practice: Coaching["practice"];
  mission: Coaching["mission"];
  media_clips?: CoachingClip[];
  /** A quoted "What worked" finding from this call's report (spec 3.6). */
  strength?: Strength | null;
  /** How many other suggestions the report holds; Coaching keeps one focus. */
  other_suggestions?: number;
  /** Fictional AC Sandbox data, read only by the person who imported it. */
  sandbox?: boolean;
  /** The fictional rep whose call this is (sandbox only). */
  rep_person_id?: string | null;
  rep_name?: string | null;
  limitations: string[];
};
export type CoachingResult =
  | { data: Coaching | CallCoaching | TeamCoaching; error: null }
  /** `notYet`: this call has no coaching yet, which is no fault. */
  | { data: null; error: string; notYet?: true };

/** null = My coaching, "team", a call id, or "person:<id>" (another rep). */
export function coachingPath(callId: string | null): string {
  if (callId === "team") return "/v1/me/coaching/team";
  if (callId?.startsWith("person:"))
    return `/v1/me/coaching/people/${callId.slice(7)}`;
  return callId ? `/v1/me/coaching/calls/${callId}` : "/v1/me/coaching";
}
export function sharedPerson(callId: string | null): string | null {
  return callId?.startsWith("person:") ? requestedCall(callId.slice(7)) : null;
}
export function isCallCoaching(
  data: Coaching | CallCoaching | TeamCoaching,
): data is CallCoaching {
  return data.schema === "ac.sales-xray.call-coaching/1";
}
export function isTeamCoaching(
  data: Coaching | CallCoaching | TeamCoaching,
): data is TeamCoaching {
  return data.schema === "ac.sales-xray.team-coaching/1";
}
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown, fallback = "") =>
  typeof value === "string" && value.trim() ? value : fallback;
const texts = (value: unknown) =>
  Array.isArray(value)
    ? value.filter((s): s is string => typeof s === "string" && !!s.trim())
    : [];

/** Identity/source boundaries are strict. Missing optional display fields default. */
export function parseCallCoaching(
  value: unknown,
  callId: string,
): CallCoaching | null {
  const item = object(value);
  if (
    item.schema !== "ac.sales-xray.call-coaching/1" ||
    item.authority !== "provisional" ||
    item.entitlement !== "coaching" ||
    item.entitlement_policy !== "AUT-1678-open-access" ||
    requestedCall(item.submission_id) !== callId ||
    !requestedCall(item.person_id) ||
    !requestedCall(item.tenant_id) ||
    (item.session_id != null && !requestedCall(item.session_id)) ||
    !requestedCall(item.recording_id) ||
    !/^[0-9a-f]{64}$/.test(text(item.source_sha256)) ||
    !/^[0-9a-f]{64}$/.test(text(item.report_revision)) ||
    !text(item.transcript_revision) ||
    !["ready", "unavailable"].includes(text(item.state)) ||
    ![
      "skill_evidence",
      "report_suggestion",
      "general_practice",
      "unavailable",
    ].includes(text(item.basis)) ||
    item.recommended_media != null
  )
    return null;
  const ownEvidence = (raw: unknown): Evidence | null => {
    try {
      const moment = parseEvidence(raw);
      return moment.submission_id === item.submission_id &&
        moment.recording_id === item.recording_id &&
        moment.source_sha256 === item.source_sha256 &&
        moment.transcript_revision === item.transcript_revision
        ? moment
        : null;
    } catch {
      return null;
    }
  };
  const evidence: Evidence[] = [];
  for (const raw of Array.isArray(item.evidence) ? item.evidence : []) {
    const moment = ownEvidence(raw);
    if (!moment) return null;
    if (evidence.length < 4) evidence.push(moment);
  }
  const focus = object(item.focus),
    mission = object(item.mission),
    lesson = object(item.lesson);
  const practice = object(item.practice),
    cause = object(item.root_cause);
  if (
    item.state === "ready" &&
    (!text(focus.skill_id) ||
      !text(focus.label) ||
      !text(mission.behavior) ||
      mission.skill_id !== focus.skill_id ||
      mission.origin_submission_id !== callId ||
      mission.status !== "active" ||
      !Number.isFinite(Date.parse(text(mission.active_since))) ||
      !Number.isFinite(Date.parse(text(focus.selected_at))) ||
      !text(lesson.title) ||
      lesson.next_call_connection !== mission.behavior)
  )
    return null;
  if (
    item.state === "unavailable" &&
    (item.focus ||
      evidence.length ||
      item.mission ||
      item.lesson ||
      item.practice)
  )
    return null;
  const ownCall = lesson.own_call == null ? null : ownEvidence(lesson.own_call);
  if (lesson.own_call != null && !ownCall) return null;
  // Optional: a malformed or foreign strength is dropped, never the coaching.
  const strength =
    item.state === "ready"
      ? parseStrength(item.strength, (moment) => ownEvidence(moment) !== null)
      : null;
  return {
    schema: "ac.sales-xray.call-coaching/1",
    person_id: item.person_id as string,
    tenant_id: item.tenant_id as string,
    session_id: item.session_id as string | null | undefined,
    submission_id: callId,
    recording_id: item.recording_id as string,
    source_sha256: item.source_sha256 as string,
    transcript_revision: item.transcript_revision as string,
    report_revision: item.report_revision as string,
    call_label: shownCallLabel(text(item.call_label, "Sales call")),
    state: item.state as CallCoaching["state"],
    basis: item.basis as CallCoaching["basis"],
    evidence,
    media_clips: item.state === "ready" ? parseClips(item.media_clips) : [],
    strength,
    other_suggestions:
      item.state === "ready" &&
      Number.isInteger(item.other_suggestions) &&
      (item.other_suggestions as number) > 0
        ? Math.min(item.other_suggestions as number, 20)
        : 0,
    root_cause: {
      hypothesis: text(
        cause.hypothesis,
        "This call does not establish the reason for a recurring gap.",
      ),
      gap_type: text(cause.gap_type, "uncertain"),
      confidence: text(cause.confidence, "uncertain"),
    },
    focus:
      item.state === "ready"
        ? {
            skill_id: text(focus.skill_id),
            label: text(focus.label),
            explanation: text(focus.explanation),
            why_it_matters: text(focus.why_it_matters),
            selected_reason: text(
              focus.selected_reason,
              "This call’s report suggested it.",
            ),
            selected_at: text(focus.selected_at),
            status: "provisional",
            verdict: text(focus.verdict, text(mission.behavior)),
          }
        : null,
    mission:
      item.state === "ready"
        ? {
            skill_id: text(mission.skill_id),
            behavior: text(mission.behavior),
            context: text(
              mission.context,
              "When a comparable situation gives you an opportunity.",
            ),
            done_when: text(
              mission.done_when,
              "Keep one attempted moment for review.",
            ),
            cue: text(mission.cue, "One useful change. Keep your own words."),
            active_since: text(mission.active_since),
            origin_submission_id: callId,
            status: "active",
          }
        : null,
    practice:
      item.state === "ready"
        ? {
            exercise: text(
              practice.exercise,
              "Review this call and rehearse one response in your own words.",
            ),
            success_condition: text(
              practice.success_condition,
              text(mission.done_when),
            ),
            gap_type: text(practice.gap_type, "uncertain"),
            estimated_minutes: null,
          }
        : null,
    lesson:
      item.state === "ready"
        ? {
            title: text(lesson.title),
            quick_idea: text(lesson.quick_idea),
            framework: texts(lesson.framework),
            why_it_matters: text(lesson.why_it_matters),
            good_looks_like: text(lesson.good_looks_like),
            better_direction: text(
              lesson.better_direction,
              text(mission.behavior),
            ),
            example_wording: texts(lesson.example_wording),
            when_to_use: text(lesson.when_to_use, text(mission.context)),
            when_not: text(
              lesson.when_not,
              "Use the change only when it fits the situation and respects the prospect's boundary.",
            ),
            checklist: texts(lesson.checklist),
            source: text(lesson.source, "Owner's approved Coaching guidance"),
            own_call: ownCall,
            next_call_connection: text(mission.behavior),
          }
        : null,
    sandbox: item.sandbox === true,
    rep_person_id:
      item.sandbox === true ? requestedCall(item.rep_person_id) : null,
    rep_name:
      item.sandbox === true && text(item.rep_name)
        ? text(item.rep_name).slice(0, 120)
        : null,
    limitations: texts(item.limitations),
  };
}

/** Another rep's view must be exactly that rep's, never the viewer's. */
function personCoaching(raw: unknown, person: string): Coaching | null {
  const view = parseCoaching(raw);
  return view.person_id === person ? view : null;
}

/** As long as the app's other reads wait (READ_WAIT_MS in leads-client.ts). It
 *  gave up at 10 s, while a read of many reports was still on its way. */
export const COACHING_WAIT_MS = 20_000;

/** All reads return a result; private diagnostics never reach the page. */
export async function readCoaching(
  callId: string | null,
  init: RequestInit = {},
  origin = "",
  // The server's own read passes serverFetch (coaching-server.ts).
  fetcher: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<CoachingResult> {
  const person = sharedPerson(callId);
  if (callId?.startsWith("person:") && person !== callId.slice(7))
    return {
      data: null,
      error: "This link doesn’t work. Open Team coaching again.",
    };
  if (
    callId !== null &&
    callId !== "team" &&
    !person &&
    requestedCall(callId) !== callId
  )
    return {
      data: null,
      error: "This link doesn’t work. Open the call’s report again.",
    };
  try {
    const readHeaders = new Headers(init.headers);
    readHeaders.set("Accept", "application/json");
    const response = await fetcher(`${origin}${coachingPath(callId)}`, {
      ...init,
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      signal: init.signal
        ? AbortSignal.any([init.signal, AbortSignal.timeout(COACHING_WAIT_MS)])
        : AbortSignal.timeout(COACHING_WAIT_MS),
      headers: readHeaders,
    });
    // Not made yet, or not made for this call: nothing went wrong.
    if (callId && !person && callId !== "team")
      if (response.status === 404 || response.status === 409)
        return { data: null, error: PAGE.notYet, notYet: true };
    if (!response.ok)
      return {
        data: null,
        error:
          response.status === 401
            ? "Sign in to see your Coaching."
            : response.status === 403
              ? "Coaching is unavailable in this workspace."
              : person && response.status === 404
                ? "This coaching is not shared with you."
                : "Coaching didn’t load. Try again.",
      };
    if (!response.headers.get("content-type")?.includes("application/json"))
      return { data: null, error: "Coaching didn’t load. Try again." };
    const raw: unknown = await response.json();
    // A person's coaching the server will not show answers 200 "not shared"
    // (coaching/http.py, 9 Nov 2026), as it once answered 404: both read the
    // same, so the page is right whichever server it meets.
    if (person && object(raw).schema === "ac.sales-xray.coaching-not-shared/1")
      return { data: null, error: "This coaching is not shared with you." };
    const data =
      callId === "team"
        ? parseTeamCoaching(raw)
        : person
          ? personCoaching(raw, person)
          : callId
            ? parseCallCoaching(raw, callId)
            : parseCoaching(raw);
    return data
      ? { data, error: null }
      : { data: null, error: "Coaching didn’t load. Try again." };
  } catch {
    return { data: null, error: "Coaching didn’t load. Try again." };
  }
}
