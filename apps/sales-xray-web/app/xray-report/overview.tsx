"use client";

import {
  AudioLines,
  Check,
  CircleCheck,
  CircleHelp,
  Info,
  MessagesSquare,
  Pencil,
  Target,
  ThumbsUp,
  X,
} from "lucide-react";
import {
  useContext,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import {
  CALL_OUTCOME_LABELS,
  parseHumanCallOutcome,
  type CallOutcomeKind,
  type HumanCallOutcome,
} from "../report-call-outcome-contract";
import { GUEST, OUTCOME_RECORD } from "../report-copy";
import { useReportLook } from "../report-settings";
import { UnlockButton } from "../report-sections/shared";
import { useCallOutcome } from "../report-outcome-context";
import { SpeakerProfilesContext } from "../speaker-profiles";
import type { Line } from "../report-story-model";
import { PlayChip, type Select } from "../report-visuals/visuals";
import { Picker } from "../ui/picker";
import { AiNotes, type NoteSuggestion, type TalkLine } from "./ai-notes";
import { brain4Band, brain4Highlights, type Brain4View } from "./brain4";
import { MoneyBag, TargetArrow } from "./icons";
import {
  scoreBand,
  ratingNote,
  scoringNote,
  type OutcomeKind,
  type Stat,
  type XrayView,
} from "./model";
import styles from "./xray.module.css";

export const BAND_TONE = {
  excellent: styles.green,
  good: styles.green,
  average: styles.amber,
  needs_improvement: styles.red,
} as const;

export function Illustrative() {
  return <span className={styles.illustrative}>Illustrative example</span>;
}

/** Scores the analysis made, before Dipak reviews them (owner, 16 Oct). */
export function AiDraft() {
  return (
    <span className={`${styles.illustrative} ${styles.aiDraft}`}>
      AI draft &middot; not reviewed by Dipak
    </span>
  );
}

/** A calibrated one-pass score (owner, 21 Oct 2026): a beta, never official. */
export function BetaScore({ version }: { version: string }) {
  return (
    <span
      className={`${styles.illustrative} ${styles.beta}`}
      title={`Calibrated one-pass score${version ? ` (${version})` : ""}`}
    >
      Beta
    </span>
  );
}

/** Words with their first source as a small play chip, when it has one. */
export function LineWithClip({
  line,
  title,
  onSelect,
}: {
  line: Line;
  title: string;
  onSelect?: Select;
}) {
  return (
    <>
      {line.text}{" "}
      {line.sources[0] ? (
        <PlayChip source={line.sources[0]} title={title} onSelect={onSelect} />
      ) : null}
    </>
  );
}

/** How full a stat's meter is: a "seller : prospect" split, or a time
 *  against two minutes (owner, 15 Dec 2026: "high quality, animation"). */
export function statMeter(
  kind: "split" | "time",
  value: string,
): number | null {
  const pair = /^\s*(\d+)\s*:\s*(\d+)\s*$/.exec(value);
  if (!pair) return null;
  const a = Number(pair[1]);
  const b = Number(pair[2]);
  if (kind === "time") return Math.min(1, (a * 60 + b) / 120);
  return a + b > 0 ? a / (a + b) : null;
}

function StatCard({
  icon,
  tone,
  label,
  stat,
  missing,
  meter,
}: {
  icon: ReactNode;
  tone: string;
  label: string;
  stat: Stat | null;
  missing: string;
  meter?: "split" | "time";
}) {
  const share = stat && meter ? statMeter(meter, stat.value) : null;
  return (
    <div className={`${styles.card} ${styles.stat}`}>
      <span className={`${styles.disc} ${tone}`}>{icon}</span>
      <div className={styles.statText}>
        <span className={styles.statLabel}>{label}</span>
        {stat ? (
          <>
            <span className={styles.statValue}>{stat.value}</span>
            {share !== null ? (
              <span
                className={styles.statMeter}
                data-kind={meter}
                style={{ "--share": share } as CSSProperties}
                aria-hidden="true"
              >
                <i />
              </span>
            ) : null}
            <span className={styles.statSub}>{stat.sub}</span>
          </>
        ) : (
          // One short mark, not a sentence per tile (Dipak, 18 Dec 2026: the
          // three tiles wrapped "Mark who is who on the call map" a word a
          // line); the row's one line below says why and offers the fix.
          <span
            className={`${styles.statValue} ${styles.statNone}`}
            role="img"
            aria-label={missing}
          >
            —
          </span>
        )}
      </div>
    </div>
  );
}

/** Under the numbers when the speakers' roles aren't known: one line and,
    where this person can mark them, one button that opens the speaker card. */
function StatsNeedSpeakers() {
  const open = useContext(SpeakerProfilesContext)?.openSpeakers;
  return (
    <div className={styles.statsNeed}>
      <p>Mark who’s speaking to count these.</p>
      {open ? (
        <button type="button" onClick={open}>
          Mark speakers
        </button>
      ) : null}
    </div>
  );
}

/** In the title row once the numbers are there: opens the same speaker card, so
    a wrong choice can be put right (owner, 19 Dec 2026: "Add it"). */
function ChangeSpeakers() {
  const open = useContext(SpeakerProfilesContext)?.openSpeakers;
  return open ? (
    <button
      data-sx-feature="report_change_speakers"
      type="button"
      className={styles.changeSpeakers}
      aria-label="Change speakers"
      onClick={open}
    >
      <Pencil aria-hidden="true" />
      Speakers
    </button>
  ) : null;
}

const CHOICES: Array<[CallOutcomeKind, OutcomeKind, string]> = [
  ["won", "won", "Won"],
  ["lost", "lost", "Lost"],
  ["follow_up", "follow_up", "Follow-up Set"],
  ["no_decision", "decision_pending", "Decision Pending"],
];

export function formatMoney(value: { amount: string; currency_code: string }) {
  const amount = Number(value.amount);
  if (!Number.isFinite(amount)) return `${value.amount} ${value.currency_code}`;
  try {
    return new Intl.NumberFormat(
      value.currency_code === "INR" ? "en-IN" : "en",
      {
        style: "currency",
        currency: value.currency_code,
        maximumFractionDigits: Number.isInteger(amount) ? 0 : 2,
      },
    ).format(amount);
  } catch {
    return `${value.amount} ${value.currency_code}`;
  }
}

const CURRENCIES = ["INR", "USD", "AED", "EUR", "GBP", "SGD", "AUD", "CAD"];

const AMOUNT_HELP =
  "That doesn’t look like an amount. Use numbers only, like 125000.";

/** "12,50,000", "₹ 1250000" or "12.5" as the decimal string the API accepts. */
export function plainAmount(input: string): string | null {
  const digits = input.replace(/[\s,₹$€£]/g, "");
  if (!digits) return null;
  if (!/^\d{1,16}(?:\.\d{1,4})?$/.test(digits)) return null;
  const [whole, fraction] = digits.split(".");
  const trimmed = whole.replace(/^0+(?=\d)/, "");
  return fraction ? `${trimmed}.${fraction}` : trimmed;
}

function isoDay(offset: number) {
  const day = new Date();
  day.setDate(day.getDate() + offset);
  return [
    day.getFullYear(),
    String(day.getMonth() + 1).padStart(2, "0"),
    String(day.getDate()).padStart(2, "0"),
  ].join("-");
}

function shortDay(iso: string) {
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        timeZone: "UTC",
      }).format(date)
    : iso;
}

/**
 * Deal Outcome and Deal Value (image7): one tap records Won or Decision
 * Pending; Lost asks why, Follow-up asks the date. A person's record only:
 * nothing here is guessed, and nothing shows as saved until it reads back.
 */
function DealOutcomeBar({
  example,
  header,
}: {
  example: OutcomeKind | null;
  /** The recorded outcome's line, first in the card. */
  header?: ReactNode;
}) {
  const { state, save } = useCallOutcome();
  const id = useId();
  const [ask, setAsk] = useState<"lost" | "follow_up" | null>(null);
  const [editingValue, setEditingValue] = useState(false);
  const [reason, setReason] = useState("");
  const [date, setDate] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("INR");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);

  if (state.status === "off" || state.status === "not_owner")
    return header ? <>{header}</> : null;
  const ready = state.status === "ready";
  const record = ready ? state.record.value : null;
  const canEdit = ready && state.record.can_edit;
  const current: CallOutcomeKind | null =
    record?.outcome ??
    (example
      ? (CHOICES.find(([, kind]) => kind === example)?.[0] ?? null)
      : null);
  const typed = plainAmount(amount);
  const preview =
    typed !== null
      ? formatMoney({ amount: typed, currency_code: currency })
      : null;

  async function commit(
    next: Omit<HumanCallOutcome, "deal_value">,
    value = record?.deal_value ?? null,
  ) {
    if (pending.current || !canEdit) return;
    let parsed: HumanCallOutcome;
    try {
      parsed = parseHumanCallOutcome({ ...next, deal_value: value });
    } catch {
      setError(
        next.outcome === "lost" && !next.lost_reason?.trim()
          ? "Add a short reason, then save."
          : next.outcome === "follow_up" && !next.follow_up_on
            ? "Pick the follow-up date, then save."
            : AMOUNT_HELP,
      );
      return;
    }
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      await save(parsed);
      setAsk(null);
      setEditingValue(false);
    } catch {
      setError(OUTCOME_RECORD.saveNotConfirmed);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  function choose(kind: CallOutcomeKind) {
    if (!canEdit || saving) return;
    setError(null);
    setEditingValue(false);
    if (kind === "lost") {
      setReason(record?.lost_reason ?? "");
      setAsk(ask === "lost" ? null : "lost");
      return;
    }
    if (kind === "follow_up") {
      setDate(record?.follow_up_on ?? "");
      setAsk(ask === "follow_up" ? null : "follow_up");
      return;
    }
    setAsk(null);
    void commit({ outcome: kind, lost_reason: null, follow_up_on: null });
  }

  function startValue() {
    setAsk(null);
    setError(null);
    setAmount(record?.deal_value?.amount ?? "");
    setCurrency(record?.deal_value?.currency_code ?? "INR");
    setEditingValue(true);
  }

  function saveValue() {
    if (!record) return;
    if (amount.trim() && typed === null) {
      setError(AMOUNT_HELP);
      return;
    }
    void commit(
      {
        outcome: record.outcome,
        lost_reason: record.lost_reason,
        follow_up_on: record.follow_up_on,
      },
      typed !== null ? { amount: typed, currency_code: currency } : null,
    );
  }

  const cancel = () => {
    setAsk(null);
    setEditingValue(false);
    setError(null);
  };

  return (
    <section
      className={`${styles.card} ${styles.dealBar}`}
      aria-label="Deal outcome"
      aria-busy={saving}
      onKeyDown={(event) => {
        if (event.key === "Escape" && (ask || editingValue)) cancel();
      }}
    >
      {header ? <div className={styles.dealHeader}>{header}</div> : null}
      <span className={styles.square}>
        <TargetArrow />
      </span>
      <span className={styles.dealLabel}>Deal Outcome</span>
      {state.status === "loading" ? (
        <span className={styles.chipSkeleton} aria-hidden="true" />
      ) : state.status === "unavailable" ? (
        <p className={styles.gap} role="status">
          {OUTCOME_RECORD.readFailed}
        </p>
      ) : (
        <div className={styles.chips} role="group" aria-label="Deal outcome">
          {CHOICES.map(([kind, , label]) => (
            <button
              key={kind}
              type="button"
              className={styles.chip}
              data-outcome-choice={kind}
              aria-pressed={current === kind}
              aria-expanded={
                kind === "lost" || kind === "follow_up"
                  ? ask === kind
                  : undefined
              }
              disabled={!canEdit || saving}
              onClick={() => choose(kind)}
            >
              {current === kind ? (
                <CircleCheck className={styles.chipCheck} aria-hidden="true" />
              ) : null}
              {label}
              {current === kind &&
              kind === "follow_up" &&
              record?.follow_up_on ? (
                <span className={styles.chipNote}>
                  {shortDay(record.follow_up_on)}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      )}
      <span className={styles.dealDivider} aria-hidden="true" />
      <div className={styles.dealValue}>
        <span className={styles.square}>
          <MoneyBag />
        </span>
        {editingValue ? (
          <form
            className={styles.valueEditor}
            onSubmit={(event) => {
              event.preventDefault();
              saveValue();
            }}
          >
            <label className={styles.srOnly} htmlFor={`${id}-currency`}>
              {OUTCOME_RECORD.currency}
            </label>
            <Picker
              id={`${id}-currency`}
              className={styles.currency}
              title={OUTCOME_RECORD.currency}
              value={currency}
              options={CURRENCIES.map((code) => ({ key: code, label: code }))}
              disabled={saving}
              onChange={(key) => setCurrency(key ?? "INR")}
            />
            <label className={styles.srOnly} htmlFor={`${id}-amount`}>
              Deal value amount
            </label>
            <span className={styles.amountBox}>
              <input
                id={`${id}-amount`}
                className={styles.amount}
                inputMode="decimal"
                autoComplete="off"
                placeholder="e.g. 12,50,000"
                value={amount}
                disabled={saving}
                onChange={(event) => setAmount(event.target.value)}
                autoFocus
              />
              <span className={styles.amountPreview} aria-live="polite">
                {preview ?? " "}
              </span>
            </span>
            <button
              type="submit"
              className={styles.iconSave}
              disabled={saving}
              aria-label={saving ? OUTCOME_RECORD.saving : "Save deal value"}
              title="Save"
            >
              <Check size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={styles.iconCancel}
              onClick={cancel}
              aria-label="Cancel"
              title="Cancel"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </form>
        ) : (
          <>
            <div className={styles.dealValueText}>
              <span>Deal Value</span>
              <strong>
                {record?.deal_value
                  ? formatMoney(record.deal_value)
                  : OUTCOME_RECORD.notSet}
              </strong>
            </div>
            {canEdit ? (
              <button
                type="button"
                className={styles.editButton}
                aria-label="Edit deal value"
                title={record ? "Edit deal value" : "Pick the outcome first"}
                disabled={!record || saving}
                onClick={startValue}
              >
                <Pencil size={18} aria-hidden="true" />
              </button>
            ) : null}
          </>
        )}
      </div>
      {canEdit && !record && !example && !ask ? (
        <p className={styles.dealNote}>
          Pick the outcome first, then add the deal value.
        </p>
      ) : null}
      {ask === "lost" ? (
        <form
          className={styles.askPanel}
          onSubmit={(event) => {
            event.preventDefault();
            void commit({
              outcome: "lost",
              lost_reason: reason,
              follow_up_on: null,
            });
          }}
        >
          <label htmlFor={`${id}-reason`} className={styles.askLabel}>
            {OUTCOME_RECORD.lostReason}
          </label>
          <input
            id={`${id}-reason`}
            className={styles.askInput}
            maxLength={1000}
            placeholder="e.g. Chose a cheaper option"
            value={reason}
            disabled={saving}
            onChange={(event) => setReason(event.target.value)}
            autoFocus
          />
          <button
            type="submit"
            className={styles.save}
            disabled={saving || !reason.trim()}
          >
            {saving ? OUTCOME_RECORD.saving : "Mark as Lost"}
          </button>
          <button type="button" className={styles.cancel} onClick={cancel}>
            Cancel
          </button>
        </form>
      ) : ask === "follow_up" ? (
        <form
          className={styles.askPanel}
          onSubmit={(event) => {
            event.preventDefault();
            void commit({
              outcome: "follow_up",
              lost_reason: null,
              follow_up_on: date,
            });
          }}
        >
          <label htmlFor={`${id}-date`} className={styles.askLabel}>
            When is the follow-up?
          </label>
          <div
            className={styles.quickDays}
            role="group"
            aria-label="Quick dates"
          >
            {(
              [
                ["Tomorrow", 1],
                ["In 3 days", 3],
                ["Next week", 7],
              ] as const
            ).map(([label, offset]) => (
              <button
                key={label}
                type="button"
                className={styles.quickDay}
                aria-pressed={date === isoDay(offset)}
                disabled={saving}
                onClick={() => setDate(isoDay(offset))}
              >
                {label}
              </button>
            ))}
          </div>
          <input
            id={`${id}-date`}
            className={styles.askInput}
            type="date"
            value={date}
            disabled={saving}
            onChange={(event) => setDate(event.target.value)}
          />
          <button
            type="submit"
            className={styles.save}
            disabled={saving || !date}
          >
            {saving ? OUTCOME_RECORD.saving : "Set follow-up"}
          </button>
          <button type="button" className={styles.cancel} onClick={cancel}>
            Cancel
          </button>
        </form>
      ) : null}
      {error ? (
        <p className={styles.dealError} role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/** 1. Overview & Score (image7). */
/** The overall score as a ring in its band's colour; a dash before it is scored. */
function ScoreRing({ value }: { value: number | null }) {
  const radius = 42;
  const length = 2 * Math.PI * radius;
  const share = value === null ? 0 : Math.min(100, Math.max(0, value)) / 100;
  return (
    <span className={styles.scoreRing}>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle className={styles.ringTrack} cx="50" cy="50" r={radius} />
        {share > 0 ? (
          <circle
            className={styles.ringArc}
            cx="50"
            cy="50"
            r={radius}
            strokeDasharray={`${share * length} ${length}`}
          />
        ) : null}
      </svg>
      <span className={styles.scoreLine}>
        {value === null ? (
          <span className={styles.scoreEmpty}>&ndash;</span>
        ) : (
          <span className={styles.scoreValue}>{value}</span>
        )}
        <span className={styles.scoreOf}>/100</span>
      </span>
    </span>
  );
}

export function OverviewScore({
  view,
  onSelect,
  talk = null,
  callKey = null,
  onApply,
  applicable,
}: {
  view: XrayView;
  onSelect?: Select;
  /** The call's talk, for the AI notes' numbers line. */
  talk?: TalkLine | null;
  /** The call, for the AI notes' feedback. */
  callKey?: string | null;
  /** Where the page knows the lead: applies a suggested update. */
  onApply?: (suggestion: NoteSuggestion) => Promise<boolean | void>;
  /** Which suggested updates that lead can take. */
  applicable?: (suggestion: NoteSuggestion) => boolean;
}) {
  const { score, stats } = view.overview;
  const needSpeakers = !stats.talk || !stats.questions || !stats.longest;
  const scoring = scoringNote(view.scoring);
  const band = score ? scoreBand(score.value) : null;
  // A report settings version may hide scores; version 1 shows them.
  const { scores, scoring: rubric } = useReportLook();
  // Brain 4.0 scoring (owner, 22 Oct 2026): its 18 skills replace the 27 pointers'
  // score and highlights wherever the call has a Brain 4.0 read.
  const coach =
    rubric === "brain4_beta" && view.brain4 && !view.illustrative
      ? view.brain4
      : null;
  // Every call gets its 18-skill read (owner, 14 Dec 2026): until it lands the
  // top says so, never a "–/100" ring or the 27 pointers' "Scoring…".
  const rating =
    rubric === "brain4_beta" && !coach && !view.illustrative
      ? ratingNote(view.brain4Status, view.scoring, view.brain4StartedAt)
      : null;
  const { strength, improvement } = coach
    ? brain4Highlights(coach)
    : view.overview;
  const { state } = useCallOutcome();
  const outcomeEditor = useRef<HTMLDivElement>(null);
  const glanceId = useId();
  const recorded = state.status === "ready" ? state.record.value : null;
  const resultLabel = recorded
    ? CALL_OUTCOME_LABELS[recorded.outcome]
    : state.status === "loading"
      ? "Loading outcome…"
      : state.status === "unavailable"
        ? "Outcome unavailable"
        : "Not recorded yet";
  return (
    <div className={styles.xr} data-xray-part="overview">
      <section
        className={`${styles.card} ${styles.scoreCard}`}
        aria-label={scores ? "Overall score" : "Call statistics"}
      >
        {scores && coach ? (
          <>
            <CoachScore view={coach} />
            <hr className={styles.rule} />
          </>
        ) : scores && rating ? (
          <>
            <CoachPending note={rating} />
            <hr className={styles.rule} />
          </>
        ) : scores ? (
          <>
            <div
              className={`${styles.score} ${styles.heroScore} ${band ? BAND_TONE[band] : styles.neutral}`}
            >
              <ScoreRing value={score?.value ?? null} />
              <div className={styles.heroWords}>
                <span className={styles.eyebrow}>
                  Overall score{" "}
                  {view.illustrative ? (
                    <Illustrative />
                  ) : view.aiDraft && score ? (
                    <>
                      <AiDraft />
                      {view.beta ? (
                        <BetaScore version={view.beta.version} />
                      ) : null}
                    </>
                  ) : null}
                </span>
                {score ? (
                  <>
                    <p className={styles.verdict}>{score.line}</p>
                    <span className={`${styles.pill} ${styles.scoreBadge}`}>
                      {score.label}
                    </span>
                  </>
                ) : (
                  <>
                    <p
                      className={styles.body}
                      role={scoring.pending ? "status" : undefined}
                    >
                      {scoring.pending
                        ? scoring.body
                        : "The score appears when this call’s pointers are evaluated."}
                    </p>
                    <span className={`${styles.pill} ${styles.scoreBadge}`}>
                      {scoring.pending ? scoring.title : "Not scored yet"}
                    </span>
                  </>
                )}
              </div>
            </div>
            <hr className={styles.rule} />
          </>
        ) : null}
        <div className={styles.statsHead}>
          <h3 className={styles.cardTitle}>Call Statistics</h3>
          <button
            type="button"
            className={styles.iconButton}
            aria-label="About these numbers"
          >
            <Info aria-hidden="true" />
            <span className={styles.tip} role="tooltip">
              Counted from the recording and its transcript, not guessed: who
              talked how much, questions each side asked, and the longest
              stretch you spoke without a break. The call&rsquo;s length is
              beside its name.
            </span>
          </button>
          {/* What the meters' two colours are, in the title row's spare room
              (owner, 15 Dec 2026: "the whole right side of the title row is
              empty"). */}
          <span className={styles.statsLegend} aria-hidden="true">
            <i data-side="seller" />
            Salesperson
            <i data-side="prospect" />
            Prospect
          </span>
          {!needSpeakers && !view.illustrative ? <ChangeSpeakers /> : null}
        </div>
        <div className={styles.stats}>
          <StatCard
            icon={<MessagesSquare />}
            tone={styles.green}
            label="Talk share"
            meter="split"
            stat={stats.talk}
            missing="Not counted yet"
          />
          <StatCard
            icon={<CircleHelp />}
            tone={styles.amber}
            label="Questions asked"
            meter="split"
            stat={stats.questions}
            missing="Not counted yet"
          />
          <StatCard
            icon={<AudioLines />}
            tone={styles.purple}
            label="Longest turn"
            meter="time"
            stat={stats.longest}
            missing="Not counted yet"
          />
        </div>
        {needSpeakers ? <StatsNeedSpeakers /> : null}
      </section>

      {/* What went well and what to fix, as two short cards (sx-redesign
          board pick 09-call-report, 21 Nov 2026), each with its moment. */}
      <div className={styles.glance}>
        <section
          className={`${styles.card} ${styles.glanceCard}`}
          aria-labelledby={`${glanceId}-well`}
        >
          <span className={styles.inkTile} aria-hidden="true">
            <ThumbsUp />
          </span>
          <div className={styles.glanceText}>
            <div className={styles.glanceHead}>
              <h3 id={`${glanceId}-well`} className={styles.cardTitle}>
                What went well
              </h3>
              {/* The moment sits at the head's right end, not trailing the
                  words, and no "Good" pill repeats the title
                  (owner, live bench, 17 Dec 2026: "asymmetrical", "AI
                  wala finishing"). */}
              {strength?.sources[0] ? (
                <PlayChip
                  source={strength.sources[0]}
                  title="Biggest strength"
                  onSelect={onSelect}
                />
              ) : null}
            </div>
            <p className={styles.body}>
              {strength ? (
                strength.text
              ) : (
                <span className={styles.muted}>
                  No clear strength in this report.
                </span>
              )}
            </p>
          </div>
        </section>
        <section
          className={`${styles.card} ${styles.glanceCard}`}
          aria-labelledby={`${glanceId}-fix`}
        >
          <span className={styles.inkTile} aria-hidden="true">
            <Target />
          </span>
          <div className={styles.glanceText}>
            <div className={styles.glanceHead}>
              <h3 id={`${glanceId}-fix`} className={styles.cardTitle}>
                Fix next time
              </h3>
              {/* The moment sits at the head's right end, not trailing the
                  words, and no "Action" pill repeats the title
                  (owner, live bench, 17 Dec 2026: "asymmetrical", "AI
                  wala finishing"). */}
              {improvement?.sources[0] ? (
                <PlayChip
                  source={improvement.sources[0]}
                  title="Biggest improvement area"
                  onSelect={onSelect}
                />
              ) : null}
            </div>
            <p className={styles.body}>
              {improvement ? (
                improvement.text
              ) : (
                <span className={styles.muted}>
                  No clear improvement area in this report.
                </span>
              )}
            </p>
          </div>
        </section>
      </div>

      {/* The summary card is the AI notes: Recap, Next step and Copy, each
          rated, with the talk line (competitor teardown 24, 1 Nov 2026). */}
      <AiNotes
        view={view}
        talk={talk}
        callKey={callKey}
        onSelect={onSelect}
        onApply={onApply}
        applicable={applicable}
      />

      {/* The call's outcome comes after the read (orchestrator, 13 Nov 2026,
          Flow 2 G6: the report's first job is what happened and what to
          improve). A filled Record outcome only while the call has none and
          the viewer may set it; otherwise one quiet line. */}
      {/* One card for the outcome (judge round, 21 Nov 2026): the recorded
          outcome leads the Deal Outcome card; while the call has none and
          the viewer may set it, a quiet Record outcome takes them to it. */}
      <div ref={outcomeEditor}>
        <DealOutcomeBar
          example={view.illustrative ? view.outcome.kind : null}
          header={
            state.status === "ready" && state.record.can_edit && !recorded ? (
              <div className={styles.resultInline} aria-label="Call result">
                <span>
                  Recorded outcome &middot; <strong>{resultLabel}</strong>
                </span>
                <button
                  type="button"
                  className={styles.resultLink}
                  onClick={() => {
                    const editor = outcomeEditor.current;
                    editor?.scrollIntoView({ block: "center" });
                    editor
                      ?.querySelector<HTMLButtonElement>(
                        "[data-outcome-choice]",
                      )
                      ?.focus({ preventScroll: true });
                  }}
                >
                  Record outcome
                </button>
              </div>
            ) : (
              <p className={styles.resultLine}>
                Recorded outcome &middot; <strong>{resultLabel}</strong>
              </p>
            )
          }
        />
      </div>

      {view.guest ? (
        <section
          className={`${styles.card} ${styles.guest}`}
          aria-label={GUEST.fullReport}
        >
          <p className={styles.body}>
            {GUEST.fullReport}: every pointer, the full outcome and your
            coaching.
          </p>
          <UnlockButton className={styles.save}>{GUEST.unlock}</UnlockButton>
        </section>
      ) : null}
    </div>
  );
}

const AREA: Record<string, string> = {
  how_you_talk: "How You Talk",
  understanding_the_buyer: "Understanding the Buyer",
  moving_the_sale_forward: "Moving the Sale Forward",
};

/** The AI coaching score: each area's plain mean of its rated skills (1-5); no total. */
/** The top while the 18-skill read is on its way, or could not be made. */
export function CoachPending({
  note,
}: {
  note: { title: string; body: string };
}) {
  return (
    <div
      className={`${styles.score} ${styles.neutral}`}
      data-xray-coach-score="pending"
    >
      <span className={styles.eyebrow}>AI Coaching Score</span>
      <p className={styles.body}>{note.body}</p>
      <span className={`${styles.pill} ${styles.scoreBadge}`}>
        {note.title}
      </span>
    </div>
  );
}

function CoachScore({ view }: { view: Brain4View }) {
  return (
    <>
      {/* Phone: the frozen phone report (owner, 10 Dec) keeps its list. */}
      <div
        className={`${styles.score} ${styles.neutral} ${styles.coachPhone}`}
        data-xray-coach-score=""
      >
        <span className={styles.eyebrow}>AI Coaching Score</span>
        {view.rated ? (
          <ul className={styles.bullets}>
            {view.categories.map((category) => (
              <li key={category.id}>
                <strong>
                  {category.score !== null
                    ? `${category.score.toFixed(1)} / 5`
                    : "–"}
                </strong>{" "}
                {AREA[category.id] ?? category.label}
                <span className={styles.muted}>
                  {" "}
                  · {category.rated} of {category.of} skills rated
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        <p className={styles.body}>
          {view.rated
            ? `Rated by AI on the coaching lead's Brain 4.0 rubric: ${view.rated} of 18 skills.`
            : "This call was too short, or had too little conversation, to rate the 18 skills."}
        </p>
      </div>
      {/* Wider screens (Dipak, 14 Dec: the report's top to the Ask Dipak
          level): each area as its own tile, its mean as a ring out of 5 in its
          band's colour, the same words and numbers as before. */}
      <div className={styles.coachWide} data-xray-coach-areas="">
        <div className={styles.coachHead}>
          <span className={styles.eyebrow}>AI Coaching Score</span>
          <span className={styles.coachCount}>
            {view.rated
              ? `${view.rated} of 18 skills rated`
              : "Not enough conversation to rate"}
          </span>
        </div>
        {view.rated ? (
          <ul className={styles.coachAreas}>
            {view.categories.map((category) => {
              const band =
                category.score !== null
                  ? brain4Band(Math.round(category.score))
                  : null;
              const tone = band ? AREA_TONE[band] : styles.neutral;
              return (
                <li key={category.id} className={`${styles.coachArea} ${tone}`}>
                  <AreaRing value={category.score} />
                  <span className={styles.coachAreaText}>
                    <span className={styles.coachAreaName}>
                      {AREA[category.id] ?? category.label}
                    </span>
                    <span className={styles.coachAreaSub}>
                      {category.rated} of {category.of} skills rated
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}
        <p className={styles.coachFoot}>
          {view.rated
            ? "Each area is the plain average of its rated skills, rated by AI on the coaching lead's Brain 4.0 rubric."
            : "This call was too short, or had too little conversation, to rate the 18 skills."}
        </p>
      </div>
    </>
  );
}

const AREA_TONE = {
  excellent: styles.green,
  good: styles.green,
  average: styles.amber,
  needs_improvement: styles.red,
} as const;

/** One area's mean (1-5) as a small ring; a dash when nothing was rated. */
function AreaRing({ value }: { value: number | null }) {
  const radius = 42;
  const length = 2 * Math.PI * radius;
  const share = value === null ? 0 : Math.min(5, Math.max(0, value)) / 5;
  return (
    <span className={styles.areaRing} aria-hidden="true">
      <svg viewBox="0 0 100 100">
        <circle className={styles.ringTrack} cx="50" cy="50" r={radius} />
        {share > 0 ? (
          <circle
            className={styles.ringArc}
            cx="50"
            cy="50"
            r={radius}
            strokeDasharray={`${share * length} ${length}`}
          />
        ) : null}
      </svg>
      <span className={styles.areaValue}>
        {value === null ? "–" : value.toFixed(1)}
        <small>/5</small>
      </span>
    </span>
  );
}
