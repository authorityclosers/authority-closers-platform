"use client";

/**
 * Move a lead (Lead OS, 24 Oct 2026). One sheet, two steps: where to (only the
 * stages its stage list allows, for this person), then only what that move
 * asks for: when to follow up, the meeting, a reason, why a call didn't
 * connect. The one button says what happens ("Book meeting", "Close as Lost").
 * The same lead record moves; its history keeps the step.
 */

import { ArrowRight, Check } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";

import { displayName } from "../../display-name";
import { notify } from "../../notice-center";
import { track, waitBand } from "../../telemetry";
import { closingByBack } from "../../ui/back-close";
import { tick } from "../../ui/haptics";
import { Button } from "../../ui/kit";
import { Sheet } from "../../ui/sheet";
import { keepDraft, readDraft } from "../drafts";
import type { Kind } from "../journey/journey-client";
import { StageGlyph } from "../journey/stage-glyph";
import { stageTone } from "../journey/stage-look";
import {
  LeadsError,
  readLead,
  type LeadDetail,
  type LeadRow,
} from "../leads-client";
import { typedAmount } from "../price-talk";
import {
  AmountBlock,
  EMPTY_MEETING,
  MeetingBlock,
  NcReasonBlock,
  NoteBlock,
  ReasonBlock,
  WhenBlock,
  meetingReady,
  meetingStart,
  whenOf,
  type MeetingDraft,
  type WhenPick,
} from "./blocks";
import { noteLeadMoved } from "../lead-moves";
import { answerAccount } from "../pending-answer";
import { noteStageUsed, usedMost } from "../used-stages";
import { useWorkspaceAccess } from "../../workspace-access";
import {
  moveLead,
  type Moved,
  type MoveInput,
  type MoveOption,
} from "./pipeline-client";
import styles from "./pipeline.module.css";
import { finalLine, leadKind, moveVerb } from "./words";

export type StageSheetProps = {
  open: boolean;
  lead: Pick<LeadRow, "lead_id" | "revision" | "name" | "stage_label"> &
    Partial<Pick<LeadRow, "stage">>;
  moves: MoveOption[];
  /** Straight to this stage's questions (a drag onto its column, a suggestion). */
  initial?: string | null;
  /** Filled from a suggestion: the sheet shows only Confirm when it is complete. */
  preset?: Partial<Draft>;
  via?: MoveInput["via"];
  onClose: () => void;
  /** The lead as it is after its move. Null when the move was made and the lead
   *  didn't come back: `made` says where it is, the rest is read again. */
  onMoved: (detail: LeadDetail | null, made?: Moved) => void;
};

/** Milliseconds since a moment, or -1 when there was none. */
function msSince(start: number): number {
  return start ? Date.now() - start : -1;
}

export type Draft = {
  when: WhenPick | null;
  custom: string;
  reason: string | null;
  reasonNote: string;
  ncReason: string | null;
  note: string;
  meeting: MeetingDraft;
  /** What a Won deal was worth, as typed ("60,000", "1.5 L"). */
  amount: string;
};

const BLANK: Draft = {
  when: null,
  custom: "",
  reason: null,
  reasonNote: "",
  ncReason: null,
  note: "",
  meeting: EMPTY_MEETING,
  amount: "",
};

/**
 * What was filled in for a move, kept on this device for the lead (drafts.ts):
 * Back, Forward and a refresh lose nothing, and the same move opened again
 * shows it (the robot, 9 Nov 2026: "Move to Open Leads" at 360 lost its words
 * on Back, Forward and a refresh). A move made, or the sheet closed by X, a
 * tap outside or a swipe down, drops it; Back (a phone's gesture, Escape)
 * keeps it.
 */
type Kept = { target: string | null; draft: Draft };

const keptKey = (leadId: string) => `move:${leadId}`;

function opening(
  leadId: string,
  initial: string | null,
  preset: Partial<Draft> | undefined,
): Kept {
  const fresh: Draft = { ...BLANK, ...preset };
  const none: Kept = { target: initial, draft: fresh };
  let kept: { target?: unknown; draft?: Partial<Draft> } | null;
  try {
    kept = JSON.parse(readDraft(keptKey(leadId)) || "null") as typeof kept;
  } catch {
    return none;
  }
  const target = typeof kept?.target === "string" ? kept.target : null;
  if (!kept?.draft || typeof kept.draft !== "object" || !target) return none;
  if (initial !== null && target !== initial) return none;
  return {
    target,
    draft: {
      ...fresh,
      ...kept.draft,
      meeting: { ...fresh.meeting, ...kept.draft.meeting },
    },
  };
}

/** What the move still lacks (the server refuses it without these). */
export function missing(move: MoveOption, draft: Draft): string[] {
  const out: string[] = [];
  for (const need of move.needs) {
    if (need === "next_action" && !whenOf(draft.when, draft.custom))
      out.push(need);
    if (need === "meeting" && !meetingReady(draft.meeting)) out.push(need);
    if (need === "reason" && !draft.reason) out.push(need);
    if (need === "nc_reason" && !draft.ncReason) out.push(need);
    if (need === "amount" && typedAmount(draft.amount) === null) out.push(need);
  }
  if (draft.reason === "other" && !draft.reasonNote.trim())
    out.push("reason_note");
  return out;
}

/** The request for a move, from what the seller filled in. */
export function moveInput(move: MoveOption, draft: Draft): MoveInput {
  const asks = new Set([...move.needs, ...move.asks]);
  const at = asks.has("next_action") ? whenOf(draft.when, draft.custom) : null;
  const start = asks.has("meeting") ? meetingStart(draft.meeting) : null;
  return {
    note: draft.note.trim() || undefined,
    reason: asks.has("reason") ? (draft.reason ?? undefined) : undefined,
    reasonNote:
      draft.reason === "other"
        ? draft.reasonNote.trim() || undefined
        : undefined,
    ncReason: asks.has("nc_reason") ? (draft.ncReason ?? undefined) : undefined,
    amount: asks.has("amount")
      ? (typedAmount(draft.amount) ?? undefined)
      : undefined,
    nextActionAt: at ? at.toISOString() : undefined,
    meeting:
      start && draft.meeting.mode
        ? {
            startsAt: start.toISOString(),
            mode: draft.meeting.mode,
            link: draft.meeting.link.trim() || undefined,
            location: draft.meeting.location.trim() || undefined,
          }
        : undefined,
  };
}

const GROUP_WORDS = {
  used: "Used most",
  active: "Open stages",
  closed: "Close the lead",
  won: "Won",
  lost: "Lost",
  junk: "Junk",
} as const;

function hintFor(move: MoveOption): string {
  if (move.action === "reopen") return "Back to work, history kept";
  if (move.needs.includes("amount")) return "Asks the deal amount";
  if (move.needs.includes("meeting")) return "Asks for the meeting";
  if (move.needs.includes("reason")) return "Asks why";
  if (move.needs.includes("nc_reason")) return "Asks why it didn't connect";
  if (move.needs.includes("next_action")) return "Asks when to follow up";
  return "Moves at once";
}

export function StageSheet({
  open,
  lead,
  moves,
  initial = null,
  preset,
  via = "sheet",
  onClose,
  onMoved,
}: StageSheetProps) {
  // Opened at once (a board's drop), it starts from what was kept too.
  const [first] = useState<Kept>(() =>
    open
      ? opening(lead.lead_id, initial, preset)
      : { target: initial, draft: { ...BLANK, ...preset } },
  );
  const [target, setTarget] = useState<string | null>(first.target);
  const [draft, setDraft] = useState<Draft>(first.draft);
  // Something changed in this opening: worth keeping (an untouched sheet
  // never overwrites what another move kept).
  const [touched, setTouched] = useState(false);
  // Where the picked stage was tapped (Used most or the list): its questions
  // open under that tile.
  const [from, setFrom] = useState<"used" | "list">("list");
  const [saving, setSaving] = useState(false);
  // A new opening starts again from its own target, or from what was kept.
  const [openedFor, setOpenedFor] = useState({ open, initial });
  // When this opening began: telemetry's time from open to Save.
  const opened = useRef(0);
  if (openedFor.open !== open || openedFor.initial !== initial) {
    setOpenedFor({ open, initial });
    if (open) {
      const again = opening(lead.lead_id, initial, preset);
      setTarget(again.target);
      setDraft(again.draft);
      setTouched(false);
      setFrom("list");
    }
  }
  useEffect(() => {
    if (!open || !touched || saving) return;
    const fresh: Draft = { ...BLANK, ...preset };
    keepDraft(
      keptKey(lead.lead_id),
      JSON.stringify(draft) === JSON.stringify(fresh)
        ? ""
        : JSON.stringify({ target, draft } satisfies Kept),
    );
  }, [open, touched, saving, target, draft, preset, lead.lead_id]);
  // Gone for good, even if the sheet stays open a moment longer.
  const forget = () => {
    setTouched(false);
    keepDraft(keptKey(lead.lead_id), "");
  };
  // Back keeps what was typed for next time; X, a tap outside or a swipe
  // down cancels.
  const close = () => {
    if (!closingByBack()) forget();
    onClose();
  };
  useEffect(() => {
    if (open) opened.current = Date.now();
  }, [open, initial]);
  const move = moves.find((item) => item.step === target) ?? null;
  // A picked stage's questions come into view above the button.
  const asksRow = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!open || !target) return;
    const timer = window.setTimeout(
      () =>
        asksRow.current?.scrollIntoView?.({
          block: "nearest",
          behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)")
            .matches
            ? "auto"
            : "smooth",
        }),
      230,
    );
    return () => window.clearTimeout(timer);
  }, [open, target]);
  const grouped = useMemo(
    () =>
      // Two parts (owner, live bench, 12 Dec 2026): the open stages as tiles,
      // then Won, Lost and Junk side by side under one heading.
      (["active", "closed"] as const)
        .map((group) => ({
          group,
          moves: moves.filter((item) =>
            group === "active"
              ? item.group === "active"
              : item.group !== "active",
          ),
        }))
        .filter((part) => part.moves.length),
    [moves],
  );
  // This person's most used stages first (SX-KAVITA-1222), the full list below
  // as it was. Read as the sheet opens; a move closes it.
  const account = answerAccount(useWorkspaceAccess()?.context ?? null);
  const used = useMemo(
    () => (open ? usedMost(account, moves) : []),
    [open, moves, account],
  );
  const parts = used.length
    ? [{ group: "used" as const, moves: used }, ...grouped]
    : grouped;
  const lacking = move ? missing(move, draft) : [];
  const asks = new Set(move ? [...move.needs, ...move.asks] : []);
  const set = (next: Partial<Draft>) => {
    setTouched(true);
    setDraft((current) => ({ ...current, ...next }));
  };

  const save = async () => {
    if (!move || lacking.length || saving) return;
    setSaving(true);
    try {
      // A reopen is a move too: the same lead, back to work, its history kept.
      const made = await moveLead(lead, move.step, {
        ...moveInput(move, draft),
        via,
      });
      noteStageUsed(account, move.step, move.kind);
      forget();
      // Moved from here on, whether or not the lead comes back.
      const moved = await readLead(lead.lead_id).catch(() => null);
      // Every list and To call follow the move at once (lead-moves.ts).
      if (moved) noteLeadMoved(moved.lead);
      onMoved(moved, made);
      tick();
      const to = leadKind(move.kind);
      if (to) {
        const took = msSince(opened.current);
        track("sx.lead_stage_moved", {
          via:
            via === "board" || via === "table" || via === "meeting"
              ? via
              : "sheet",
          source: "seller",
          from_kind: leadKind(lead.stage),
          to_kind: to,
          needs: Math.min(4, move.needs.length),
          wait: waitBand(took),
          ...(took >= 0 && took <= 3_600_000 ? { wait_ms: took } : {}),
        });
      }
      // Where it went first, whose lead under it: a long name never cuts the
      // stage off (Redmi QA G4, 10 Nov 2026: "QA Redmi 10 Nov - test: Inte…").
      notify({
        id: `moved-${lead.lead_id}`,
        tone: "success",
        title: `Moved to ${move.label}`,
        message: displayName(lead.name),
        timeout: 4000,
      });
      onClose();
    } catch (reason) {
      if (reason instanceof LeadsError && reason.kept) {
        // Kept on this phone and sent when Sales X-Ray answers: saved, not failed
        // (durable sync, 41b2e08d), so nobody taps Save again. The waiting
        // changes' own card says so ("1 change not sent yet", sync/write-sync):
        // a second card here said the same (orchestrator, 8 Nov 2026).
        forget();
        onClose();
        return;
      }
      notify({
        id: `move-failed-${lead.lead_id}`,
        tone: "error",
        title: "Not moved",
        message:
          reason instanceof LeadsError
            ? reason.status === 409
              ? `${reason.message} It was reloaded.`
              : reason.message
            : "Try again.",
      });
      // Changed by a teammate: show the lead as it is now.
      if (reason instanceof LeadsError && reason.status === 409)
        void readLead(lead.lead_id).then(
          (now) => onMoved(now),
          () => undefined,
        );
    } finally {
      setSaving(false);
    }
  };

  // What the picked move asks, in place under its stage (owner, 31 Oct 2026).
  const questions = move ? (
    <div className={styles.sheetBody}>
      <p className={styles.fromTo}>
        <span>{lead.stage_label}</span>
        <ArrowRight size={16} aria-hidden="true" />
        <strong>{move.label}</strong>
      </p>
      {asks.has("amount") ? (
        <AmountBlock
          value={draft.amount}
          onChange={(amount) => set({ amount })}
        />
      ) : null}
      {asks.has("meeting") ? (
        <MeetingBlock
          draft={draft.meeting}
          onChange={(meeting) => set({ meeting })}
        />
      ) : null}
      {asks.has("nc_reason") ? (
        <NcReasonBlock
          value={draft.ncReason}
          onPick={(ncReason) => set({ ncReason })}
        />
      ) : null}
      {asks.has("reason") ? (
        <ReasonBlock
          label={
            move.group === "junk"
              ? "Why is it junk?"
              : move.group === "active"
                ? "Why is it still open?"
                : "Why was it lost?"
          }
          reasons={move.reasons}
          value={draft.reason}
          note={draft.reasonNote}
          required={move.needs.includes("reason")}
          onPick={(reason) => set({ reason })}
          onNote={(reasonNote) => set({ reasonNote })}
        />
      ) : null}
      {asks.has("next_action") && !asks.has("meeting") ? (
        <WhenBlock
          label={move.kind === "not_connected" ? "Try again" : "Next follow-up"}
          pick={draft.when}
          custom={draft.custom}
          required={move.needs.includes("next_action")}
          onPick={(when) => set({ when })}
          onCustom={(custom) => set({ custom })}
        />
      ) : null}
      {asks.has("note") ? (
        <NoteBlock value={draft.note} onChange={(note) => set({ note })} />
      ) : null}
    </div>
  ) : null;
  const title = `Move ${lead.name} to…`;
  const footer = move ? (
    <div className={styles.sheetFooter}>
      {finalLine(move) ? (
        <p className={styles.finalLine}>{finalLine(move)}</p>
      ) : null}
      <Button
        variant="primary"
        className={styles.wide}
        data-group={move.group}
        disabled={lacking.length > 0 || saving}
        aria-busy={saving || undefined}
        onClick={() => void save()}
      >
        {moveVerb(move)}
      </Button>
    </div>
  ) : null;

  return (
    <Sheet open={open} onClose={close} title={title} footer={footer}>
      {grouped.length ? (
        <div className={styles.sheetBody}>
          {parts.map((part) => (
            <section key={part.group} aria-label={GROUP_WORDS[part.group]}>
              <h3 className={styles.groupLabel} data-group={part.group}>
                {GROUP_WORDS[part.group]}
              </h3>
              <ul className={styles.targets} data-tiles={part.group}>
                {part.moves.map((item) => (
                  <Fragment key={item.step}>
                    <li>
                      <button
                        type="button"
                        className={styles.target}
                        data-group={item.group}
                        title={`${item.label}: ${hintFor(item)}`}
                        aria-pressed={item.step === target}
                        onClick={() => {
                          setTouched(true);
                          setFrom(part.group === "used" ? "used" : "list");
                          setTarget(item.step === target ? null : item.step);
                        }}
                      >
                        <span className={styles.targetLabel}>{item.label}</span>
                        <span className={styles.targetHint}>
                          {hintFor(item)}
                        </span>
                        <span className={styles.targetDot} aria-hidden="true">
                          <StageGlyph
                            kind={item.kind as Kind}
                            milestone={item.milestone}
                            color={stageTone({
                              kind: item.kind as Kind,
                              milestone: item.milestone,
                            })}
                            size={32}
                          />
                        </span>
                        <Check
                          size={18}
                          aria-hidden="true"
                          className={styles.targetCheck}
                        />
                      </button>
                    </li>
                    {item.step === target &&
                    questions &&
                    (part.group === "used") === (from === "used") ? (
                      <li className={styles.asksRow} ref={asksRow}>
                        <div className={styles.asks}>{questions}</div>
                      </li>
                    ) : null}
                  </Fragment>
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <p className={styles.sheetEmpty}>
          This lead can&apos;t move from here. An owner or admin can reopen it.
        </p>
      )}
    </Sheet>
  );
}
