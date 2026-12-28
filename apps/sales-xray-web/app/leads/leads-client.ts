/**
 * Sales Xray CRM (code name Lead Desk) API client: /v1/lead-desk.
 *
 * Reads check the few fields the screens depend on and ignore any others, so
 * a new API field never breaks the page. Writes carry a command id so a retry
 * after a dropped connection never records the same thing twice.
 */

import type { LeadSales } from "./products/products-client";
import type { SpecialLine } from "./say/price-words";
import type { SpecialPrice } from "./say/say-client";
import { withDisplayNames } from "../display-name";
import { sendWrite, writesNow } from "../sync/write-queue";
import { hashWords } from "../last-hash";
import { earlyFetch, forgetSharedReads } from "../early-reads";
import { onWorkspaceChange } from "../workspace-change";
import { noteLeadMoved } from "./lead-moves";
import type { Badge } from "./badge-client";
import type { LeadList, ListCount } from "./lists/lists";
import type { LeadPrice, PriceAnswer, PriceSaid } from "./price-talk";
import type { MeetingView, MoveOption } from "./pipeline/pipeline-client";
import type { WaTemplate } from "./whatsapp-client";
import type { WaCost } from "./whatsapp-money";

export const LEADS_PATH = "/leads";
const API = "/v1/lead-desk";

export type WhyKind =
  | "due"
  | "new"
  | "retry"
  | "later"
  | "open"
  | "closed"
  | "waiting";

export type SlaSignal = {
  started_at: string;
  elapsed_minutes: number;
  target_minutes: number;
  paused: boolean;
  computed_at: string;
  refresh_at?: string | null;
};

export type LeadRow = {
  last_activity_at?: string;
  last_activity_kind?: "came_in" | "call" | "stage_change" | "given_to";
  owner_left?: boolean;
  lead_id: string;
  revision: number;
  name: string;
  company: string | null;
  city: string | null;
  language: string | null;
  interest: string | null;
  phone_last4: string | null;
  /** The whole number, when the organisation shows full numbers in lists. */
  phone?: string | null;
  stage: Stage;
  stage_label: string;
  source: string;
  source_label: string;
  /** Only where people are asked before calling; `may_call`: Start calling
   *  takes them. */
  permit?: { call: PermitState; whatsapp: PermitState; may_call: boolean };
  owner_person_id: string | null;
  owner_name: string | null;
  /** Their photo, once the server sends it; else their character (#33). */
  owner_photo_url?: string | null;
  why: string;
  why_kind: WhyKind;
  next_action_at: string | null;
  created_at: string;
  /** When the person sent it, when its source said and that differs from created_at
   *  (a Meta form's time): an older enquiry brought in later says its own day. */
  received_at?: string | null;
  /** The lead's last change, and when its owner was given it (the lead page's
   *  Timeline, owner, 16 Nov 2026). */
  updated_at?: string | null;
  assigned_at?: string | null;
  re_enquiry_count?: number;
  latest_source?: string | null;
  last_enquiry_at?: string | null;
  connected_calls?: number;
  buyer_intent_score?: number | null;
  sla?: SlaSignal | null;
  attempts: number;
  calls: number;
  last_result: string | null;
  last_result_label: string | null;
  test_data: boolean;
  /** Its call is more than an hour late (a new lead counts from its arrival). */
  overdue?: boolean;
  /** The business own stage (its key), when it has a stage list (Lead stages). */
  step?: string | null;
  /** The organisation's pipeline the lead is in ("main" until there are more). */
  pipeline?: string;
  /** Inbound or Cold (ph1-16). */
  side?: "inbound" | "cold";
  /** They called, nobody picked up, and nobody has called back yet. */
  missed_at?: string | null;
  missed_calls?: number;
  /** Lead OS: when it entered its stage (null: not moved since Lead OS). */
  stage_at?: string | null;
  group?: "active" | "won" | "lost" | "junk";
  outcome_reason?: string | null;
  outcome_reason_label?: string | null;
  last_contact_at?: string | null;
  next_action_note?: string | null;
  /** An open lead past New with no follow-up set. */
  no_next_action?: boolean;
  /** It has an email address: the card offers one-tap Email. */
  has_email?: boolean;
  /** Archive and Bin (shelf API): when it was archived or moved to the Bin. */
  archived_at?: string | null;
  binned_at?: string | null;
  /** The workspace's tags on this lead, in the workspace's order (0165). */
  tags?: TagChip[];
  /** The list it stands in, when that is not a sales one (lists/lists.ts). */
  list?: LeadList;
  /** We wrote or called, and nobody has answered yet. */
  no_reply?: boolean;
};

export type MessageTemplate = { key: string; label: string; text: string };

export type Stage =
  | "new"
  | "not_connected"
  | "follow_up"
  | "interested"
  | "won"
  | "lost"
  | "junk";

/** What a person said to a phone call, or to WhatsApp (permission/). */
export type PermitState = "not_asked" | "asked" | "yes" | "no" | "stop";
/** They said no to calls, or asked us to stop: no Call anywhere for them. */
export const noCallsTo = (call: PermitState | undefined) =>
  call === "no" || call === "stop";
export type CallsClosed = { words: string; href: string; label: string };
export type PermitLine = {
  state: PermitState;
  how: string | null;
  said_on: string | null;
  noted_at: string | null;
  by: string | null;
  call_at: string | null;
};
export type LeadPermit = {
  call: PermitLine;
  whatsapp: PermitLine;
  /** False after a no or a stop to calls: no Call button. */
  may_call: boolean;
  can_note: boolean;
};

export type Desk = {
  older?: number;
  /** Only with a list beside Sales that this person may open. */
  lists?: ListCount[];
  /** The organisation's own lists, from files' Source columns (ph1-18). */
  file_sources?: string[];
  me: {
    person_id: string;
    name: string;
    role: string;
    can_manage: boolean;
    /** Reads the team's leads: managers, and Viewers, who change nothing (Roles B). */
    can_see_team?: boolean;
    /** Off: the lead rules give this seller no new leads (UX study item 8). */
    taking_leads?: boolean;
    /** Outside work hours with the pause on: new leads wait until then. */
    paused_until?: string | null;
    /** A new seller who may not call yet: what to say, and where to go on. */
    calls_closed?: CallsClosed;
    /** The owner switched "Ask before calling" on. */
    asks_first?: boolean;
  };
  numbers: {
    calls: number;
    connected: number;
    talk_seconds: number;
    /** Call-button dials' time away from the app: an estimate, never talk time. */
    talk_estimated_seconds?: number;
    /** Calls out whose outcome the phone never told us: neither connected
     *  nor not (owner and Dipak, 2 Nov 2026). */
    unknown?: number;
    /** Of the talk time, the seconds the phone's recordings measured. */
    talk_recorded_seconds?: number;
    notes?: number;
    messages?: number;
    follow_ups_done: number;
    new_assigned: number;
  };
  counts: {
    open: number;
    new: number;
    follow_up_due: number;
    not_connected: number;
    later_today: number;
    unassigned: number | null;
    overdue?: number;
    call_back?: number;
  };
  queue: LeadRow[];
  call_mode: "simulated" | "phone";
  sandbox: boolean;
  generated_at: string;
  /** The next few days, after today. */
  upcoming?: LeadRow[];
  templates?: MessageTemplate[];
  /** Missed calls from my leads, newest first, until someone calls back. */
  call_back?: LeadRow[];
  /** My calls of the last hours with no answer saved since (teardown 3). */
  unanswered?: Unanswered[];
  /** The Leads badge as GET /badge counts it: the Inbound To Call list's rows. */
  badge?: Badge | null;
};

export type { Badge } from "./badge-client";

/** A call of mine still waiting for its answer: Finish it from Leads. */
export type Unanswered = {
  lead_id: string;
  name: string;
  called_at: string;
  event_id: string;
  /** False: a dial the phone's call log hasn't shown, maybe never placed. */
  phone_saw?: boolean;
};

export type LeadEvent = {
  source_answers?: { label: string; value: string }[];
  attribution?: Record<string, string>;
  kind:
    | "captured"
    | "repeat"
    | "assigned"
    | "reassigned"
    | "call"
    | "result"
    | "note"
    | "edited"
    | "message"
    | "scheduled"
    | "task"
    | "stage"
    | "meeting"
    | "suggestion";
  /** An after-call answer its seller undid: it counts nowhere (ph2-37). */
  answer_undone?: boolean;
  /** A repeat enquiry that brought a Cold lead back to Inbound (teardown 23). */
  to_inbound?: boolean;
  at: string;
  actor_name: string | null;
  /** Who did it, for their photo or character (#31), once the server sends it. */
  actor_person_id?: string | null;
  actor_photo_url?: string | null;
  stage: string | null;
  stage_label: string | null;
  reason: string | null;
  reason_label: string | null;
  connected: boolean | null;
  note: string | null;
  next_action_at: string | null;
  owner_name: string | null;
  previous_owner_name: string | null;
  allocation_reason: string | null;
  source_label: string | null;
  submission_id: string | null;
  simulated: boolean | null;
  recording?: boolean | null;
  duration_seconds: number | null;
  /** A Call-button dial: its seconds are time away from the app, never talk
   *  time (seller Flow 1, F2, 13 Nov 2026). */
  estimated?: boolean | null;
  /** A call on My work and Calls, as Home counts it (owner and Dipak, 2 Nov
   *  2026): its outcome, and where its seconds came from. */
  outcome?: "connected" | "not_connected" | "unknown" | null;
  app_call_id?: string | null;
  confirmation?: string | null;
  ring_seconds?: number | null;
  raw_type?: number | null;
  seconds_from?: "call_log" | "recording" | null;
  changed?: string[] | null;
  /** Archive and Bin: "archive", "bin", "restore_archive" or "restore_bin". */
  shelf?: ShelfAction | null;
  channel?: string | null;
  /** A message, email or call we sent: its touch (v1.95 outreach log). */
  touch?: TouchView | null;
  template_label?: string | null;
  /** "phone": the seller's phone logged this call by itself (UX study item 5). */
  via?: "phone" | "dialler_recording" | null;
  direction?:
    | "outgoing"
    | "incoming"
    | "missed"
    | "rejected"
    | "blocked"
    | null;
  /** A phone-logged call: its seller may mark it private (shown to them only). */
  event_id?: string | null;
  can_hide?: boolean;
  private?: boolean;
  /** "Called by mistake": on the history for everyone, counted as no call. */
  mistake?: boolean;
  task_action?: string | null;
  /** A task's history: what it is ("call_back") and when it is due. */
  task_kind?: string | null;
  due_at?: string | null;
  /** A stage move (Lead OS): how, from where, by whom or what, and why. */
  action?: "move" | "close" | "reopen" | "reclassify" | string | null;
  from_label?: string | null;
  move_source?: string | null;
  /** Something they did elsewhere: "pay_click". */
  signal?: string | null;
  outcome_reason?: string | null;
  outcome_reason_label?: string | null;
  /** A move to Won: what the deal was worth, whole rupees. */
  amount?: number | null;
  /** A price that came up, with an after-call answer or corrected later. */
  price?: PriceSaid | null;
  /** Money still to pay (leads/money): added, changed, paid, undone, promised,
   *  removed or back; whole rupees, and the day it is due or promised. */
  money?: { did: string; amount: number | null; day: string | null } | null;
  /** What they want to buy, offered, or paid (leads/products); whole rupees. */
  sale?: { did: string; words: string | null; amount: number | null } | null;
  /** A special price asked or answered (say/). */
  special?: SpecialLine | null;
  /** What the lead may bring; neither: it was taken off. */
  worth?: { amount?: number | null; pieces?: number | null } | null;
  /** Money given back on its sale, and what is left of that. */
  refund?: { amount?: number | null; left: number } | null;
  /** Messages to them: they asked us to stop, said yes again, or a teammate
   *  tapped "Not a stop". */
  stop?: {
    did: "stopped" | "stopped_offers" | "yes_again" | "not_a_stop" | string;
    channel: string | null;
    /** They said it on another channel, and it holds here too. */
    said_on: string | null;
    /** A teammate wrote it down for them, with how they said it. */
    noted: boolean;
    how: string | null;
    /** Only what is automatic stopped: a person may still write. */
    auto_only: boolean;
  } | null;
  /** A meeting's history: scheduled, rescheduled, done, missed, cancelled. */
  meeting_action?: string | null;
  starts_at?: string | null;
  from_starts_at?: string | null;
  mode_label?: string | null;
  /** A change an AI app or an API key made (ai-writes, 25 Oct 2026): which one, and
   * whether this person may still undo it (7 days). */
  app_label?: string | null;
  change_id?: string | null;
  can_undo?: boolean;
};

/** An estimate, never revenue: whose word it is, or what it was worked out of. */
export type LeadWorth = {
  /** Null: nobody knows. */
  amount: number | null;
  by: "set" | "quoted" | "file" | "pieces" | "kind" | "usual" | string | null;
  pieces?: number | null;
  pieces_from?: "person" | "form" | null;
  /** The company's price for each of so many. */
  each?: number | null;
  /** The usual sale of a company whose sales lie far apart. */
  low?: number | null;
  high?: number | null;
  /** It has a price for each number of pieces. */
  by_pieces?: boolean;
};

export type LeadDetail = {
  /** The server reads `follow_up_chosen` on an after-call answer (an older one
   *  refuses a field it doesn't know, so it is sent only when this says so). */
  takes_follow_up_chosen?: boolean;
  lead: LeadRow;
  phone: string | null;
  email: string | null;
  owner_reason: string | null;
  next_action_note: string | null;
  fields: { label: string; value: string }[];
  source_fields: { label: string; value: string }[];
  phone_numbers?: string[];
  attribution?: Record<string, string>;
  events: LeadEvent[];
  can_edit: boolean;
  can_assign: boolean;
  /**
   * A seller may give this lead of theirs to a colleague, with a reason (the
   * workspace's "Sellers can reassign leads"); `reps` lists who. Absent on an
   * older server.
   */
  can_give?: boolean;
  reps: {
    person_id: string;
    name: string;
    open_leads: number;
    available: boolean;
    on_leave?: boolean;
    /** Their photo, once the server sends it; else their character (#33). */
    photo_url?: string | null;
  }[];
  call_mode: "simulated" | "phone";
  /** Only where people are asked before calling (permission/). */
  permit?: LeadPermit;
  /** Only where the owner switched "What do I say?" on (say/). */
  say?: { hold: boolean; price?: SpecialPrice };
  first_call_minutes?: number | null;
  /** The business's own stages a seller picks after a call (Lead stages). */
  stage_choices?: StageChoice[];
  /** Where the lead's last call says it got to, when further than its stage. */
  stage_suggestion?: StageSuggestion | null;
  /** Lead OS: where it may go now, for this person, and what each asks. */
  moves?: MoveOption[];
  /** The after-call answer this person saved a moment ago and may still undo. */
  undo_result?: { event_id: string; until: string } | null;
  /** A Won lead's newest deal amount, whole rupees (ph1-13). */
  won_amount?: number | null;
  /** The budget they said or the price quoted, as it stands; never revenue. */
  price?: LeadPrice | null;
  /** The server keeps a price (an older one refuses a field it doesn't know, so
   *  neither the question nor its answer is there without this). */
  takes_price?: boolean;
  /** What they want of the company's products, and the payment links made for
   *  them; there once the company has products or its own Razorpay. */
  sales?: LeadSales | null;
  /** What an open lead may bring, where one usual price does not say it. */
  worth?: LeadWorth | null;
  /** The server takes that, and money given back on a sale. */
  takes_worth?: boolean;
  /** Its scheduled meeting, if one is booked. */
  meeting?: MeetingView | null;
  /** Its open tasks, the next one first (work-memory engine). */
  tasks?: TaskView[];
  /** The outreach counter and guard for its main channel (v1.95). */
  outreach?: OutreachGuard | null;
  /**
   * The team's work hours, to read (v1.93.1): the after-call next try falls in
   * them. Null when none are set; absent on an older server.
   */
  work_hours?: WorkHours | null;
  /** Leads that may be this same person, the likeliest first; for whoever runs
   * the leads (duplicates.md). Absent on an older server. */
  duplicates?: DuplicateHint[];
  /** The lead this one was merged into, and whether this person may open it. */
  merged_into?: MergedLead | null;
};

export type DuplicateHint = {
  pair_id: string;
  other_lead_id: string;
  other_name: string;
  band: "certain" | "probable" | "possible";
  reasons: string[];
};

export type MergedLead = {
  lead_id: string;
  name: string;
  merged_at: string | null;
  can_open: boolean;
};

export type StageSuggestion = {
  step: string;
  label: string;
  kind: Stage;
  why: string;
  at: string;
};

export type StageChoice = {
  key: string;
  label: string;
  kind: Stage;
  meaning: string;
};

export type LeadPage = {
  older?: number;
  older_after_days?: number | "never";
  age_counts?: Record<string, number>;
  leads: LeadRow[];
  total: number;
  next_offset: number | null;
  /** Every stage's count for the same people and search (the stage tabs). */
  stage_counts?: Record<string, number>;
  /** With `worth=1`: in each open stage, the leads with an amount of their own
   *  and what those may bring together. Every other lead is a usual sale. */
  stage_worth?: Record<string, { leads: number; amount: number }>;
  /** Each of the owner's stages' count before the stage pick (a side's first page). */
  step_counts?: Record<string, number>;
  /** Leads per seller ("none": nobody's) for the same filters, without the seller picked. */
  owner_counts?: Record<string, number>;
  /** Each work view's count for the same filters (a side's first page): the tabs. */
  view_counts?: Partial<Record<WorkView, number>>;
};

export type RepView = {
  person_id: string;
  name: string;
  role: string;
  revision: number;
  available: boolean;
  /** The saved switch, independent of effective availability during leave. */
  taking_leads?: boolean | null;
  on_leave?: boolean;
  /** The seller's open-lead limit; null: no limit. */
  max_open: number | null;
  /** The organisation's default applies (the seller has no rules of their own yet). */
  default_cap?: boolean;
  /** Open leads beyond the limit (a manual assign or an import may go past it). */
  over_capacity?: number;
  languages: string[];
  areas: string[];
  interests: string[];
  open_leads: number;
  due_now: number;
  calls_today: number;
  connected_today: number;
  first_call_minutes?: number | null;
  /** The seller's phone as their app last reported it (UX study item 7). */
  phone?: PhoneHealth | null;
};

/** The team's work days and hours, India time (0 is Monday). */
export type WorkHours = {
  days: number[];
  start: string;
  end: string;
  pause_leads: boolean;
  inside: boolean;
  next_start: string | null;
  /** Breaks the team takes every work day (lunch); absent from an older server. */
  breaks?: { start: string; end: string }[];
  /** Holidays, whole days nobody works; absent from an older server. */
  days_off?: string[];
  /** The hours' clock ("Asia/Kolkata"); absent from an older server. */
  timezone?: string;
};

export type PhoneHealth = {
  reported_at: string;
  app_version: string | null;
  family: string | null;
  checks: Record<string, boolean>;
  done: number;
  total: number;
  call_log_on: boolean;
  /** When the phone's call history last reached Sales Xray. */
  synced_at: string | null;
};

export type Team = {
  reps: RepView[];
  settings: {
    revision: number;
    auto_reassign: boolean;
    reassign_minutes: number;
    default_country: string;
    work_hours?: WorkHours | null;
    /** The open-lead limit of sellers with no rules of their own; null: no limit. */
    default_max_open?: number | null;
    /** Lists show whole phone numbers. */
    show_full_phones?: boolean;
    /**
     * Only sellers who speak a lead's language get it; off, languages are a
     * preference. Absent where the server doesn't offer it yet.
     */
    strict_language?: boolean;
    /** Sellers can give their own leads to a colleague, with a reason. */
    sellers_reassign?: boolean;
  };
  by_stage: Record<string, number>;
  by_source: Record<string, number>;
  unassigned: number;
  waiting_first_call: number;
  first_call_minutes?: number | null;
};

export type ImportPreview = {
  file_name: string;
  headers: string[];
  rows: Record<string, string>[];
  total_rows: number;
  truncated: boolean;
  mapping: Record<string, string>;
  with_phone: number;
  repeats_in_file: number;
  /** Numbers in the file that are already leads: kept there, never added again. */
  known_leads?: number;
  /** The CRM whose export this is, when its headers say so ("Zoho CRM"). */
  detected?: string | null;
  /** Rows that make a lead with the columns matched. */
  importable?: number;
  /** Rows whose number can't be read and that have no email: skipped (teardown 5). */
  bad_numbers?: number;
  /** Old leads kept as history: the enquiry date ("received") and campaign columns. */
  history_mapping?: Record<string, string>;
  /** An Excel file's sheets, with their leads and columns, and the one read (I1-B). */
  sheets?: { name: string; rows: number; columns: number }[];
  sheet?: string | null;
  /** Headers matched by the workspace's earlier import, and headers it starts as not
   *  imported (remembered, or a Facebook lead form's ids) (lead import I2). */
  remembered?: string[];
  skip?: string[];
};

/** A file of old leads before it is brought in (history imports, 2 Nov 2026). */
export type HistoryCheck = {
  /** Each stage word in the file, how many rows say it, and its stage key (null: pick one). */
  stages: { word: string; rows: number; stage: string | null }[];
  ready: boolean;
  dates_read_as: "dmy" | "mdy" | "ymd" | null;
  undated: number;
  campaigns: { label: string; count: number }[];
};

/** A file of new leads before it is brought in (owner's import study, 16 Nov 2026): each
 *  stage word and the stage it becomes (null: none here, so it starts in
 *  `unmatched_stage` and the word stays on the lead), each owner name and the teammate it
 *  is, how many new leads keep an owner from the file, and what becomes of every column. */
export type FileCheck = {
  stages: {
    word: string;
    rows: number;
    stage: string | null;
    label?: string | null;
    /** Placed by the workspace's earlier import (I2). */
    remembered?: boolean;
  }[];
  unmatched_stage: string | null;
  owners: {
    name: string;
    rows: number;
    person_id: string | null;
    person_name: string | null;
    remembered?: boolean;
  }[];
  owned_new: number;
  columns: {
    header: string;
    fate: "matched" | "kept" | "empty" | "not_imported";
    field: string | null;
  }[];
  /** Every row's outcome, in order (lead import I3); none from an older server. */
  rows?: RowFate[];
};

/** What one of the file's rows becomes (lead import I3). */
export type RowFate = {
  row: number;
  outcome: "new" | "known" | "repeat" | "bad" | "blank";
  /** The lead already here (owners and admins only). */
  lead_id?: string | null;
  lead_name?: string | null;
  /** The earlier row a repeat repeats. */
  same_as?: number | null;
};

/** A row an import didn't use, by its index in the preview's rows, and why. */
export type ImportSkip = { row: number; reason: string };

/** What an import does with a row whose number is already a lead (teardown 5). */
export type Duplicates = "skip" | "fill" | "replace";

export type ImportResult = {
  created: number;
  repeats: number;
  skipped: number;
  assigned: number;
  waiting: number;
  /** Stage and owner columns: new leads given the stage or owner their row named. */
  staged?: number;
  owned?: number;
  /** What matched no stage or teammate (the first ten). */
  unmatched_stages?: string[];
  unmatched_owners?: string[];
  /** People the import took past their open-lead limit, said plainly. */
  warnings?: string[];
  /** Bulk upload: who got how many of the new leads, and their side. */
  given?: { person_id: string; name: string; leads: number }[];
  side?: "live" | "cold" | "history";
  /** Old leads: how many had no enquiry date the import could read. */
  undated?: number;
  dates_read_as?: "dmy" | "mdy" | "ymd" | null;
  /** Undo import (competitor teardown 22): owners and admins, until this time. */
  import_id?: string | null;
  undo_until?: string | null;
  /** Leads already here that Fill blanks or Replace changed. */
  updated?: number;
  /** Every row that made no lead and changed none, with why. */
  skipped_rows?: ImportSkip[];
};

/** Undo import: the untouched leads went; the worked ones stayed, each with why. */
export type ImportUndone = {
  removed: number;
  kept: { lead_id: string; name: string; why: string }[];
};

/** One recent import in Import history (the last 48 hours, owners and admins). */
export type ImportView = {
  import_id: string;
  file_name: string;
  at: string;
  by_name: string;
  leads: number;
  undone: boolean;
  undo_until: string | null;
};

/** Bulk upload's choices (stages-views-sources.md section 5): Inbound ("live") or Cold,
 *  the salespeople picked and how many each, and the stage new leads start in. */
export type ImportOptions = {
  side?: "live" | "cold" | "history";
  shares?: { person_id: string; count: number }[];
  step?: string;
  duplicates?: Duplicates;
  /** The stage key each of the file's stage words means (old leads; and I2's picks). */
  stages?: Record<string, string>;
  /** The teammate each of the file's unknown owner names is (I2). */
  owners?: Record<string, string>;
  /** Columns left out and columns kept on the lead on purpose: remembered (I2). */
  skipped?: string[];
  kept?: string[];
};

export type SourceView = {
  source_id: string;
  kind: "webhook" | "sheet" | "meta";
  label: string;
  active: boolean;
  received: number;
  last_received_at: string | null;
  endpoint: string | null;
  sheet_url: string | null;
  token: string | null;
  /** Why a connected sheet's new rows don't come in, in words. */
  problem?: string | null;
};

export type Sources = {
  sources: SourceView[];
  meta: "not_configured" | "ready";
};

export const NOT_CONNECTED_REASONS: { key: string; label: string }[] = [
  { key: "did_not_pick", label: "Did not pick" },
  { key: "busy", label: "Busy in another call" },
  { key: "disconnected", label: "Disconnected the call" },
  { key: "switched_off", label: "Switched off" },
  { key: "out_of_coverage", label: "Out of coverage / network issue" },
  { key: "not_connected", label: "Call could not be completed" },
  { key: "other", label: "Other reason" },
  { key: "invalid_number", label: "Invalid number" },
  { key: "incoming_not_available", label: "Incoming calls not available" },
  { key: "not_in_use", label: "Number not in use" },
];

export const CONNECTED_STAGES: {
  key: Stage;
  label: string;
  closes: boolean;
}[] = [
  { key: "follow_up", label: "Follow-up", closes: false },
  { key: "interested", label: "Interested", closes: false },
  { key: "won", label: "Won", closes: true },
  { key: "lost", label: "Lost", closes: true },
];

export const STAGE_FILTERS: { key: string; label: string }[] = [
  { key: "open", label: "Open" },
  { key: "new", label: "New" },
  { key: "not_connected", label: "Not connected" },
  { key: "follow_up", label: "Follow-up" },
  { key: "interested", label: "Interested" },
  { key: "won", label: "Won" },
  { key: "lost", label: "Lost" },
];

export const FIELD_LABELS: Record<string, string> = {
  name: "Name",
  phone: "Phone",
  email: "Email",
  company: "Company",
  city: "City",
  language: "Language",
  interest: "Interested in",
};

export class LeadsError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Not on the server yet, but kept on this phone and sent again (sync/write-queue.ts). */
    readonly kept = false,
    /** What the server said beside its words, for a screen that asks about it. */
    readonly more: unknown = null,
  ) {
    super(message);
    this.name = "LeadsError";
  }
}

const FALLBACK: Record<number, string> = {
  401: "Sign in to see your leads.",
  403: "Leads work inside an organisation workspace.",
  404: "That lead isn't on your desk any more.",
  409: "This lead changed. Check it and try again.",
  413: "That's too large to send.",
  422: "Check the details and try again.",
};

/**
 * Lead details read ahead (app speed, 23 Oct 2026): the leads a seller is
 * most likely to open next are read once the desk loads, so their sheet opens
 * on its details instead of an outline. An answer is kept AHEAD_MS for the
 * identity that read it and taken once; any write drops them all, so a sheet
 * never shows a lead as it was before a change.
 */
export const AHEAD_MS = 60_000;
const AHEAD_MOST = 12;
// A read ahead that failed: the opening reads for itself.
const FAILED = Symbol("failed");
const ahead = new Map<
  string,
  { at: number; p: Promise<unknown>; stop: AbortController }
>();
let aheadScope: string | null = null;

/** Nothing read ahead so far is shown; what is still on its way ends, so that
 *  no later read joins it. */
function dropAhead() {
  for (const { stop } of ahead.values()) stop.abort();
  ahead.clear();
}
/** Still as the lead is: not too old, and begun after the last change that
 *  arrived, also one that had waited on this phone and went by itself. */
const holds = (at: number) =>
  Date.now() - at <= AHEAD_MS && at > writesNow().savedAt;

/** Whose reads these are (person, session, workspace); a change drops them. */
export function setAheadScope(scope: string | null) {
  // Another person or workspace: nothing read for the last one is shared. The
  // first one of a page's life has no last one: its own first answers stay.
  if (scope !== aheadScope) {
    dropAhead();
    if (aheadScope !== null) forgetSharedReads();
  }
  aheadScope = scope;
}
// A switch on its way, landed or undone: they were the other workspace's.
onWorkspaceChange(() => {
  dropAhead();
  forgetSharedReads();
});

function readAhead(path: string) {
  if (!aheadScope) return;
  const known = ahead.get(path);
  if (known && holds(known.at)) return;
  known?.stop.abort();
  while (ahead.size >= AHEAD_MOST) {
    const oldest = ahead.keys().next().value;
    if (oldest === undefined) break;
    ahead.delete(oldest);
  }
  const stop = new AbortController();
  ahead.set(path, {
    at: Date.now(),
    p: request<unknown>(path, { signal: stop.signal }).catch(() => FAILED),
    stop,
  });
}

/** What was read ahead for this path, taken once, or null (none, or too old). */
function takeAhead<T>(path: string, signal?: AbortSignal): Promise<T> | null {
  const known = ahead.get(path);
  ahead.delete(path);
  if (!known) return null;
  if (!holds(known.at)) {
    known.stop.abort();
    return null;
  }
  // It is the opened lead's own read from here: closed on a stuck line, it ends,
  // so opening the lead again asks anew.
  signal?.addEventListener("abort", () => known.stop.abort(), { once: true });
  return known.p.then((value) => {
    if (signal?.aborted)
      throw new DOMException("The read was cancelled.", "AbortError");
    return value === FAILED ? request<T>(path, { signal }) : (value as T);
  });
}

const leadPath = (leadId: string) => `/leads/${encodeURIComponent(leadId)}`;
/** As a lead's page asks for it: the new layout asks for the older marks too. */
const openPath = (leadId: string, markOlder: boolean) =>
  leadPath(leadId) + (markOlder ? "?older_marks=1" : "");

function nextPath(skip?: string, pipeline?: string | null, fresh = false) {
  const query = new URLSearchParams();
  if (skip) query.set("skip", skip);
  if (fresh) query.set("fresh", "1");
  if (pipeline) query.set("pipeline", pipeline);
  const asked = query.toString();
  return asked ? `/next?${asked}` : "/next";
}

/** Start reading a lead's details now, for its sheet to take when it opens:
 *  with `markOlder` as readLead's, or the sheet asks a second time. */
export function readLeadAhead(leadId: string, markOlder = false) {
  readAhead(openPath(leadId, markOlder));
}

/** Start reading Start calling's first lead now, in the pipeline To call shows. */
export function readNextAhead(pipeline?: string | null, fresh = false) {
  readAhead(nextPath(undefined, pipeline, fresh));
}

/** A seller's entry that didn't arrive yet but waits on this phone. */
export const KEPT_MESSAGE =
  "Not sent yet: Sales XRay isn't answering. It's kept on this phone and goes as soon as it answers.";

/** The same, when the phone's storage refused it: it waits while the app runs. */
export const HELD_MESSAGE =
  "Not sent yet, and this phone couldn't store it. Keep Sales XRay open: it goes as soon as Sales XRay answers.";

const NO_ANSWER = "Sales XRay isn't answering. Try again.";

/** How long a read waits for Sales XRay to answer, then for its words. */
export const READ_WAIT_MS = 20_000;
/** A report over a whole period: a team with tens of thousands of calls a
 *  month needs half a minute. The server gives up just before (REPORT_SECONDS
 *  in http/bounded_session.py), so a try again never runs beside it. */
export const REPORT_WAIT_MS = 60_000;

/** One step of a read, or "isn't answering" once it has waited long enough. */
async function inTime<T>(
  step: Promise<T>,
  onLate: () => void,
  wait: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      step,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          onLate();
          reject(new LeadsError(NO_ANSWER, 0));
        }, wait);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** `fresh`: a look that must not take a read already on its way (native
 *  evidence just changed it). */
async function request<T>(
  path: string,
  init: RequestInit = {},
  fresh = false,
  wait = READ_WAIT_MS,
): Promise<T> {
  const write = (init.method ?? "GET").toUpperCase() !== "GET";
  // A write may change any lead: nothing read ahead or shared is shown after it.
  if (write) {
    dropAhead();
    forgetSharedReads();
  }
  const options: RequestInit = {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    ...init,
    headers: { accept: "application/json", ...(init.headers ?? {}) },
  };
  // A read ends when its caller leaves or when it has waited too long.
  const ending = new AbortController();
  const leave = () => ending.abort();
  if (!write) {
    if (init.signal?.aborted) leave();
    init.signal?.addEventListener("abort", leave, { once: true });
    options.signal = ending.signal;
  }
  const settle = () => init.signal?.removeEventListener("abort", leave);
  let response: Response;
  try {
    if (write) {
      // A seller's entry stays on this phone until the server has it, and
      // goes again by itself (owner's P0, 24 Oct 2026: nothing lost).
      // Nor is one read ahead while it was on its way.
      const sent = await sendWrite(`${API}${path}`, options).finally(dropAhead);
      if (sent.kind === "kept")
        throw new LeadsError(
          sent.onDevice ? KEPT_MESSAGE : HELD_MESSAGE,
          0,
          true,
        );
      response = sent.response;
    } else {
      // A read the Leads tab press already started (early-reads.ts) is
      // taken as it lands; anything else goes to the network.
      response = await inTime(
        earlyFetch(`${API}${path}`, options, !fresh),
        leave,
        wait,
      );
    }
  } catch (error) {
    settle();
    if (error instanceof LeadsError) throw error;
    if (error instanceof DOMException && error.name === "AbortError")
      throw error;
    throw new LeadsError(NO_ANSWER, 0);
  }
  const words = () => inTime(response.json() as Promise<unknown>, leave, wait);
  try {
    if (!response.ok) {
      let detail: string | undefined;
      let body: { detail?: unknown } | null = null;
      try {
        body = (await words()) as { detail?: unknown };
        if (typeof body.detail === "string") detail = body.detail;
      } catch {
        /* no body */
      }
      throw new LeadsError(
        detail ??
          FALLBACK[response.status] ??
          "Something went wrong. Try again.",
        response.status,
        false,
        body,
      );
    }
    // Names with capitals on every screen (owner, 22 Oct); stored as typed.
    return withDisplayNames((await words()) as T, PEOPLE);
  } finally {
    settle();
  }
}

/** Lead and person names in Lead Desk answers (not stages, sources or files). */
const PEOPLE: ReadonlySet<string> = new Set([
  "name",
  "owner_name",
  "actor_name",
  "previous_owner_name",
  // Duplicates: the lead kept, the lead merged into it, the lead it may be.
  "kept_name",
  "merged_name",
  "other_name",
]);

function json(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

export const commandId = () => crypto.randomUUID();

/** The same request and body helpers for the pipeline client (Lead OS). */
export { request as deskRequest, json as deskJson };

/** Overdue, then call now, then later today: the due-now list in sections. */
export function deskSections(
  all: LeadRow[],
  /** Leads already listed under Call back: not again here. */
  callBack: readonly LeadRow[] = [],
): {
  key: "overdue" | "now" | "later";
  title: string;
  rows: LeadRow[];
}[] {
  const listed = new Set(callBack.map((row) => row.lead_id));
  const queue = all.filter((row) => !listed.has(row.lead_id));
  const overdue = queue.filter((row) => row.overdue);
  const now = queue.filter(
    (row) =>
      !row.overdue && row.why_kind !== "later" && row.why_kind !== "open",
  );
  const later = queue.filter(
    (row) =>
      !row.overdue && (row.why_kind === "later" || row.why_kind === "open"),
  );
  return [
    { key: "overdue" as const, title: "Overdue", rows: overdue },
    { key: "now" as const, title: "Call now", rows: now },
    { key: "later" as const, title: "Later today", rows: later },
  ].filter((section) => section.rows.length);
}

/**
 * The leads a seller is most likely to open next, in the desk's order: those
 * waiting for a call back, then overdue, then due now (never Later today).
 */
export function likelyNext(
  desk: Pick<Desk, "queue" | "call_back">,
  count = 3,
): string[] {
  const callBack = desk.call_back ?? [];
  const ids = [
    ...callBack,
    ...deskSections(desk.queue, callBack)
      .filter((section) => section.key !== "later")
      .flatMap((section) => section.rows),
  ].map((row) => row.lead_id);
  return [...new Set(ids)].slice(0, count);
}

function isDesk(value: unknown): value is Desk {
  const desk = value as Desk;
  return (
    !!desk &&
    Array.isArray(desk.queue) &&
    typeof desk.me?.person_id === "string" &&
    typeof desk.counts?.open === "number" &&
    typeof desk.numbers?.calls === "number"
  );
}

/** My day; with a pipeline, its leads only (Start calling one pipeline at a time). */
export async function readDesk(
  signal?: AbortSignal,
  pipeline?: string | null,
  fresh = false,
): Promise<Desk> {
  const query = new URLSearchParams();
  if (pipeline) query.set("pipeline", pipeline);
  if (fresh) query.set("fresh", "1");
  const words = query.toString();
  const desk = await request<unknown>(words ? `?${words}` : "", { signal });
  if (!isDesk(desk))
    throw new LeadsError("Your leads didn't load. Try again.", 0);
  return desk;
}

export function readNext(
  skip?: string,
  signal?: AbortSignal,
  pipeline?: string | null,
  fresh = false,
) {
  const path = nextPath(skip, pipeline, fresh);
  return (
    takeAhead<LeadDetail | null>(path, signal) ??
    request<LeadDetail | null>(path, { signal })
  );
}

/** The list's sort and filters, answered by the server over every lead, not one
 *  page (owner, 24 Oct 2026: "filters and sorting both on mobile as well as PC"). */
export type ListSort = "next_action" | "last_contact" | "name" | "created";
export type ListDue = "late" | "today" | "week" | "none";
export type ListSince = "today" | "week" | "month" | "never" | "no_reply";
/** "history": old leads brought in as history, which no other list shows (2 Nov 2026). */
export type ListMade =
  | "today"
  | "yesterday"
  | "week"
  | "month"
  | "this_month"
  | "last_month"
  | "history";
/** Inbound Leads or Cold Leads (Dipak's Home + Leads handoff, 31 Oct 2026). */
export type LeadSide = "inbound" | "cold";
/** A work view, not a stage: To Call, Follow-ups or All Leads. */
export type WorkView = "to_call" | "follow_ups" | "interested" | "all";
/** Follow-ups due today, overdue or upcoming. */
export type FollowUpWhen = "today" | "overdue" | "upcoming";
export type ListMoved = "interested" | "meetings" | "held" | "won";

export type ListMore = {
  fresh?: "1";
  /** "Interested in", as matching reads it (SX-AFTERCALL, 19 Dec 2026). */
  interest?: string | null;
  catalogue?: string | null;
  campaign?: string | null;
  ad_set?: string | null;
  ad?: string | null;
  form?: string | null;
  page?: string | null;
  import_batch?: string | null;
  /** "all": both sides in one list, as Home's team numbers open it. */
  side?: LeadSide | "all" | null;
  view?: WorkView | null;
  /** One of the organisation's stages (its key). */
  step?: string | null;
  when?: FollowUpWhen | null;
  source?: string | null;
  due?: ListDue | null;
  contact?: ListSince | null;
  created?: ListMade | null;
  /** A range of days by when each lead came in, both days in ("2026-11-02"). */
  since?: string | null;
  until?: string | null;
  /** The leads that reached a stage between two days, both in, as Growth's
   *  numbers count them; by whoever moved them. */
  moved?: ListMoved | null;
  moved_from?: string | null;
  moved_to?: string | null;
  /** What they said to a phone call, and to WhatsApp (permission/). */
  call_permit?: PermitState | "yes_not_called" | null;
  whatsapp_permit?: PermitState | null;
  /** Without test leads, as Home's money card counts. */
  test?: "none" | null;
  sort?: ListSort | null;
  order?: "asc" | "desc" | null;
  /** The leads carrying one of the workspace's tags (its id). */
  tag?: string | null;
};

/** The address parameters of the list's sort and filters, in a fixed order. */
export function moreParams(
  more: ListMore | null | undefined,
): [string, string][] {
  if (!more) return [];
  return (
    [
      ["side", more.side],
      ["fresh", more.fresh ? "1" : null],
      ["view", more.view],
      ["step", more.step],
      ["when", more.when],
      ["source", more.source],
      ...[
        "interest",
        "catalogue",
        "campaign",
        "ad_set",
        "ad",
        "form",
        "page",
        "import_batch",
      ].map((key) => [key, more[key as keyof ListMore]]),
      ["due", more.due],
      ["contact", more.contact],
      ["created", more.created],
      ["since", more.since],
      ["until", more.until],
      ["moved", more.moved],
      ["moved_from", more.moved ? more.moved_from : null],
      ["moved_to", more.moved ? more.moved_to : null],
      ["call_permit", more.call_permit],
      ["whatsapp_permit", more.whatsapp_permit],
      ["test", more.test],
      ["tag", more.tag],
      ["sort", more.sort],
      ["order", more.sort ? more.order : null],
    ] as [string, string | null | undefined][]
  ).filter((pair): pair is [string, string] => !!pair[1]);
}

export function readLeads(
  {
    scope,
    stage,
    search,
    offset = 0,
    test = false,
    owner,
    pipeline,
    more,
  }: {
    scope: "mine" | "team" | "unassigned";
    stage?: string | null;
    search?: string;
    offset?: number;
    /** Test and sample leads only, in every stage. */
    test?: boolean;
    /** One seller's leads (team scope, owners and admins): their profile. */
    owner?: string;
    /** One pipeline's leads; none: every pipeline's. */
    pipeline?: string | null;
    /** Sort and filters over the whole list. */
    more?: ListMore | null;
  },
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({ scope });
  // All Leads (view=all) is every lead on both sides; the side still counts To
  // Call and Follow-ups (owner, 2 Nov 2026).
  // The server lists both sides when none is named.
  for (const [key, value] of moreParams(more))
    if (key !== "side" || value !== "all") params.set(key, value);
  if (owner) params.set("owner", owner);
  if (pipeline) params.set("pipeline", pipeline);
  if (stage) params.set("stage", stage);
  if (search?.trim()) params.set("search", search.trim().slice(0, 80));
  if (offset) params.set("offset", String(offset));
  if (test) params.set("test", "only");
  return request<LeadPage>(`/leads?${params}`, { signal });
}

/** Leads that came in each day (India's days), for owners and managers. */
export type LeadsPerDay = {
  days: { day: string; count: number }[];
  total: number;
};

export function readLeadsPerDay(
  since: string,
  until: string,
  side?: LeadSide | null,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({ since, until });
  if (side) params.set("side", side);
  return request<LeadsPerDay>(`/leads/per-day?${params}`, { signal });
}

/** Each side's numbers: every Inbound lead and the Cold leads imported tell
 *  whether someone has both lead types. */
export type SideNumbers = {
  older?: number;
  /** Only with a list beside Sales that this person may open. */
  lists?: ListCount[];
  inbound: { leads: number; new: number; to_call: number; follow_ups: number };
  cold: { imported: number; unworked: number; attempted: number };
  /** The person's unread "<name> is your lead now" lines here, as the bell
   *  lists them: raised as Leads draws (shell/update-notices). */
  bell_lines?: unknown[];
};

/** Both sides' numbers for the seller's own leads, or the team's. */
export function readSides(
  scope: "mine" | "team",
  signal?: AbortSignal,
  fresh = false,
) {
  return request<SideNumbers>(
    `/sides?scope=${scope}${fresh ? "&fresh=1" : ""}`,
    { signal },
  );
}

/** My work: what the seller did, today, yesterday or this week. */
export type WorkDay = "today" | "yesterday" | "week" | "recent";
/** One whole month, "2026-10". */
export type CallsMonth = `${number}-${number}`;
export const isCallsMonth = (day: string | null): day is CallsMonth =>
  !!day && /^20\d{2}-(0[1-9]|1[0-2])$/.test(day);
export type ActivityItem = {
  event_id: string;
  lead_id: string;
  lead_name: string;
  stage_label: string | null;
  event: LeadEvent;
  /** The lead's side: Calls filters one side's calls by it. */
  side?: "inbound" | "cold" | null;
  /**
   * A call's report (after-call spec, 11 Dec 2026), as the server sends it:
   * `{id, state, eta_s}`; null on a call not connected and on other lines.
   * Read with readCallReady (calls/ready-state.ts).
   */
  report?: {
    id: string | null;
    state: string;
    eta_s?: number | null;
  } | null;
};
export type ActivityPage = {
  items: ActivityItem[];
  next_before: string | null;
  counts: Record<string, number>;
  today_counts?: Record<string, number>;
  week_counts?: Record<string, number>;
  last_active_at?: string | null;
  last_call_at?: string | null;
  timezone?: string;
};

/** Shared activity feed, filtered by actor on the server before counting. */
export function readPersonWork(
  person: string,
  before: string | null = null,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({ day: "recent", person });
  if (before) params.set("before", before);
  return request<ActivityPage>(`/activity?${params}`, { signal });
}

export function readActivity(
  day: WorkDay,
  before: string | null = null,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({ day });
  if (before) params.set("before", before);
  return request<ActivityPage>(`/activity?${params}`, { signal });
}

/** One day's calls alone, as Home counts them (Calls opened from a number,
 *  owner, 2 Nov 2026): the viewer's own, a seller's, or the team's. A month,
 *  "2026-10", has the calls its Growth counts, or those that connected. */
export function readDayCalls(
  day: WorkDay | CallsMonth,
  who: { person: string | null; team: boolean; connected?: boolean },
  before: string | null = null,
  signal?: AbortSignal,
) {
  const month = isCallsMonth(day);
  const params = new URLSearchParams(
    month ? { of: day, kind: "call" } : { day, kind: "call" },
  );
  if (month && who.connected) params.set("outcome", "connected");
  if (who.person) params.set("person", who.person);
  else if (who.team) params.set("team", "1");
  if (before) params.set("before", before);
  return request<ActivityPage>(`/activity?${params}`, { signal });
}

/* ---------- Tasks (work-memory engine, docs/product/lead-desk/work-memory-engine.md) ---------- */

export type TaskKind =
  | "call_back"
  | "whatsapp"
  | "email"
  | "send_file"
  | "meeting"
  | "other";
export type TaskBucket = "overdue" | "today" | "upcoming";
export type TaskSnoozeChoice = "15m" | "1h" | "evening" | "tomorrow" | "week";

export type TaskView = {
  task_id: string;
  lead_id: string;
  lead_name: string;
  kind: TaskKind;
  title: string;
  note: string | null;
  starts_at: string;
  ends_at: string | null;
  location: string | null;
  status: "open" | "done" | "cancelled";
  done_at: string | null;
  original_due_at: string;
  snoozes: number;
  rollovers: number;
  source: string;
  revision: number;
  owner_person_id: string | null;
  /** Whose task it is, by name (owner bugs 218-219). */
  owner_name?: string | null;
  /** Who wrote it, and their name when that is somebody else than its owner. */
  created_by_person_id?: string | null;
  created_by_name?: string | null;
  /** Open and a minute past its due. */
  overdue: boolean;
  bucket: TaskBucket | null;
};

/** A task in Tasks: on a lead, or of your own with no lead (migration 0147,
 *  owner order 30 Oct 2026: "optional linked lead"). */
export type ListedTask = Omit<TaskView, "lead_id" | "lead_name"> & {
  lead_id: string | null;
  lead_name: string | null;
};

export type TaskList = {
  tasks: ListedTask[];
  counts: Partial<Record<TaskBucket, number>>;
};

export type NewTask = {
  kind: TaskKind;
  starts_at: string;
  ends_at?: string | null;
  location?: string | null;
  note?: string | null;
  /** In the seller's words; without them the server names it by its kind. */
  title?: string | null;
  /** How early the phone reminds; 0 is at its time (lead_desk/task_push.py). */
  remind_before_minutes?: number | null;
};

/** A seller's open tasks in one bucket, earliest first, with every bucket's count. */
export function readTasks(view: TaskBucket, signal?: AbortSignal) {
  return request<TaskList>(`/tasks?view=${view}`, { signal });
}

function newTask(
  task: NewTask & { owner_person_id?: string },
  command: string,
) {
  const body = Object.fromEntries(
    Object.entries(task).filter(([, value]) => value !== "" && value != null),
  );
  return json("POST", {
    command_id: command,
    client_at: new Date().toISOString(),
    ...body,
  });
}

export function addTask(leadId: string, task: NewTask, command = commandId()) {
  return request<TaskView>(
    `/leads/${encodeURIComponent(leadId)}/tasks`,
    newTask(task, command),
  );
}

/** A task of your own, on no lead: on your list, and it reminds you. */
export function addOwnTask(task: NewTask, command = commandId()) {
  return request<ListedTask>("/tasks", newTask(task, command));
}

/** A task a manager gives a seller, on no lead: on the seller's list. */
export function giveTask(
  personId: string,
  task: NewTask,
  command = commandId(),
) {
  return request<ListedTask>(
    "/tasks",
    newTask({ ...task, owner_person_id: personId }, command),
  );
}

/** Notes: what people wrote on your leads, newest first; with words, what says
 *  them (v0.89). A note on its own and the remark saved with a call's outcome. */
export function readNotes(
  q: string | null = null,
  before: string | null = null,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams();
  if (q?.trim()) params.set("q", q.trim().slice(0, 80));
  if (before) params.set("before", before);
  const query = params.toString();
  return request<ActivityPage>(`/notes${query ? `?${query}` : ""}`, {
    signal,
  });
}

export type SearchResult = {
  leads: LeadRow[];
  notes: ActivityItem[];
  tasks: TaskView[];
};

/** A few words (two letters at least) across leads, notes and open tasks. */
export function searchDesk(q: string, signal?: AbortSignal, markOlder = false) {
  const params = new URLSearchParams({ q: q.trim().slice(0, 80) });
  if (markOlder) params.set("older_marks", "1");
  return request<SearchResult>(`/search?${params}`, { signal });
}

/** Done, undo or cancel, on the revision this device saw. */
export function taskAction(
  task: Pick<TaskView, "task_id" | "revision">,
  action: "done" | "undo" | "cancel",
  command = commandId(),
) {
  return request<TaskView>(
    `/tasks/${encodeURIComponent(task.task_id)}/${action}`,
    json("POST", {
      command_id: command,
      expected_revision: task.revision,
      client_at: new Date().toISOString(),
    }),
  );
}

export function snoozeTask(
  task: Pick<TaskView, "task_id" | "revision">,
  choice: TaskSnoozeChoice,
  command = commandId(),
) {
  return request<TaskView>(
    `/tasks/${encodeURIComponent(task.task_id)}/snooze`,
    json("POST", {
      command_id: command,
      expected_revision: task.revision,
      client_at: new Date().toISOString(),
      choice,
    }),
  );
}

/** At most this many leads go in one delete. */
export const DELETE_LIMIT = 500;

export type LeadsDeleted = {
  deleted: number;
  lead_ids: string[];
  /** Asked for but not here any more (deleted already). */
  not_found: number;
};

/**
 * Delete leads for good (owners and admins, after a confirm). Keep one command
 * id per confirm: a retry after a dropped connection never deletes twice.
 */
export function deleteLeads(leadIds: string[], command = commandId()) {
  return request<LeadsDeleted>(
    "/leads/delete",
    json("POST", { command_id: command, lead_ids: leadIds }),
  );
}

/** At most this many leads go in one bulk change (ids or "all N matching"). */
export const BULK_JOB_LIMIT = 2000;

export type BulkJobAction =
  | "assign"
  | "stage"
  | "pipeline"
  | ShelfAction
  | "tag"
  | "untag"
  | "list_move"
  | "list_purpose";

/** A Leads list as `GET /leads` names it, frozen when the bulk change arrives. */
export type LeadFilter = {
  fresh?: boolean;
  interest?: string | null;
  catalogue?: string | null;
  campaign?: string | null;
  ad_set?: string | null;
  ad?: string | null;
  form?: string | null;
  page?: string | null;
  import_batch?: string | null;
  scope?: "mine" | "team" | "unassigned";
  side?: "inbound" | "cold" | null;
  view?: WorkView | null;
  stage?: string | null;
  step?: string | null;
  search?: string | null;
  owner?: string | null;
  pipeline?: string | null;
  source?: string | null;
  due?: "late" | "today" | "week" | "none" | null;
  contact?: ListSince | null;
  created?:
    | "today"
    | "yesterday"
    | "week"
    | "month"
    | "this_month"
    | "last_month"
    | "history"
    | null;
  when?: "today" | "overdue" | "upcoming" | null;
  since?: string | null;
  until?: string | null;
  moved?: ListMoved | null;
  moved_from?: string | null;
  moved_to?: string | null;
  call_permit?: PermitState | "yes_not_called" | null;
  whatsapp_permit?: PermitState | null;
  test?: boolean;
  no_test?: boolean;
  older?: boolean;
  duplicates?: boolean;
  shelf?: "archived" | "bin" | null;
  tag?: string | null;
};

export type BulkJobRequest = {
  /** The leads by id, or `filter` ("Select all 522"); never both. */
  lead_ids?: string[];
  filter?: LeadFilter;
  /** The count the screen showed: refused (409) when the list changed since. */
  expected_total?: number;
  action: BulkJobAction;
  person_id?: string | null;
  step?: string | null;
  pipeline?: string | null;
  outcome_reason?: string | null;
  reason_note?: string | null;
  next_action_at?: string | null;
  /** tag and untag: the workspace's tags (1-10). */
  tag_ids?: string[];
};

export type BulkJob = {
  job_id: string;
  action: BulkJobAction;
  selection: "ids" | "filter";
  selected: number;
  changed: number;
  unchanged: number;
  not_found: number;
  failed: { reason: string; count: number }[];
  /** The leads that changed, in the order asked. */
  lead_ids: string[];
  words: string;
  by_person_id: string | null;
  at: string;
  undo_until: string;
  undoable: boolean;
  undone_at: string | null;
  /** Leads given out by a rule that were all one seller's: whose they were. */
  from_person_id?: string | null;
};

export type BulkUndone = { job_id: string; restored: number; skipped: number };

/**
 * One bulk change on a frozen selection (owners, admins and managers; the
 * Bin: owners and admins). Keep one command id per confirm: a retry returns
 * the same job. Undo it with `undoBulkJob` for 30 minutes.
 */
export function runBulkJob(change: BulkJobRequest, command = commandId()) {
  return request<BulkJob>(
    "/leads/bulk-jobs",
    json("POST", { command_id: command, ...change }),
  );
}

/** Put a bulk change back: leads changed since stay as they are. */
export function undoBulkJob(jobId: string) {
  return request<BulkUndone>(
    `/leads/bulk-jobs/${encodeURIComponent(jobId)}/undo`,
    json("POST", {}),
  );
}

/* ---------- Moving people between lists (lead_desk/list_moves.py) ---------- */

/** One of today's stages: how many people it holds and where they go. */
export type StageRow = {
  key: string;
  from_pipeline: string;
  from_step: string;
  label: string;
  count: number;
  to: string;
  /** The stages of the new list they may go to. */
  choices: string[];
  /** They were written to and have not answered. */
  no_reply?: boolean;
};

export type ListStage = { key: string; label: string; kind: string };

/** Somebody who has people in a list they could not open. */
export type OwnerWithout = { person_id: string; name: string; leads: number };

export type ListMove = {
  lead_ids?: string[];
  filter?: LeadFilter;
  to: string;
  /** A stage row's key and the stage picked for it. */
  places?: Record<string, string>;
  unarchive?: boolean;
};

export type ListMovePreview = {
  to: string;
  to_name: string;
  total: number;
  move: number;
  already: number;
  leaving: number;
  joining: number;
  won: number;
  amount: number;
  archived: number;
  test: number;
  owners_without_access: OwnerWithout[];
  stages: StageRow[];
  targets: ListStage[];
};

/** What a move would do. Nothing changes. */
export function previewListMove(move: ListMove) {
  return request<ListMovePreview>("/lists/move/preview", json("POST", move));
}

/** Move them; the answer can be undone for 48 hours (`undoBulkJob`). */
export function moveToList(
  move: ListMove & {
    expected_total?: number;
    confirm_amount?: number;
    let_owners_open?: boolean;
  },
  command = commandId(),
) {
  return request<BulkJob>(
    "/lists/move",
    json("POST", { command_id: command, ...move }),
  );
}

/** Whether somebody outside Sales asks the price or to buy. */
export function readAsksToBuy(leadId: string, signal?: AbortSignal) {
  return request<{ asks_to_buy: boolean; why: string | null }>(
    `/lists/leads/${encodeURIComponent(leadId)}`,
    { signal },
  );
}

/* ---------- Tags (migration 0165, lead_desk/tags.py; v1.94) ---------- */

/** The app's tints a tag may wear (tag-chips.module.css maps each to a token). */
export type TagColour =
  | "mint"
  | "sky"
  | "amber"
  | "rose"
  | "violet"
  | "slate"
  | "lime"
  | "orange";

/** A tag as a lead's row and page carry it. */
export type TagChip = { tag_id: string; name: string; colour: TagColour };

/** A workspace tag; `leads`: how many leads on the desk carry it (that I see). */
export type TagView = TagChip & {
  position: number;
  revision: number;
  leads: number;
  can_change: boolean;
};

/** The workspace's tags in order. */
export function readTags(signal?: AbortSignal) {
  return request<{ tags: TagView[] }>("/tags", { signal });
}

/** Make a tag (anyone); a name already here is that tag. */
export function createTag(
  name: string,
  colour?: TagColour,
  command = commandId(),
  starter?: { pack: string; version: number },
) {
  return request<TagView>(
    "/tags",
    json("POST", {
      command_id: command,
      name: name.trim().slice(0, 32),
      ...(starter
        ? { starter_pack: starter.pack, starter_version: starter.version }
        : {}),
      ...(colour ? { colour } : {}),
    }),
  );
}

/** Rename, recolour or move a tag (owners, admins and managers). */
export function editTag(
  tagId: string,
  change: { expected_revision: number; name?: string; colour?: TagColour },
) {
  return request<TagView>(
    `/tags/${encodeURIComponent(tagId)}`,
    json("PUT", change),
  );
}

/** Delete a tag: it leaves every lead (owners, admins and managers). */
export function deleteTag(tagId: string, expectedRevision: number) {
  return request<{ tags: TagView[] }>(
    `/tags/${encodeURIComponent(tagId)}/delete`,
    json("POST", { expected_revision: expectedRevision }),
  );
}

/** Add or take off tags on one lead (anyone who may change it); `create`
 *  makes tags by name on the way. */
export function changeLeadTags(
  leadId: string,
  change: { add?: string[]; remove?: string[]; create?: string[] },
  command = commandId(),
) {
  return request<{
    lead_id: string;
    tags: TagChip[];
    added: number;
    removed: number;
  }>(
    `/leads/${encodeURIComponent(leadId)}/tags`,
    json("POST", {
      command_id: command,
      add: change.add ?? [],
      remove: change.remove ?? [],
      new: change.create ?? [],
    }),
  );
}

/** The workspace's recent bulk changes, newest first (the action history). */
export function readBulkJobs(signal?: AbortSignal) {
  return request<{ jobs: BulkJob[] }>("/leads/bulk-jobs", { signal });
}

/** One seller's leads given out to others since yesterday, newest first. */
export function readGivenFrom(personId: string, signal?: AbortSignal) {
  return request<{ jobs: BulkJob[] }>(
    `/leads/bulk-jobs?given_from=${encodeURIComponent(personId)}&limit=5`,
    { signal },
  );
}

/** Open leads on one side, late, due today, untouched 7 days, per desk stage. */
export type LoadCounts = {
  open: number;
  late: number;
  due_today: number;
  untouched_7d: number;
  by_stage: Record<string, number>;
};

export type SellerLoad = {
  person_id: string;
  name: string;
  /** Their role here; null: holds leads but no longer works them. */
  role: string | null;
  takes_new_leads: boolean;
  /** Open-lead limit (Inbound); null: no limit. */
  max_open: number | null;
  load: LoadCounts;
};

/** Sellers plus `unassigned` add up to `totals`. */
export type SellerLoads = {
  side: "inbound" | "cold";
  generated_at: string;
  sellers: SellerLoad[];
  unassigned: LoadCounts;
  totals: LoadCounts;
};

/** Each seller's load (owners, admins, managers, viewers): the assign sheet. */
export function readSellerLoads(
  side: "inbound" | "cold" = "inbound",
  signal?: AbortSignal,
) {
  return request<SellerLoads>(`/team/load?side=${side}`, { signal });
}

export type ServerView = {
  view_id: string;
  name: string;
  visibility: "me" | "team";
  owner_person_id: string;
  mine: boolean;
  can_change: boolean;
  filter: LeadFilter;
  display: Record<string, unknown>;
  position: number;
  revision: number;
  /** Its number for me, when asked for; null when my role can't open it. */
  count: number | null;
  created_at: string;
  updated_at: string;
};

/** Saved views on the server: the team's, then mine. */
export function readServerViews(counts = false, signal?: AbortSignal) {
  return request<{ views: ServerView[] }>(
    counts ? "/views?counts=true" : "/views",
    { signal },
  );
}

/** Save a view: only me, or the team (owners, admins and managers). */
export function saveServerView(
  view: {
    name: string;
    visibility?: "me" | "team";
    filter: LeadFilter;
    display?: Record<string, unknown>;
  },
  command = commandId(),
) {
  return request<ServerView>(
    "/views",
    json("POST", { command_id: command, ...view }),
  );
}

/** Change a view (only what is sent changes); a stale revision is refused (409). */
export function editServerView(
  viewId: string,
  change: {
    expected_revision: number;
    name?: string;
    visibility?: "me" | "team";
    filter?: LeadFilter;
    display?: Record<string, unknown>;
    position?: number;
  },
) {
  return request<ServerView>(
    `/views/${encodeURIComponent(viewId)}`,
    json("PUT", change),
  );
}

export function deleteServerView(viewId: string, expectedRevision: number) {
  return request<{ views: ServerView[] }>(
    `/views/${encodeURIComponent(viewId)}/delete`,
    json("POST", { expected_revision: expectedRevision }),
  );
}

/** At most this many leads go in one archive, Bin or restore. */
export const SHELF_LIMIT = 2000;

export type ShelfAction = "archive" | "bin" | "restore_archive" | "restore_bin";

export type LeadsShelved = {
  action: ShelfAction;
  /** The leads that moved, in the order asked. */
  changed: number;
  lead_ids: string[];
  /** Already where they were asked to go. */
  unchanged: number;
  /** Not here, or not yours. */
  not_found: number;
};

/**
 * Archive leads (owners, admins and managers): off every list and count,
 * found by search and the Archived list (`/leads?shelf=archived`).
 */
export function archiveLeads(leadIds: string[], command = commandId()) {
  return request<LeadsShelved>(
    "/leads/archive",
    json("POST", { command_id: command, lead_ids: leadIds }),
  );
}

/** Delete to the Bin (owners and admins): restorable for 30 days. */
export function binLeads(leadIds: string[], command = commandId()) {
  return request<LeadsShelved>(
    "/leads/bin",
    json("POST", { command_id: command, lead_ids: leadIds }),
  );
}

/** Bring leads back from Archived or from the Bin (the Bin: owners and admins). */
export function restoreLeads(
  leadIds: string[],
  from: "archive" | "bin",
  command = commandId(),
) {
  return request<LeadsShelved>(
    "/leads/restore",
    json("POST", { command_id: command, lead_ids: leadIds, from }),
  );
}

/** Delete leads in the Bin for good now (owners and admins). */
export function purgeLeads(leadIds: string[], command = commandId()) {
  return request<LeadsDeleted>(
    "/leads/purge",
    json("POST", { command_id: command, lead_ids: leadIds }),
  );
}

export function readLead(
  leadId: string,
  signal?: AbortSignal,
  fresh = false,
  markOlder = false,
) {
  const path = openPath(leadId, markOlder);
  if (fresh) ahead.delete(path);
  // Read ahead: taken as it lands (or read now, if that read failed).
  return (
    (!fresh ? takeAhead<LeadDetail>(path, signal) : null) ??
    request<LeadDetail>(path, { signal }, fresh)
  );
}

export type NewLead = {
  catalogue?: string;
  phone_numbers?: string[];
  source: "manual" | "referral";
  name: string;
  phone?: string;
  email?: string;
  company?: string;
  city?: string;
  language?: string;
  interest?: string;
  referred_by?: string;
  note?: string;
  assign: "rules" | "me" | "person";
  person_id?: string;
  /** A pipeline picked by hand; none: the one that takes added leads. */
  pipeline?: string;
  /** Inbound ("live", the default) or Cold Leads (section 5). */
  side?: "live" | "cold";
};

/** Whether a number is already a lead (Add lead asks while it is typed). */
export type LeadMatch = {
  found: boolean;
  /** Only for a manager, or the lead's own owner. */
  lead_id?: string | null;
  name?: string | null;
  stage_label?: string | null;
  owner_name?: string | null;
  yours?: boolean;
};

export function matchLead(phone: string, signal?: AbortSignal) {
  return request<LeadMatch>(
    `/leads/match?${new URLSearchParams({ phone: phone.slice(0, 40) })}`,
    { signal },
  );
}

export function addLead(lead: NewLead, command = commandId()) {
  const body = Object.fromEntries(
    Object.entries(lead).filter(([, value]) => value !== "" && value != null),
  );
  return request<LeadDetail>(
    "/leads",
    json("POST", { command_id: command, ...body }),
  );
}

export type LeadFields = {
  phone_numbers?: string[];
  name?: string;
  phone?: string;
  email?: string;
  company?: string;
  city?: string;
  language?: string;
  interest?: string;
};

/** Correct a lead's details: only the fields sent change; "" clears one. */
export function editLead(
  lead: Pick<LeadRow, "lead_id" | "revision">,
  fields: LeadFields,
  command = commandId(),
) {
  return request<LeadDetail>(
    `/leads/${encodeURIComponent(lead.lead_id)}`,
    json("PATCH", {
      command_id: command,
      expected_revision: lead.revision,
      ...fields,
    }),
  );
}

export function addNote(
  leadId: string,
  note: string,
  command = commandId(),
  followUpAt?: string,
) {
  return request<LeadDetail>(
    `/leads/${encodeURIComponent(leadId)}/notes`,
    json("POST", {
      command_id: command,
      note,
      ...(followUpAt ? { follow_up_at: followUpAt } : {}),
    }),
  );
}

/** Add, correct or take off the price that came up with a lead. */
export function savePrice(
  leadId: string,
  price: { said: PriceAnswer | "removed"; amount?: number; words?: string },
  command = commandId(),
) {
  return request<LeadDetail>(
    `/leads/${encodeURIComponent(leadId)}/price`,
    json("POST", { command_id: command, ...price }),
  );
}

/** Say what an open lead may bring, or how many it wants; neither: take it off. */
export function saveWorth(
  leadId: string,
  worth: { amount?: number; pieces?: number },
  command = commandId(),
) {
  return request<LeadDetail>(
    `/leads/${encodeURIComponent(leadId)}/worth`,
    json("POST", { command_id: command, ...worth }),
  );
}

/** A refund that Razorpay told of already. */
export type CameBack = {
  refund_id: string;
  amount: number;
  at: string | null;
};

/** The refunds a 409 asks about: is what was written another one? */
export function cameBack(error: unknown): CameBack[] {
  const more = error instanceof LeadsError ? error.more : null;
  const found = (more as { came_back?: unknown } | null)?.came_back;
  return Array.isArray(found) ? (found as CameBack[]) : [];
}

/** All that came in goes back while a part of the sale is still to pay; rupees. */
export type RestOpen = { came_in: number; still_to_pay: number };
export type SaleRest = "off" | "still_due";

/** What a 409 asks about: is the sale off, or do they still pay the rest? */
export function restOpen(error: unknown): RestOpen | null {
  const more = error instanceof LeadsError ? error.more : null;
  return (more as { rest_open?: RestOpen } | null)?.rest_open ?? null;
}

/** Write down money given back on a Won lead; without an amount, all of it.
 *  `anotherThan`: the refunds it was asked about, when it is none of them;
 *  `rest`: what a person said of the part that is still to pay. */
export function saveRefund(
  leadId: string,
  amount: number | undefined,
  command = commandId(),
  anotherThan: readonly string[] = [],
  rest?: SaleRest,
) {
  return request<LeadDetail>(
    `/leads/${encodeURIComponent(leadId)}/refund`,
    json("POST", {
      command_id: command,
      ...(amount ? { amount } : {}),
      ...(anotherThan.length ? { another_than: anotherThan } : {}),
      ...(rest ? { rest } : {}),
    }),
  );
}

export type Disposition = {
  connected: boolean;
  reason?: string;
  stage?: Stage;
  /** One of the business's own stages (Lead stages); its kind goes as `stage`. */
  step?: string;
  follow_up_at?: string;
  /** False: the time the question opened with, left as it stood, so a day the
   *  customer named on the call may set the next call instead. */
  follow_up_chosen?: boolean;
  remark?: string;
  deal_value?: string;
  /** Why an open lead is still open (Open Leads: Discussion Incomplete, Call Later),
   *  or why it was lost or is junk. */
  outcome_reason?: string;
  /** The words for an "Other" reason. */
  reason_note?: string;
  /** What the person wants ("Interested in"); left out, it stays. */
  interest?: string;
  /** Did a price come up in the call (price-talk.ts)? Left out: not answered. */
  price?: { said: PriceAnswer; amount?: number; words?: string };
  /** The meeting the call booked (Meeting Scheduled asks when and how). */
  meeting?: {
    starts_at: string;
    mode: string;
    link?: string;
    location?: string;
  };
};

/** A move the lists and To call follow at once (lead-moves.ts). */
function moved(detail: LeadDetail) {
  if (detail?.lead) noteLeadMoved(detail.lead);
  return detail;
}

export function dispose(
  lead: Pick<LeadRow, "lead_id" | "revision">,
  disposition: Disposition,
  command = commandId(),
) {
  const body = Object.fromEntries(
    Object.entries(disposition).filter(
      ([, value]) => value !== "" && value != null,
    ),
  );
  return request<LeadDetail>(
    `/leads/${encodeURIComponent(lead.lead_id)}/dispose`,
    json("POST", {
      command_id: command,
      expected_revision: lead.revision,
      ...body,
    }),
  ).then(moved);
}

/** Undo the lead's latest after-call answer (its seller, within 5 minutes): the
 *  server puts back the stage and next call, or says why it can't. */
export function undoResult(
  lead: Pick<LeadRow, "lead_id" | "revision">,
  eventId: string,
  command = commandId(),
) {
  return request<LeadDetail>(
    `/leads/${encodeURIComponent(lead.lead_id)}/results/${encodeURIComponent(eventId)}/undo`,
    json("POST", { command_id: command, expected_revision: lead.revision }),
  ).then(moved);
}

/** Where a move put a lead, in the move's own answer. */
export type MadeMove = {
  revision: number;
  stage: string;
  step: string;
  stepLabel: string;
  stageAt: string | null;
};

/** A moved lead that can't be read again yet: its new stage from the move's own
 *  answer, which the lists and To call follow at once too. */
export function leadAfterMove(lead: LeadRow, made: MadeMove): LeadRow {
  const now: LeadRow = {
    ...lead,
    revision: made.revision,
    stage: made.stage as Stage,
    step: made.step,
    stage_label: made.stepLabel,
    stage_at: made.stageAt,
  };
  noteLeadMoved(now);
  return now;
}

/** Move a lead to one of the business's stages without a call (Lead stages).
 *  `detail` is null when it is moved but can't be read again yet. */
export async function moveToStage(
  lead: LeadRow,
  step: string,
  command = commandId(),
): Promise<{ lead: LeadRow; detail: LeadDetail | null }> {
  const made = await request<MadeMove>(
    `/leads/${encodeURIComponent(lead.lead_id)}/stage`,
    json("POST", {
      commandId: command,
      expectedRevision: lead.revision,
      step,
    }),
  );
  const detail = await readLead(lead.lead_id).then(moved, () => null);
  return { lead: detail?.lead ?? leadAfterMove(lead, made), detail };
}

/** The lead a call's report belongs to, when this person may open it; else
 *  null (the Report's Apply chips, competitor teardown 24). */
export function readCallLead(submissionId: string, signal?: AbortSignal) {
  return request<LeadDetail | null>(
    `/calls/${encodeURIComponent(submissionId)}/lead`,
    { signal },
  );
}

/** Book the next call without a call (long-press on the list). */
export function setFollowUp(
  lead: Pick<LeadRow, "lead_id" | "revision">,
  at: Date,
  command = commandId(),
) {
  return request<LeadDetail>(
    `/leads/${encodeURIComponent(lead.lead_id)}/follow-up`,
    json("POST", {
      command_id: command,
      expected_revision: lead.revision,
      at: at.toISOString(),
    }),
  );
}

export type Channel = "whatsapp" | "sms";

/** Notes on the lead that a ready message went out; only its template is kept. */
export function logMessage(
  leadId: string,
  message: { channel: Channel; template: string | null; edited: boolean },
  command = commandId(),
) {
  return request<LeadDetail>(
    `/leads/${encodeURIComponent(leadId)}/messages`,
    json("POST", { command_id: command, ...message }),
  );
}

/* ---------- Outreach (v1.95, owner 22 Nov 2026: "every message we send is
   tracked, so we never feel spammy"; docs/product/lead-desk/lead-management-api.md §6) ---------- */

export type OutreachChannel =
  | "whatsapp"
  | "sms"
  | "email"
  | "call"
  | "messenger"
  | "instagram"
  | "in_person"
  | "other";

/** The guard for one lead and channel: the counter line, and whether a send may go. */
export type OutreachGuard = {
  lead_id?: string;
  channel: OutreachChannel;
  mode?: string;
  verdict: "ok" | "warn" | "block";
  reasons: { code: string; words: string; level: "show" | "warn" | "block" }[];
  /** The counter line, ready to show ("Last touched 2 days ago · 3 touches this week"). */
  words: string;
  last_touch_at?: string | null;
  counts?: {
    today: number;
    week: number;
    unanswered: number;
    calls_week: number;
  };
  next_ok_at?: string | null;
  quiet_until?: string | null;
  opted_out?: boolean;
  in_reply_window?: boolean;
  override?: { possible: boolean; who?: string | null } | null;
  /** A manager's unused send-anyway passes this guard once. */
  override_id?: string | null;
};

/** One message, call, file or quote we sent a lead (a history line's `touch`). */
export type TouchView = {
  call?: {
    outcome: "connected" | "not_connected" | "unknown";
    confirmation?: string | null;
    duration_seconds?: number | null;
    ring_seconds?: number | null;
  } | null;
  touch_id: string;
  lead_id?: string;
  channel: OutreachChannel;
  content_kind?: string | null;
  initiated?: "outreach" | "reply";
  sender_type: "person" | "automation";
  by_name: string | null;
  sender_label: string | null;
  automation: string | null;
  via: string | null;
  summary: string | null;
  template_name?: string | null;
  attachment?: { kind: string; name: string; bytes?: number | null } | null;
  status: string;
  /** Why a WhatsApp message didn't go, in plain words. */
  error?: string | null;
  status_at?: string | null;
  sent_at: string;
  counted: boolean;
  verdict?: string | null;
  after_block?: boolean;
  override_by_name?: string | null;
  override_reason?: string | null;
  replied_at: string | null;
  event_id?: string | null;
};

export type OverrideReason =
  | "lead_asked"
  | "time_sensitive"
  | "wrong_count"
  | "other";

/** The guard for one channel (the lead page carries its main one). */
export function readOutreach(
  leadId: string,
  channel?: OutreachChannel,
  signal?: AbortSignal,
) {
  const query = channel ? `?channel=${encodeURIComponent(channel)}` : "";
  return request<OutreachGuard>(
    `/leads/${encodeURIComponent(leadId)}/outreach${query}`,
    { signal },
  );
}

/** The lead's touches, newest first, a page at a time. */
export function readTouches(leadId: string, cursor?: string | null) {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  return request<{ touches: TouchView[]; next_cursor: string | null }>(
    `/leads/${encodeURIComponent(leadId)}/touches${query}`,
  );
}

/** Notes a touch the app can't see go out (an email opened in the mail app). */
export function logTouch(
  leadId: string,
  touch: {
    channel: OutreachChannel;
    via: "manual" | "app_link";
    content_kind?: string;
    summary?: string;
  },
  command = commandId(),
) {
  return request<{ touch: TouchView; outreach: OutreachGuard }>(
    `/leads/${encodeURIComponent(leadId)}/touches`,
    json("POST", { command_id: command, ...touch }),
  );
}

/** A manager's one-time "send anyway" (30 minutes, one touch). */
export function grantOverride(
  leadId: string,
  body: {
    channel: OutreachChannel;
    reason_key: OverrideReason;
    reason_text?: string;
  },
  command = commandId(),
) {
  return request<{ override_id: string; expires_at: string }>(
    `/leads/${encodeURIComponent(leadId)}/overrides`,
    json("POST", { command_id: command, ...body }),
  );
}

/** A send the outreach limits held (409 "Held by the outreach limits: …"). */
export function heldByLimits(error: unknown): boolean {
  return (
    error instanceof LeadsError &&
    error.status === 409 &&
    /outreach limits/i.test(error.message)
  );
}

export { readBadge } from "./badge-client";

export type PushConfig = {
  enabled: boolean;
  project_id?: string | null;
  app_id?: string | null;
  api_key?: string | null;
  sender_id?: string | null;
  /** Alerts in the iPhone app are on here (iphone-alerts.ts). */
  iphone?: boolean;
};

export async function readPushConfig(): Promise<PushConfig | null> {
  try {
    return await request<PushConfig>("/push");
  } catch {
    return null;
  }
}

type PhonePlatform = "android" | "ios";

export function registerDevice(
  token: string,
  appVersion?: string,
  platform: PhonePlatform = "android",
) {
  return request<{ registered: boolean }>(
    "/devices",
    json("POST", { token, platform, app_version: appVersion }),
  );
}

export function forgetDevice(
  token: string,
  platform: PhonePlatform = "android",
) {
  return request<{ registered: boolean }>(
    "/devices/forget",
    json("POST", { token, platform }),
  );
}

export type BulkAction = "assign" | "stage" | "pipeline";
export type BulkDone = { done: number; skipped: number; words: string };

/** Many leads at once (owners and admins): give, re-stage or move them. */
export function bulkLeads(
  body: {
    action: BulkAction;
    lead_ids: string[];
    person_id?: string | null;
    step?: string;
    pipeline?: string;
  },
  command = commandId(),
) {
  return request<BulkDone>(
    "/leads/bulk",
    json("POST", { command_id: command, ...body }),
  );
}

/** The organisation's approved WhatsApp templates; none when WhatsApp isn't set up. */
export async function readApprovedTemplates(
  signal?: AbortSignal,
): Promise<{ templates: WaTemplate[]; business?: string | null }> {
  // Read as sent: a template's name is Meta's id ("welcome_lead"), not a person's.
  const response = await fetch(`${API}/whatsapp/status`, {
    credentials: "same-origin",
    cache: "no-store",
    signal,
    headers: { accept: "application/json" },
  });
  // A server that doesn't answer is no "none approved".
  if (response.status >= 500) throw new LeadsError(NO_ANSWER, response.status);
  if (!response.ok) return { templates: [] };
  const status = (await response.json()) as {
    numbers?: { id: string }[];
    templates?: WaTemplate[];
    business?: string | null;
  };
  // A send to many goes from the first number: only what its account has.
  const [number] = status.numbers ?? [];
  return {
    templates: !number
      ? []
      : (status.templates ?? []).filter(
          (item) =>
            item.status === "APPROVED" &&
            (!item.numberIds?.length || item.numberIds.includes(number.id)),
        ),
    business: status.business,
  };
}

export type BulkWhatsApp = {
  ready: number;
  skipped: { reason: string; words: string; count: number }[];
  sent: number;
  failed: number;
  /** Ready at the check, held when their turn came. */
  held?: number;
  /** Nobody knows yet whether these left. */
  unsure?: number;
  /** The template as a lead reads it ({name} stays as written). */
  text: string;
  limit: number;
  /** By our own estimate; none from an older API. */
  cost?: WaCost | null;
};

/**
 * One approved template to many leads (owners and admins). Without `confirm` it only
 * says who would get it and what it costs; a send must quote the count that check showed.
 * A check may name a send that broke off (`commandId`): who has theirs costs nothing more.
 */
export function bulkWhatsApp(
  body: {
    leadIds: string[];
    template: string;
    language: string;
    values: string[];
    mediaId?: string;
    commandId?: string;
  },
  send: { commandId: string; confirm: number } | null = null,
) {
  return request<BulkWhatsApp>(
    send ? "/leads/bulk-whatsapp" : "/leads/bulk-whatsapp/preview",
    json("POST", send ? { ...body, ...send } : body),
  );
}

/** Move a lead to another of the organisation's pipelines (owners and admins). */
export function movePipeline(
  lead: Pick<LeadRow, "lead_id" | "revision">,
  pipeline: string,
  command = commandId(),
) {
  return request<LeadDetail>(
    `/leads/${encodeURIComponent(lead.lead_id)}/pipeline`,
    json("POST", {
      command_id: command,
      expected_revision: lead.revision,
      pipeline,
    }),
  );
}

/** Why a lead moves to someone else: a seller must say, owners and admins may. */
export type ReassignReason =
  | "escalation"
  | "importance"
  | "wrong_person"
  | "other";
export const REASSIGN_REASONS: readonly {
  key: ReassignReason;
  label: string;
}[] = [
  { key: "escalation", label: "Escalation" },
  { key: "importance", label: "Important lead" },
  { key: "wrong_person", label: "Wrong person for it" },
  { key: "other", label: "Other" },
];

export function reassign(
  lead: Pick<LeadRow, "lead_id" | "revision">,
  personId: string | null,
  command = commandId(),
  why?: { reason: ReassignReason; note?: string },
) {
  return request<LeadDetail>(
    `/leads/${encodeURIComponent(lead.lead_id)}/assign`,
    json("POST", {
      command_id: command,
      expected_revision: lead.revision,
      person_id: personId,
      ...(why ? { reason: why.reason, note: why.note ?? null } : {}),
    }),
  );
}

/** The seller's own "Taking new leads" switch. */
/** Me on the desk: whether new leads come to me (the account sheet's switch). */
export function readMe(signal?: AbortSignal) {
  return request<Desk["me"]>("/me", { signal });
}

export function setTaking(taking: boolean) {
  return request<Desk["me"]>("/me/taking", json("PUT", { taking }));
}

/** The phone app's setup checklist, for the seller's manager on Team (UX study item 7). */
export function reportPhone(report: {
  device_id: string;
  app_version?: string;
  family?: string;
  /** Android's model, so Team names each of a seller's phones (ph1-55). */
  model?: string;
  checks: Record<string, boolean>;
}) {
  return request<PhoneHealth>("/me/phone", json("POST", report));
}

export function readTeam(signal?: AbortSignal) {
  return request<Team>("/team", { signal });
}

/** One period's sales outcomes (Home, owners and admins). */
export type Outcomes = {
  calls: number;
  connected: number;
  /** Different leads called at least once. */
  leads_called: number;
  /** Different leads moved to an interested or a won stage. */
  interested: number;
  won: number;
  new_leads: number;
  first_call_minutes: number | null;
};

export type SellerOutcome = {
  person_id: string;
  name: string;
  calls: number;
  connected: number;
  interested: number;
  won: number;
  open_leads: number;
  late: number;
};

/** One India-time day of the period, counted as the period is (Home's small bars). */
export type DayOutcome = {
  day: string;
  calls: number;
  connected: number;
  interested: number;
  won: number;
  new_leads: number;
};

export type Performance = {
  days: number;
  start: string;
  end: string;
  current: Outcomes;
  previous: Outcomes;
  sellers: SellerOutcome[];
  pipeline: Record<string, number>;
  /** The same open leads by stage, per pipeline (by the pipeline's key). */
  pipelines?: Record<string, Record<string, number>>;
  /** Each day of the period, oldest first (owner Home v3, 28 Oct 2026). */
  daily?: DayOutcome[];
};

export type Period = 1 | 7 | 30;

/** How sales went today, or over 7 or 30 days, beside the period before. */
export function readPerformance(
  days: Period,
  signal?: AbortSignal,
  /** One month from end to end, or so far while it runs ("2026-10"). */
  of?: string | null,
) {
  return request<Performance>(
    `/reports/performance?${of ? `of=${of}` : `days=${days}`}`,
    { signal },
    false,
    REPORT_WAIT_MS,
  );
}

export function saveRep(
  rep: Pick<RepView, "person_id" | "revision">,
  rules: {
    available: boolean;
    /** null: no limit. */
    max_open: number | null;
    languages: string[];
    areas: string[];
    interests: string[];
  },
) {
  return request<Team>(
    `/team/${encodeURIComponent(rep.person_id)}`,
    json("PUT", { expected_revision: rep.revision, ...rules }),
  );
}

export function saveSettings(
  revision: number,
  settings: {
    auto_reassign: boolean;
    reassign_minutes: number;
    /** Sent: the default open-lead limit (null: no limit). Left out: kept. */
    default_max_open?: number | null;
    /** Sent: whether lists show whole phone numbers. Left out: kept. */
    show_full_phones?: boolean;
    /** Sent: whether languages are strict. Left out: kept. */
    strict_language?: boolean;
    /** Sent: whether sellers may give their leads away. Left out: kept. */
    sellers_reassign?: boolean;
  },
) {
  return request<Team>(
    "/settings",
    json("PUT", { expected_revision: revision, ...settings }),
  );
}

/** Sets the team's work hours; no days clears them. */
export function saveWorkHours(
  revision: number,
  hours: {
    days: number[];
    start: string;
    end: string;
    pause_leads: boolean;
    breaks?: { start: string; end: string }[];
    /** Left out: the holidays stay as they are. */
    days_off?: string[];
  },
) {
  return request<Team>(
    "/work-hours",
    json("PUT", { expected_revision: revision, ...hours }),
  );
}

export type CallReport = {
  start: string;
  end: string;
  sellers: {
    person_id: string;
    name: string;
    days: {
      day: string;
      calls: number;
      connected: number;
      talk_seconds: number;
      missed: number;
      /** "Called by mistake": never among `calls`. */
      mistakes?: number;
    }[];
    calls: number;
    connected: number;
    talk_seconds: number;
    missed: number;
    mistakes?: number;
  }[];
};

/** Undo a change an AI app made: a note stops showing, an open task is cancelled. */
export function undoAppChange(changeId: string) {
  return request<{ status: string }>(
    `/ai-changes/${encodeURIComponent(changeId)}/undo`,
    json("POST", {}),
  );
}

/** Hides a call the seller's phone logged from everyone else, or shows it again. */
export function setCallPrivacy(
  eventId: string,
  hidden: boolean,
  command = commandId(),
) {
  return request<LeadDetail>(
    `/calls/${encodeURIComponent(eventId)}/private`,
    json("POST", { command_id: command, private: hidden }),
  );
}

/** "Didn't call": the seller's own Call-button dial was never placed (they backed out of
 *  the dialler), so it leaves every count, list and Finish line (Redmi QA, 13 Nov 2026:
 *  on a phone without call history it counted as Attempted). Nothing is deleted. */
export function markDialNotPlaced(eventId: string, command = commandId()) {
  return request<LeadDetail>(
    `/calls/${encodeURIComponent(eventId)}/private`,
    json("POST", { command_id: command, private: true, reason: "not_placed" }),
  );
}

/** "Didn't call" taken back (its Undo): the newest marking wins, so the dial
 *  counts, lists and waits for its answer again (Redmi QA, 13 Nov 2026). */
export function undoDialNotPlaced(eventId: string, command = commandId()) {
  return request<LeadDetail>(
    `/calls/${encodeURIComponent(eventId)}/private`,
    json("POST", { command_id: command, private: false, reason: "not_placed" }),
  );
}

// The last call this phone sent to its lead's history, while it is on its way.
let callOnItsWay: Promise<void> = Promise.resolve();

/** "Called by mistake" (owner and Dipak, 19 Dec 2026): the call just placed was an
 *  accident. It leaves the tries and counts; the lead stays as it was, and the line
 *  stays on its history. The server finds the call, or logs it first. */
export async function markCallMistake(
  leadId: string,
  call: { startedMs: number; appCallId?: string } | null,
  command = commandId(),
) {
  // A call with no phone id is known by its time: it is logged before it is marked,
  // or the same call would be there twice.
  if (!call?.appCallId) await callOnItsWay;
  return request<LeadDetail>(
    `/leads/${encodeURIComponent(leadId)}/calls/mistake`,
    json("POST", {
      command_id: command,
      ...(call ? { started_at: new Date(call.startedMs).toISOString() } : {}),
      ...(call?.appCallId ? { app_call_id: call.appCallId } : {}),
    }),
  );
}

/** Its Undo: the call counts, and waits for its answer, again. */
export function undoCallMistake(eventId: string, command = commandId()) {
  return request<LeadDetail>(
    `/calls/${encodeURIComponent(eventId)}/private`,
    json("POST", { command_id: command, private: false, reason: "mistake" }),
  );
}

/** Calls by seller by day, India time (managers). */
export function readCallReport(
  start: string,
  end: string,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({ start, end });
  return request<CallReport>(`/reports/calls?${query}`, { signal });
}

export function runSweep() {
  return request<{ moved: number }>("/sweep", { method: "POST" });
}

export async function previewImport(file: File, sheet?: string) {
  return request<ImportPreview>("/imports/preview", {
    method: "POST",
    headers: {
      "content-type": file.type || "application/octet-stream",
      "x-file-name": file.name.replace(/[^\w .()-]+/g, "").slice(0, 200),
      // An Excel file's sheet, by name (lead import I1-B).
      ...(sheet ? { "x-sheet": encodeURIComponent(sheet.slice(0, 100)) } : {}),
    },
    body: file,
  });
}

export function commitImport(
  preview: ImportPreview,
  mapping: Record<string, string>,
  assign: "rules" | "me" | "people" | "none",
  command = commandId(),
  pipeline: string | null = null,
  options: ImportOptions = {},
) {
  return request<ImportResult>(
    "/imports",
    json("POST", {
      command_id: command,
      file_name: preview.file_name,
      mapping,
      rows: preview.rows,
      assign,
      ...(pipeline ? { pipeline } : {}),
      ...(preview.detected ? { source_name: preview.detected } : {}),
      ...options,
    }),
  );
}

/** A file of old leads before it is brought in: its stage words and their stages, how its
 *  dates read and its campaigns. Writes nothing. */
export function checkHistory(
  preview: ImportPreview,
  mapping: Record<string, string>,
  stages: Record<string, string>,
  pipeline: string | null = null,
  signal?: AbortSignal,
) {
  return request<HistoryCheck>("/imports/history-check", {
    ...json("POST", {
      command_id: commandId(),
      file_name: preview.file_name,
      mapping,
      rows: preview.rows,
      side: "history",
      stages,
      ...(pipeline ? { pipeline } : {}),
    }),
    signal,
  });
}

/** A file of new leads before it is brought in: stages, owners and columns. Writes
 *  nothing. */
export function checkFile(
  preview: ImportPreview,
  mapping: Record<string, string>,
  side: "live" | "cold",
  step: string,
  pipeline: string | null = null,
  signal?: AbortSignal,
  picks: {
    stages?: Record<string, string>;
    owners?: Record<string, string>;
  } = {},
) {
  return request<FileCheck>("/imports/check", {
    ...json("POST", {
      command_id: commandId(),
      file_name: preview.file_name,
      mapping,
      rows: preview.rows,
      headers: preview.headers,
      side,
      ...(step ? { step } : {}),
      ...(pipeline ? { pipeline } : {}),
      ...(picks.stages && Object.keys(picks.stages).length
        ? { stages: picks.stages }
        : {}),
      ...(picks.owners && Object.keys(picks.owners).length
        ? { owners: picks.owners }
        : {}),
    }),
    signal,
  });
}

/** Import history: the last 48 hours' imports (empty for anyone but owners and admins). */
export async function readImports(signal?: AbortSignal) {
  const page = await request<{ imports: ImportView[] }>("/imports", { signal });
  return page.imports;
}

/** Undo import: its leads nobody worked go; the rest stay, each with why. */
export function undoImport(importId: string, command = commandId()) {
  return request<ImportUndone>(
    `/imports/${encodeURIComponent(importId)}/undo`,
    json("POST", { command_id: command }),
  );
}

export function readSources(signal?: AbortSignal) {
  return request<Sources>("/sources", { signal });
}

export function addSource(source: {
  kind: "webhook" | "sheet";
  label: string;
  sheet_url?: string;
}) {
  return request<SourceView>("/sources", json("POST", source));
}

export function rotateSource(sourceId: string) {
  return request<SourceView>(
    `/sources/${encodeURIComponent(sourceId)}/rotate`,
    { method: "POST" },
  );
}

export function setSourceActive(sourceId: string, active: boolean) {
  return request<SourceView>(
    `/sources/${encodeURIComponent(sourceId)}/active`,
    json("POST", { active }),
  );
}

export function syncSource(sourceId: string) {
  return request<ImportResult>(
    `/sources/${encodeURIComponent(sourceId)}/sync`,
    { method: "POST" },
  );
}

export function seedTestLeads(count: number, command = commandId()) {
  return request<ImportResult>(
    "/sandbox/seed",
    json("POST", { command_id: command, count }),
  );
}

/* ---------- display helpers (pure, tested) ---------- */

export function minutesLabel(seconds: number): string {
  if (seconds < 60) return seconds ? `${seconds}s` : "0m";
  const minutes = Math.round(seconds / 60);
  return minutes < 60
    ? `${minutes}m`
    : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** A wait in words: "45 min", "22 h 38 min", "2 d 4 h" (Redmi sweep, 24 Oct 2026:
 *  "1358 min" read as a number, not a time). */
export function waitWords(minutes: number): string {
  // Short, so a half-width tile keeps it on one line: "22h 38m" (owner, 25 Oct 2026).
  const total = Math.max(0, Math.round(minutes));
  if (total < 60) return `${total}m`;
  const hours = Math.floor(total / 60);
  if (hours < 24) {
    const rest = total % 60;
    return rest ? `${hours}h ${rest}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const left = hours % 24;
  return left ? `${days}d ${left}h` : `${days}d`;
}

export function ago(iso: string, now: Date = new Date()): string {
  const seconds = Math.max(
    0,
    Math.round((now.getTime() - new Date(iso).getTime()) / 1000),
  );
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/** The same where a line has little room: "12 d ago". */
export function agoShort(iso: string, now: Date = new Date()): string {
  return ago(iso, now).replace(/ days? ago$/, " d ago");
}

export function when(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  // One time format, "3:16 pm", whatever the phone's locale (L1 R4; Leads
  // part 04 check: "was due 3:16" read as morning or afternoon alike).
  const time = at
    .toLocaleTimeString("en-IN", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    })
    // "3:16 am" stays whole when a line wraps.
    .replace(/\s(am|pm)$/i, "\u00a0$1");
  const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (sameDay(at, now)) return `today ${time}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (sameDay(at, tomorrow)) return `tomorrow ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(at, yesterday)) return `yesterday ${time}`;
  // Day first on every phone, as the server draws it ("18 Dec").
  return `${at.toLocaleDateString("en-IN", { day: "numeric", month: "short" })} ${time}`;
}

/** NeoDove's quick follow-up chips: One hour, Tomorrow (same time), Next week. */
export function quickFollowUp(
  choice: "hour" | "tomorrow" | "week",
  now: Date = new Date(),
): Date {
  const at = new Date(now);
  if (choice === "hour") at.setHours(at.getHours() + 1);
  else if (choice === "tomorrow") at.setDate(at.getDate() + 1);
  else at.setDate(at.getDate() + 7);
  at.setSeconds(0, 0);
  return at;
}

export type CallTime = "hour" | "evening" | "morning" | "week" | "someday";

/**
 * When to call again, as a human time: this evening, tomorrow at 10, next
 * week at 10, or "In 2 weeks" (the old Someday, Privyr's, UX study item 9):
 * two weeks out at 11, moved off a Sunday, so a "not now" lead still has a
 * date it says (competitor teardown 11: no follow-up without a date).
 */
export function nextCallTime(choice: CallTime, now: Date = new Date()): Date {
  const at = new Date(now);
  at.setSeconds(0, 0);
  if (choice === "hour") {
    at.setHours(at.getHours() + 1);
    return at;
  }
  if (choice === "someday") {
    at.setDate(at.getDate() + 14);
    if (at.getDay() === 0) at.setDate(at.getDate() + 1);
    at.setHours(11, 0, 0, 0);
    return at;
  }
  if (choice === "evening") {
    const six = new Date(at);
    six.setHours(18, 0, 0, 0);
    if (six.getTime() - now.getTime() >= 60 * 60 * 1000) return six;
    at.setHours(at.getHours() + 2);
    return at;
  }
  at.setDate(at.getDate() + (choice === "morning" ? 1 : 7));
  at.setHours(10, 0, 0, 0);
  return at;
}

export type PickedContact = { name: string; phone: string; email?: string };

type ContactsManager = {
  select: (
    properties: string[],
    options?: { multiple?: boolean },
  ) => Promise<{ name?: string[]; tel?: string[]; email?: string[] }[]>;
};

/** The phone's contact picker (Android Chrome and the Sales Xray app). */
export function contactsSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    "contacts" in navigator &&
    typeof window !== "undefined" &&
    "ContactsManager" in window
  );
}

export async function pickContacts(): Promise<PickedContact[]> {
  const manager = (navigator as Navigator & { contacts?: ContactsManager })
    .contacts;
  if (!manager) return [];
  const picked = await manager.select(["name", "tel", "email"], {
    multiple: true,
  });
  return picked
    .map((person) => ({
      name: (person.name?.[0] ?? "").trim(),
      phone: (person.tel?.[0] ?? "").trim(),
      email: person.email?.[0]?.trim() || undefined,
    }))
    .filter((person) => person.name || person.phone);
}

/** Name, phone and email from pasted text: a WhatsApp message or contact card. */
export type SharedLead = {
  name: string;
  phone: string;
  email: string;
  note: string;
};

/**
 * A lead handed over in the link, as the Sales Xray Chrome extension opens
 * /leads#add=lead&name=…&phone=…&email=…&note=…. The details sit after "#",
 * so browsers never send them to a server. They only fill the Add lead form;
 * nothing is saved until the person taps Add lead.
 */
export function sharedLead(params: {
  get: (name: string) => string | null;
}): SharedLead | null {
  if (params.get("add") !== "lead") return null;
  const take = (name: string, max: number) =>
    (params.get(name) ?? "").trim().slice(0, max);
  const lead = {
    name: take("name", 200),
    phone: take("phone", 40),
    email: take("email", 254),
    note: take("note", 1000),
  };
  return lead.name || lead.phone || lead.email || lead.note ? lead : null;
}

/** /leads#add=lead with no details: open the empty Add lead form. */
export function asksForBlankLead(hash: string): boolean {
  const params = hashWords(hash);
  return params.get("add") === "lead" && sharedLead(params) === null;
}

const BLANK_LEAD_KEY = "sales-xray:add-first-lead";

/**
 * Ask Leads to open the empty Add lead form after a full page load, and where to
 * go. Not "#add=lead": the router keeps the address a page was loaded with, so
 * the form came back on every later visit to Leads.
 */
export function askForBlankLead(): string {
  try {
    window.sessionStorage.setItem(BLANK_LEAD_KEY, "1");
    return "/leads";
  } catch {
    return "/leads#add=lead";
  }
}

/** True once, when the page before this one asked for the empty form. */
export function takeBlankLeadAsk(): boolean {
  try {
    const asked = window.sessionStorage.getItem(BLANK_LEAD_KEY) !== null;
    if (asked) window.sessionStorage.removeItem(BLANK_LEAD_KEY);
    return asked;
  } catch {
    return false;
  }
}

export function parseContactText(text: string): {
  name?: string;
  phone?: string;
  email?: string;
} {
  const email = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.exec(text)?.[0];
  const rest = email ? text.replace(email, " ") : text;
  const digits = /\+?\d[\d\s().-]{7,}\d/.exec(rest)?.[0];
  const phone = digits ? digits.replace(/[^\d+]/g, "") : undefined;
  const name = text
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*(name|naam|contact)\s*[:\-]\s*/i, "")
        .replace(/^[~*\s]+|[*\s]+$/g, ""),
    )
    .find(
      (line) =>
        line.length > 1 &&
        line.length <= 80 &&
        /[A-Za-z\u0900-\u097F]/.test(line) &&
        !line.includes("@") &&
        !/\d{5,}/.test(line.replace(/\s/g, "")),
    );
  return {
    name: name || undefined,
    phone: phone && phone.replace(/\D/g, "").length >= 8 ? phone : undefined,
    email,
  };
}

export const SAMPLE_CSV = [
  "Name,Phone,Email,City,Interested in",
  "Asha Patil,98765 43210,asha@example.com,Pune,Solar rooftop",
  "Ravi Kumar,+91 91234 56780,,Mumbai,Home loan",
].join("\n");

/** A phone number as people read it: "+91 98765 43210" for any Indian number
 *  of ten digits (ph2-22: "+91 00000 19999", never a run of digits). */
export function displayPhone(phone: string): string {
  const india = /^\+91(\d{5})(\d{5})$/.exec(phone);
  if (india) return `+91 ${india[1]} ${india[2]}`;
  // India's toll-free and shared-cost numbers as people read them: 1800 889 9999.
  const service = /^\+91(1\d{3})(\d{3})(\d{3,4})$/.exec(phone);
  return service ? `${service[1]} ${service[2]} ${service[3]}` : phone;
}

/** The number a call dials: India's toll-free and shared-cost numbers (1800,
 *  1860) as they are dialled at home, without +91 (Redmi QA, 10 Nov 2026). */
export function dialPhone(phone: string | null | undefined): string {
  if (!phone) return "";
  const service = /^\+91(1\d{9,10})$/.exec(phone);
  return service ? service[1] : phone;
}

/** A WhatsApp chat with this number (digits only, country code included). */
export function whatsappHref(phone: string, text?: string): string {
  const chat = `https://wa.me/${phone.replace(/[^0-9]/g, "")}`;
  return text ? `${chat}?text=${encodeURIComponent(text)}` : chat;
}

/** The phone's own Messages app with the text ready. */
export function smsHref(phone: string, text: string): string {
  return `sms:${phone.replace(/[^0-9+]/g, "")}?body=${encodeURIComponent(text)}`;
}

/** The time set to talk to this lead has passed: a follow-up or an answer
 *  that is due, never a new lead's first call or a retry. An enquiry sent
 *  again makes a lead due too, at that very moment, with no time set with
 *  them: that is no passed follow-up. Without the history it says no. */
export function followUpPassed(
  lead: Pick<
    LeadRow,
    "why_kind" | "stage" | "next_action_at" | "last_enquiry_at"
  >,
  history: readonly Pick<LeadEvent, "kind" | "at">[],
  now = Date.now(),
): boolean {
  if (
    lead.why_kind !== "due" ||
    lead.stage === "new" ||
    !lead.next_action_at ||
    !history.length
  )
    return false;
  const due = Date.parse(lead.next_action_at);
  const atThatMoment = (at: string | null | undefined) =>
    !!at && Math.abs(Date.parse(at) - due) <= 5_000;
  const askedAgain =
    atThatMoment(lead.last_enquiry_at) ||
    history.some((event) => event.kind === "repeat" && atThatMoment(event.at));
  return !askedAgain && due <= now - 15 * 60_000;
}

/** How a seller greets a lead: the first word of a real name, or "there". */
export function firstName(name: string): string {
  const word = name.trim().split(/\s+/)[0] ?? "";
  return /^[A-Za-z\u0900-\u097F][A-Za-z\u0900-\u097F.'-]*$/.test(word)
    ? word
    : "there";
}

const ME_AND_ORG = /\{my_name\}(?: from |, )\{org\}/g;
const bare = (name: string | null | undefined) =>
  (name ?? "")
    .toLowerCase()
    .replace(/\b(pvt|private|ltd|limited|llp|inc)\b/g, "")
    .replace(/[^\p{L}\p{M}\p{N}]/gu, "");

/** A person's name that is the company's: nobody to be named beside it. */
export function isCompany(
  name: string | null | undefined,
  org: string | null | undefined,
): boolean {
  return !!bare(name) && bare(name) === bare(org);
}

/** A ready message with the lead's and the seller's names put in. */
export function fillTemplate(
  text: string,
  values: {
    leadName: string;
    myName: string;
    org: string;
    interest?: string | null;
  },
): string {
  // A login that carries the company's own name: said once, whole.
  const company = isCompany(values.myName, values.org);
  const mine = company ? "there" : firstName(values.myName);
  const fills: Record<string, string> = {
    first_name: firstName(values.leadName),
    my_name: mine === "there" ? values.myName.trim() : mine,
    org: values.org,
    about_interest: values.interest?.trim()
      ? ` about ${values.interest.trim()}`
      : "",
  };
  return (
    (company ? text.replace(ME_AND_ORG, "{org}") : text)
      .replace(/\{(\w+)\}/g, (whole, name: string) => fills[name] ?? whole)
      .replace(/ from \./g, ".")
      .replace(/, \./g, ".")
      // "... Homes Ltd." at a sentence's end.
      .replace(/(?<!\.)\.\.(?!\.)/g, ".")
      .replace(/\s{2,}/g, " ")
      .trim()
  );
}

/**
 * A lead to open from the link, as a phone alert opens /leads#lead=<id>
 * (and #lead=<id>&call=1 for its Call button). Ids only, after "#".
 */
export function linkedLead(
  hash: string,
): { leadId: string; call: boolean } | null {
  const params = hashWords(hash);
  const leadId = params.get("lead") ?? "";
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      leadId,
    )
  )
    return null;
  return { leadId, call: params.get("call") === "1" };
}

/**
 * A payment alert's link, /leads#lead=<id>&paid=1 (27 Dec 2026): the lead opens
 * at the payment or the sale it told of.
 */
export const linkedPaid = (hash: string): boolean =>
  !!linkedLead(hash) && hashWords(hash).get("paid") === "1";

/** The time of the newest payment or sale on a lead's history (newest first). */
export function paidLine(events: readonly LeadEvent[]): string | null {
  return (
    events.find(
      (event) =>
        event.money?.did === "paid" ||
        event.sale?.did === "paid" ||
        event.sale?.did === "other" ||
        (event.stage === "won" && event.kind !== "note"),
    )?.at ?? null
  );
}

const LINK_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A phone alert's report link, /leads#lead=<lead>&report=<call> (the "Report
 * ready" push, 11 Dec 2026; the phone app opens only /leads addresses): the
 * call whose existing report opens. Null without a lead, or with a report id
 * that isn't one (the lead opens then, as #lead= alone).
 */
export function linkedReport(
  hash: string,
): { leadId: string; submissionId: string } | null {
  const lead = linkedLead(hash);
  const id = hashWords(hash).get("report") ?? "";
  return lead && LINK_ID.test(id)
    ? { leadId: lead.leadId, submissionId: id }
    : null;
}

/**
 * A commitment push's link, /leads#lead=<lead>&after_call=<call> (11 Dec
 * 2026): the call whose after-call sheet opens on top of the lead. Null
 * without a lead or with an id that isn't one.
 */
export function linkedAfterCall(hash: string): string | null {
  if (!linkedLead(hash)) return null;
  const id = hashWords(hash).get("after_call") ?? "";
  return LINK_ID.test(id) ? id : null;
}

/** Whether this lead has this call (its submission id) on its history. */
export function leadHasCall(
  events: readonly LeadEvent[],
  submissionId: string,
): boolean {
  return events.some(
    (event) => event.kind === "call" && event.submission_id === submissionId,
  );
}

/**
 * Whether this call (its submission or event id) is the lead's newest: the
 * one the after-call sheet answers. The history may come in any order.
 */
export function isNewestCall(
  events: readonly LeadEvent[],
  callId: string,
): boolean {
  let newest: LeadEvent | null = null;
  for (const event of events)
    if (
      event.kind === "call" &&
      !event.mistake &&
      (!newest || Date.parse(event.at) > Date.parse(newest.at))
    )
      newest = event;
  return (
    !!newest && (newest.submission_id === callId || newest.event_id === callId)
  );
}

/** A lead's own link: Leads opens with its sheet up, on a phone or a computer. */
export function leadLink(leadId: string, origin = ""): string {
  return `${origin}${LEADS_PATH}?lead=${encodeURIComponent(leadId)}`;
}

/** Logs a call the seller placed from their own phone, with the time they were away. */
export function logPhoneCall(
  leadId: string,
  seconds: number | null,
  command = commandId(),
  trackedStartedMs?: number,
) {
  const sent = request<LeadDetail>(
    `/leads/${encodeURIComponent(leadId)}/calls/phone`,
    json("POST", {
      command_id: command,
      ...(trackedStartedMs
        ? { tracked_started_at: new Date(trackedStartedMs).toISOString() }
        : {}),
      ...(seconds == null
        ? {}
        : {
            duration_seconds: Math.min(7200, Math.max(0, Math.round(seconds))),
          }),
    }),
  );
  callOnItsWay = sent.then(
    () => undefined,
    () => undefined,
  );
  return sent;
}

/** Saves a manual answer only for a call whose phone result is not confirmed. */
export function confirmPhoneCall(
  leadId: string,
  eventId: string,
  connected: boolean,
) {
  return request<LeadDetail>(
    `/leads/${encodeURIComponent(leadId)}/calls/${encodeURIComponent(eventId)}/confirmation`,
    json("POST", { command_id: commandId(), connected }),
  );
}

// The call the seller just started from the desk, so the result can follow it
// even if the phone reloads the page while the dialer is open.
const PENDING_CALL = "sx-leads-pending-call";
const PENDING_MAX_MS = 3 * 60 * 60 * 1000;

export type PendingCall = { leadId: string; at: number };

export function rememberCall(leadId: string, now: number = Date.now()): void {
  try {
    localStorage.setItem(PENDING_CALL, JSON.stringify({ leadId, at: now }));
  } catch {
    // Storage blocked: the result is still asked when the lead is open.
  }
}

export function peekPendingCall(now: number = Date.now()): PendingCall | null {
  try {
    const raw = localStorage.getItem(PENDING_CALL);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<PendingCall>;
    if (typeof value.leadId !== "string" || typeof value.at !== "number")
      return null;
    if (now - value.at > PENDING_MAX_MS) {
      localStorage.removeItem(PENDING_CALL);
      return null;
    }
    return { leadId: value.leadId, at: value.at };
  } catch {
    return null;
  }
}

export function takePendingCall(now: number = Date.now()): PendingCall | null {
  const pending = peekPendingCall(now);
  try {
    localStorage.removeItem(PENDING_CALL);
  } catch {
    // Nothing to clear.
  }
  return pending;
}

/** A value for <input type="datetime-local"> in the viewer's own time. */
export function localInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function splitList(text: string): string[] {
  const seen = new Set<string>();
  return text
    .split(/[,\n]/)
    .map((item) => item.trim().replace(/\s+/g, " "))
    .filter((item) => {
      const key = item.toLowerCase();
      if (!item || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 40);
}

export type ResponseLadder = {
  on: boolean;
  working_hours_only: boolean;
  agent_minutes: number;
  manager_minutes: number;
  final_minutes: number;
  mode: "notify_only" | "routing_rules" | "pool";
  agents: string[];
  strategy: "fewest_open" | "turns";
};
export type ResponseLadderView = {
  settings: ResponseLadder;
  agents: { person_id: string; name: string; role: string }[];
};
export const readResponseLadder = (signal?: AbortSignal) =>
  request<ResponseLadderView>("/response-ladder", { signal });
export const saveResponseLadder = (settings: ResponseLadder) =>
  request<ResponseLadderView>("/response-ladder", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(settings),
  });
export type WorkQueue = {
  fresh: LeadRow[];
  stale: LeadRow[];
  hot: LeadRow[];
  due: TaskView[];
  overdue: TaskView[];
  upcoming: TaskView[];
  visits: { lead: LeadRow; starts_at: string; location: string | null }[];
  counts: Record<string, number>;
  generated_at: string;
};
export const readWorkQueue = (signal?: AbortSignal, fresh = false) =>
  request<WorkQueue>(fresh ? "/work-queue?fresh=1" : "/work-queue", { signal });

export type RemovalImpact = {
  leads: number;
  calls: number;
  notes: number;
  tasks: number;
  meetings: number;
};
export function readRemovalImpact(leadIds: string[]) {
  return request<RemovalImpact>(
    "/leads/removal-impact",
    json("POST", { lead_ids: leadIds }),
  );
}

/** The company's own most used "Interested in" values, most used first
 *  (SX-AFTERCALL, 19 Dec 2026): the after-call quick pick. */
export function readInterests(signal?: AbortSignal) {
  return request<{ values?: unknown }>("/leads/interests", { signal }).then(
    (found) =>
      Array.isArray(found?.values)
        ? found.values.filter(
            (value): value is string => typeof value === "string",
          )
        : [],
  );
}

export function readSourceOptions(signal?: AbortSignal) {
  return request<Record<string, { value: string; label: string }[]>>(
    "/leads/source-options",
    { signal },
  );
}

export async function exportLeads(
  filter: LeadFilter,
  format: "csv" | "xlsx",
  preset: "reimport" | "details",
) {
  const response = await fetch(`${API}/leads/export`, {
    credentials: "same-origin",
    cache: "no-store",
    ...json("POST", { filter, format, preset }),
  });
  if (!response.ok) {
    const failure = (await response.json().catch(() => ({}))) as {
      detail?: string;
    };
    throw new LeadsError(
      failure.detail || "The export did not finish. Try again.",
      response.status,
    );
  }
  return response.blob();
}
