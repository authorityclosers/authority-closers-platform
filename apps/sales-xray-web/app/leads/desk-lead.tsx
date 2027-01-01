"use client";

/**
 * Who the list stands at, beside it on a computer while no lead is open (26
 * Dec 2026): the name in letters read across a desk, what happened last, what
 * is late, whose lead it is, and one green Call. It moves with J and K and with
 * the mouse, and asks the server nothing: every word is in the row already.
 * Enter or a click puts the whole lead in its place.
 */

import { ArrowRight, Phone } from "lucide-react";

import { deskCard, DeskCard, forWhom } from "../ui/desk-card/desk-card";
import { Avatar } from "../ui/kit";
import { ChannelMark } from "../chats/channel-mark";
import { stepLine, waiting, waitWords, type RowActions } from "./desk-view";
import { ago, noCallsTo, type LeadRow } from "./leads-client";
import { shortSource } from "./source-mark";

const DAY = 86_400_000;

/** "New from Meta Ads.", but "Added by hand." as it stands. */
const newFrom = (source: string) =>
  /^(added|imported|brought|typed)\b/i.test(source)
    ? `New. ${source}.`
    : `New from ${source}.`;

/** What happened, and what is overdue about it, in two short lines. */
export function standsAt(
  row: LeadRow,
  now: Date = new Date(),
): { said: string; late: string | null } {
  if (row.why_kind === "closed")
    return { said: row.outcome_reason_label ?? row.stage_label, late: null };
  if (row.missed_at)
    return {
      said: `They called ${ago(row.missed_at, now)}.`,
      late: "Nobody has called back.",
    };
  const said = row.last_result_label
    ? `Last call: ${row.last_result_label}.`
    : row.calls > 0
      ? row.connected_calls === 0
        ? `${row.calls === 1 ? "One call" : `${row.calls} calls`}, nobody answered.`
        : row.stage_label
      : newFrom(shortSource(row).split(" · ")[0]!);
  const step = stepLine(row, now);
  if (step.late) return { said, late: `Call was due ${step.text}.` };
  const wait = waiting(row, now);
  if (wait !== null)
    return {
      said,
      late: wait < 5 ? "Just came in." : `Waits for ${waitWords(wait)}.`,
    };
  const days = Math.floor((now.getTime() - Date.parse(row.created_at)) / DAY);
  if (
    !row.calls &&
    !row.last_contact_at &&
    !row.next_action_at &&
    row.side !== "cold" &&
    days >= 1
  )
    return {
      said,
      late: `Nobody called for ${days} ${days === 1 ? "day" : "days"}.`,
    };
  return { said: step.text ? `${said} ${step.text}.` : said, late: null };
}

export function DeskLead({
  row,
  actions,
  onOpen,
  onCall,
  wide = false,
}: {
  row: LeadRow;
  actions?: RowActions;
  onOpen: (leadId: string) => void;
  /** The list's own round starts with this lead: its Call starts it. */
  onCall?: () => void;
  /** Above the table: one low slab with whoever stands first in it. */
  wide?: boolean;
}) {
  const { said, late } = standsAt(row);
  const wants = [row.interest, row.city ?? row.company]
    .map((word) => word?.trim())
    .filter(Boolean)
    .join(", ");
  const reachable = !!row.phone_last4 && !!actions?.onTap;
  return (
    <DeskCard
      // A new person's card comes in anew.
      key={row.lead_id}
      label={row.name}
      name={row.name}
      about={wants || shortSource(row)}
      said={said}
      late={late}
      wide={wide}
      who={
        // The table under the slab names the owner itself.
        wide ? null : row.owner_name ? (
          <>
            <Avatar
              name={row.owner_name}
              photoUrl={row.owner_photo_url ?? undefined}
              size={28}
            />
            {row.owner_name}
          </>
        ) : (
          "No owner yet"
        )
      }
    >
      {reachable ? (
        <>
          {noCallsTo(row.permit?.call) ? null : (
            <button
              data-sx-feature="leads_desk_card_call"
              type="button"
              className={deskCard.main}
              onClick={onCall ?? (() => actions.onTap?.(row, "call"))}
            >
              <Phone size={20} strokeWidth={2.25} aria-hidden="true" />
              {forWhom("Call", row.name)}
            </button>
          )}
          <button
            data-sx-feature="leads_desk_card_whatsapp"
            type="button"
            className={deskCard.mark}
            aria-label={`WhatsApp ${row.name}`}
            title="WhatsApp"
            onClick={() => actions.onTap?.(row, "whatsapp")}
          >
            <ChannelMark channel="whatsapp" size={52} />
          </button>
        </>
      ) : (
        <button
          data-sx-feature="leads_desk_card_open"
          type="button"
          className={deskCard.main}
          onClick={() => onOpen(row.lead_id)}
        >
          {forWhom("Open", row.name)}
          <ArrowRight size={20} strokeWidth={2.25} aria-hidden="true" />
        </button>
      )}
    </DeskCard>
  );
}
