"use client";

/**
 * Delete chosen leads for good (owner, 21 Oct 2026: "a simple option with
 * confirmation for the deletion of certain leads, for example test leads").
 *
 * Owners and admins pick leads in All leads (Select) or open one lead, then
 * confirm once in a sheet that says how many, shows the first few names and
 * says it can't be undone. A problem shows as a corner card and the sheet
 * stays open: Delete again sends the same command, so nothing goes twice.
 */

import { CALLS_PAGE_NAME } from "../calls-page-name";
import { Check, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { notify } from "../notice-center";
import { dropKept } from "../shell/kept-data";
import { Avatar, Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import {
  commandId,
  binLeads,
  readRemovalImpact,
  type RemovalImpact,
  DELETE_LIMIT,
  LeadsError,
  type LeadRow,
  type LeadsDeleted,
  when,
} from "./leads-client";
import { forgetLeadData } from "./list-cache-slot";

/** What this device keeps of screens a lead can stand on (kept-data.ts). */
const HOLDS_LEADS = [
  "home:",
  "lead:",
  "chat",
  "notes",
  "tasks:",
  "alerts:",
  "leakage:",
] as const;
import { arrivedAt } from "./arrival";
import { cameWords } from "./desk-view";
import styles from "./delete-leads.module.css";
import { StageGlyph } from "./journey/stage-glyph";
import { shortSource, sourceKind, SourceMark } from "./source-mark";
import { placed } from "./row-window";
import { SteadyWord } from "./steady-word";

/** A lead to delete: its id, and its name for the confirm. */
export type Doomed = { lead_id: string; name: string };

/** How many names the confirm shows before "and N more". */
export const NAMES_SHOWN = 5;

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

export function deleteTitle(leads: Doomed[]): string {
  return leads.length === 1
    ? `Move ${leads[0].name} to the Bin?`
    : `Move ${plural(leads.length, "lead", "leads")} to the Bin?`;
}

export function deletedWords(result: LeadsDeleted, leads: Doomed[]): string {
  if (result.deleted === 0)
    return leads.length === 1
      ? "This lead was already deleted."
      : "These leads were already deleted.";
  if (result.deleted === 1 && leads.length === 1)
    return `${leads[0].name} deleted.`;
  return `${plural(result.deleted, "lead", "leads")} deleted.`;
}

/**
 * The one confirm. Mount a fresh sheet (a new key) for each confirm, so each
 * gets its own command id.
 */
export function DeleteLeadsSheet({
  open,
  leads,
  onClose,
  onDeleted,
}: {
  open: boolean;
  leads: Doomed[];
  onClose: () => void;
  onDeleted: (result: LeadsDeleted) => void;
}) {
  const [command] = useState(commandId);
  const [busy, setBusy] = useState(false);
  const [impact, setImpact] = useState<RemovalImpact | null>(null);
  const leadKey = leads.map((lead) => lead.lead_id).join(",");
  useEffect(() => {
    if (!open || !leadKey) return;
    let live = true;
    readRemovalImpact(leadKey.split(",")).then(
      (value) => {
        if (live) setImpact(value);
      },
      () => {
        if (live)
          notify({
            id: "removal-preview",
            tone: "error",
            title: "The preview did not load",
            message: "Close this sheet and try again.",
          });
      },
    );
    return () => {
      live = false;
    };
  }, [open, leadKey]);
  const one = leads.length === 1;
  const shown = leads.slice(0, NAMES_SHOWN);
  const more = leads.length - shown.length;
  const confirm = async () => {
    if (busy || !leads.length) return;
    setBusy(true);
    try {
      const moved = await binLeads(
        leads.map((lead) => lead.lead_id),
        command,
      );
      const result: LeadsDeleted = {
        deleted: moved.changed,
        lead_ids: moved.lead_ids,
        not_found: moved.not_found,
      };
      // The next start reads Home and the Leads list afresh, without these.
      for (const kind of HOLDS_LEADS) void dropKept(kind);
      forgetLeadData();
      notify({
        id: "lead-delete",
        tone: "success",
        title: "Moved to the Bin",
        timeout: 5000,
      });
      onDeleted(result);
    } catch (reason) {
      notify({
        id: "lead-delete",
        tone: "error",
        title: one ? "The lead wasn't deleted" : "The leads weren't deleted",
        message:
          reason instanceof LeadsError
            ? reason.message
            : "Sales XRay isn't answering. Try again.",
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={deleteTitle(leads)}
      description="You can restore these leads from the Bin."
      lead={
        <span className={styles.mark} aria-hidden="true">
          <Trash2 size={18} />
        </span>
      }
      closeButton
      wide="center"
      className={styles.sheet}
      footer={
        <div className={styles.actions}>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <button
            type="button"
            className={styles.danger}
            disabled={busy || !leads.length || !impact}
            onClick={() => void confirm()}
          >
            <Trash2 size={15} aria-hidden="true" />
            <SteadyWord busy={busy} rest="Move to Bin" going="Moving…" />
          </button>
        </div>
      }
    >
      <ul className={styles.names} aria-label={one ? "Lead" : "Leads"}>
        {shown.map((lead) => (
          <li key={lead.lead_id}>
            <Avatar name={lead.name} size={24} />
            <span>{lead.name}</span>
          </li>
        ))}
        {more > 0 ? <li className={styles.more}>and {more} more</li> : null}
      </ul>
      <p className={styles.text} role="status">
        {impact
          ? `${plural(impact.leads, "lead", "leads")}, ${plural(impact.calls, "call", "calls")}, ${plural(impact.notes, "note", "notes")}, ${plural(impact.tasks, "task", "tasks")} and ${plural(impact.meetings, "meeting", "meetings")} will leave your work lists. Their history stays saved.`
          : "Checking calls, notes, tasks and meetings…"}
      </p>
      <p className={styles.keep}>
        Recorded calls stay in {CALLS_PAGE_NAME}. Restore from the Bin to bring
        the leads back.
      </p>
    </Sheet>
  );
}

/** A lead row in Select: tap to tick it. The approved row's look stays (pick
 *  M1, 17 Nov 2026; study 02 §5 M1): its avatar becomes an emerald check when
 *  ticked, an empty ring sits beside it when not, and the stage, owner and late
 *  lines stay; Call and WhatsApp step aside while ticking. */
export function SelectLine({
  row,
  selected,
  onToggle,
  stageWord,
  stageTone,
  at,
  index,
  count,
  kind,
}: {
  row: LeadRow;
  selected: boolean;
  onToggle: (row: LeadRow) => void;
  /** The stage as the list words it, and its dot's colour. */
  stageWord?: string;
  stageTone?: string;
  /** In a long list drawn near the view only, as LeadLine's (row-window.ts). */
  at?: number;
  index?: number;
  count?: number;
  kind?: string;
}) {
  const source = row.source_label?.trim();
  const late = !!row.overdue && !!row.next_action_at;
  return (
    <li
      className={styles.line}
      style={placed(at)}
      aria-setsize={count}
      aria-posinset={index === undefined ? undefined : index + 1}
      data-row-kind={kind}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={selected}
        className={styles.pick}
        onClick={() => onToggle(row)}
      >
        {/* The avatar itself turns into the tick, in the row's own place, so
            nothing shifts when Select starts (owner, live bench, 12 Dec 2026:
            "it pushes the right side and misaligns"). Not ticked: a small
            ring on the avatar's corner. */}
        <span
          className={styles.face}
          data-on={selected ? "" : undefined}
          aria-hidden="true"
        >
          {selected ? (
            <span className={styles.checked}>
              <Check size={20} strokeWidth={3} />
            </span>
          ) : (
            <>
              <Avatar name={row.name} size={40} />
              <span className={styles.box} />
            </>
          )}
        </span>
        <span className={styles.main}>
          <span className={styles.name}>
            <span className={styles.nameText}>{row.name}</span>
            {row.test_data ? <span className={styles.test}>Test</span> : null}
          </span>
          {/* As the list's card draws it: the stage's mark and name, then the
              source's mark, the source and when it came in (12 Dec 2026). */}
          <span className={styles.sub}>
            <StageGlyph
              kind={row.stage}
              color={stageTone}
              size={18}
              className={styles.glyph}
            />
            {stageWord ?? row.stage_label}
          </span>
          {source ? (
            <span className={styles.quiet}>
              <SourceMark kind={sourceKind(row)} />
              <span className={styles.quietText}>
                {`${shortSource(row).split(" · ")[0]} ·`}
              </span>
              <span>{cameWords(arrivedAt(row))}</span>
            </span>
          ) : null}
          <span className={styles.owner}>
            {row.owner_name ? `Owner: ${row.owner_name}` : "No owner yet"}
          </span>
          {late && row.next_action_at ? (
            <span className={styles.late}>
              {`Late · was due ${when(row.next_action_at)}`}
            </span>
          ) : null}
        </span>
      </button>
    </li>
  );
}

/** What is ticked, and Delete. Sits at the bottom of the list in Select. */
export function SelectBar({
  count,
  total,
  loaded,
  busy,
  onAll,
  onClear,
  onDelete,
  onActions,
  onAssign,
  onMove,
}: {
  count: number;
  /** Leads in this list on the server. */
  total: number;
  /** Rows on screen. */
  loaded: number;
  busy: boolean;
  onAll: () => void;
  onClear: () => void;
  onDelete: () => void;
  /** Give, re-stage or move the ticked leads (owners and admins). */
  onActions?: () => void;
  /** Assign to… and Move stage, named on the bar (owner, 25 Oct 2026). */
  onAssign?: () => void;
  onMove?: () => void;
}) {
  const most = Math.min(total, DELETE_LIMIT);
  return (
    <div
      className={styles.bar}
      role="group"
      aria-label="Selected leads"
      data-select-bar=""
    >
      <span className={styles.count} aria-live="polite">
        {count
          ? `${count} selected`
          : "Tick the leads to change, then choose what to do"}
      </span>
      <span className={styles.barActions}>
        {count < most ? (
          <Button variant="ghost" disabled={busy} onClick={onAll}>
            {busy
              ? "Loading…"
              : total > DELETE_LIMIT
                ? `Select the first ${DELETE_LIMIT}`
                : total > loaded
                  ? `Select all ${total}`
                  : "Select all"}
          </Button>
        ) : (
          <Button variant="ghost" onClick={onClear}>
            Clear
          </Button>
        )}
        {onAssign ? (
          <Button disabled={!count || busy} onClick={onAssign}>
            Assign to…
          </Button>
        ) : null}
        {onMove ? (
          <Button variant="ghost" disabled={!count || busy} onClick={onMove}>
            Move stage
          </Button>
        ) : null}
        {onActions ? (
          <Button variant="ghost" disabled={!count || busy} onClick={onActions}>
            {onAssign || onMove ? "More" : "Actions"}
          </Button>
        ) : null}
        <button
          type="button"
          className={styles.danger}
          disabled={!count || busy}
          onClick={onDelete}
        >
          <Trash2 size={15} aria-hidden="true" />
          Delete
        </button>
      </span>
    </div>
  );
}
