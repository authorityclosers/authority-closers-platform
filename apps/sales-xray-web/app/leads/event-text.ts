/**
 * A lead's history in words: what happened and who did it. The lead's sheet,
 * My work and Home say it the same way; it stands apart from the sheet, so a
 * page that only says it carries none of the sheet's code.
 */
import { inr } from "../dashboard/revenue-client";
import { lengthWords } from "../report-library/call-words";
import { FIELD_LABELS, when, type LeadEvent } from "./leads-client";
import { dayWords, rupees } from "./money/money-words";
import { ownerNote } from "./owner-words";
import { isPayment, saleText } from "./products/sale-text";
import { phoneCallText } from "./phone-call-text";
import { priceLine } from "./price-talk";
import { specialText } from "./say/price-words";
import { TASK_KINDS } from "./task-words";

export const upperFirst = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

/** A changed field in the history, as words: "next_step" → "next step". */
const piecesWord = (pieces: number) =>
  `${pieces.toLocaleString("en-IN")} ${pieces === 1 ? "piece" : "pieces"}`;
const changedWord = (name: string) =>
  (FIELD_LABELS[name] ?? name.replaceAll("_", " ")).toLowerCase();

/**
 * Lines as this app may show them. The iPhone app has no payments, on the
 * Payments pages and in a history alike: a line that is only about one is left
 * out, and a stage a payment moved says the stage.
 */
export const linesHere = <T extends { event: LeadEvent }>(
  items: readonly T[],
  iPhone: boolean,
): T[] =>
  items.flatMap((item) => {
    const { event } = item;
    if (!iPhone || !event.sale || !isPayment(event.sale.did)) return [item];
    return event.kind === "stage"
      ? [{ ...item, event: { ...event, sale: null } }]
      : [];
  });

/** "Asha marked ₹20,000 paid" (leads/money). */
function moneyText(
  who: string,
  { did, amount, day }: NonNullable<LeadEvent["money"]>,
): { title: string; detail?: string } {
  const sum = amount === null ? "money" : rupees(amount);
  switch (did) {
    case "added":
      return {
        title: `${who} put in ${sum} to pay`,
        detail: day ? `By ${dayWords(day)}` : undefined,
      };
    case "paid":
      return { title: `${who} marked ${sum} paid` };
    case "undone":
      return { title: `${who} took back ${sum} marked paid` };
    case "promised":
      return day
        ? {
            title: `They promised to pay on ${dayWords(day)}`,
            detail: `${who} wrote it down`,
          }
        : { title: `${who} took the promised day off` };
    case "same":
      return { title: `${who} said ${sum} came once, not twice` };
    case "another":
      return { title: `${who} said ${sum} came twice` };
    case "reminded":
      return {
        title: `${who} reminded them of ${sum}`,
        detail: "From their own WhatsApp",
      };
    case "removed":
      return { title: `${who} removed ${sum} to pay` };
    case "back":
      return { title: `${who} put ${sum} to pay back` };
    default:
      return {
        title: `${who} changed what is to pay to ${sum}`,
        detail: day ? `By ${dayWords(day)}` : undefined,
      };
  }
}

/** "They asked us to stop messages on WhatsApp" (stop_line.py). */
function stopText(
  who: string,
  stop: NonNullable<LeadEvent["stop"]>,
): { title: string; detail?: string } | null {
  const { did, channel, said_on: saidOn, noted } = stop;
  const messages =
    channel === "Email"
      ? "emails"
      : channel
        ? `messages on ${channel}`
        : "messages";
  const detail = stop.how ?? undefined;
  switch (did) {
    case "not_a_stop":
      return {
        title: `${who} tapped “Not a stop”${channel ? ` on ${channel}` : ""}`,
        detail: "Automatic messages may go again",
      };
    case "stopped_offers":
      return { title: `They stopped our offers on ${channel ?? "WhatsApp"}` };
    case "yes_again":
      return noted
        ? { title: `${who} noted that they agree to ${messages}`, detail }
        : { title: `They came back: ${messages} are fine again` };
    case "stopped":
      if (noted)
        return { title: `${who} noted that they want no ${messages}`, detail };
      if (saidOn)
        return {
          title: `${upperFirst(messages)} stopped too`,
          detail: `They asked us to stop on ${saidOn}`,
        };
      return {
        title: `They asked us to stop ${messages}`,
        detail: stop.auto_only
          ? "Automatic messages stopped. A person can still write."
          : undefined,
      };
    default:
      return null;
  }
}

export function eventText(event: LeadEvent): {
  title: string;
  detail?: string;
} {
  // Who did it, in words a seller reads at once (tester report 211, production
  // 1.58, 14 Nov 2026: "The desk changed city, and it is not clear who the desk
  // is"). No person: the app did it (the lead rules, a website form, an import
  // or a connected app); a person whose name we can't read: a teammate.
  const who =
    event.actor_name ?? (event.actor_person_id ? "A teammate" : "Sales XRay");
  const stop = event.stop ? stopText(who, event.stop) : null;
  if (stop) return stop;
  switch (event.kind) {
    case "captured":
      // "Added by hand" says it all; every other source is a place.
      return {
        title:
          event.source_label === "Added by hand"
            ? event.source_label
            : `Came in from ${event.source_label ?? "a source"}`,
      };
    case "repeat":
      // A Cold lead who enquires is back on Inbound (competitor teardown 23).
      return {
        title: `Enquired again · ${event.source_label ?? "a source"}`,
        detail: event.to_inbound
          ? "Same phone number: back on Inbound, on this lead."
          : "Same phone number: kept on this lead, not a new one.",
      };
    case "assigned":
      return event.owner_name
        ? {
            title: `Assigned to ${event.owner_name}`,
            detail:
              ownerNote(
                event.allocation_reason,
                event.owner_name === "you",
                event.actor_name === "You",
              ) ?? undefined,
          }
        : {
            title: "Waiting for an owner",
            detail: ownerNote(event.allocation_reason) ?? undefined,
          };
    case "reassigned":
      return {
        title: `Reassigned from ${event.previous_owner_name ?? "nobody"} to ${event.owner_name ?? "nobody"}`,
        detail:
          ownerNote(
            event.allocation_reason,
            event.owner_name === "you",
            event.actor_name === "You",
          ) ?? undefined,
      };
    case "result": {
      // A date that has gone by is no longer what comes next.
      const next = event.next_action_at
        ? ` · ${new Date(event.next_action_at) < new Date() ? "follow-up was" : "next"} ${when(event.next_action_at)}`
        : "";
      return event.connected
        ? {
            title: `${who} talked to them: ${event.stage_label ?? ""}${next}`,
            detail:
              [event.outcome_reason_label, priceLine(event.price), event.note]
                .filter(Boolean)
                .join(" · ") || undefined,
          }
        : {
            title: `${who}: not connected, ${(event.reason_label ?? "").toLowerCase()}${next}`,
            detail: event.note ?? undefined,
          };
    }
    case "call":
      if (event.mistake)
        return { title: "Called by mistake", detail: `${who} · Not counted` };
      if (event.via === "dialler_recording")
        return {
          title: `${who} had a sales call${event.duration_seconds ? ` · ${lengthWords(event.duration_seconds)}` : ""}`,
          detail: event.recording
            ? "From the phone dialler · recorded"
            : "From the phone dialler",
        };
      if (event.via === "phone" || event.confirmation) {
        // Its recording joined this call (owner, 22 Oct 2026): one row, with the Report link.
        const text = phoneCallText(event, who);
        return event.recording
          ? { title: text.title, detail: "From the phone dialer · recorded" }
          : text;
      }
      if (event.recording) return { title: `${who} added the call recording` };
      // A Call-button dial: nothing here says the call went through, and its
      // seconds were time away from the app (seller Flow 1, F2, 13 Nov 2026:
      // "called · 7s" for a back-out from the dialler; honest numbers).
      if (event.estimated && !event.simulated)
        return { title: `${who} dialled` };
      return {
        title: `${who} ${event.simulated ? "made a sample call" : "called"}${
          event.duration_seconds
            ? ` · ${lengthWords(event.duration_seconds)}`
            : ""
        }`,
      };
    case "edited":
      // Their own act, told by the company's shop or site: nobody here did it.
      if (event.signal === "pay_click") return { title: "Clicked to pay" };
      // An after-call answer its seller took back (31 Oct 2026).
      if ((event.changed ?? []).includes("call_answer"))
        return {
          title: `${who} undid the call's answer`,
          detail: event.stage_label
            ? `Back to ${event.stage_label}`
            : undefined,
        };
      // The price that came up, corrected or taken off (price-talk.ts).
      if (event.price)
        return event.price.said === "removed"
          ? { title: `${who} took the price off` }
          : {
              title: `${who} changed the price`,
              detail: priceLine(event.price) ?? undefined,
            };
      if (event.money) return moneyText(who, event.money);
      if (event.sale) return saleText(who, event.sale);
      if (event.special) return specialText(who, event.special);
      if (event.worth)
        return event.worth.amount || event.worth.pieces
          ? {
              title: `${who} said what it may bring`,
              detail: event.worth.amount
                ? inr(event.worth.amount)
                : piecesWord(event.worth.pieces!),
            }
          : { title: `${who} took off what it may bring` };
      if (event.refund)
        return {
          title: `${who} gave ${event.refund.amount ? inr(event.refund.amount) : "money"} back`,
          detail:
            [`${inr(event.refund.left)} stays`, event.note]
              .filter(Boolean)
              .join(" · ") || undefined,
        };
      return {
        title: `${who} changed ${(event.changed ?? [])
          .map((name) => changedWord(name))
          .join(", ")}`,
      };
    case "note":
      return { title: `${who} added a note`, detail: event.note ?? undefined };
    case "message":
      return {
        title: `${who} ${
          // One that failed was never sent (live app, 18 Dec 2026: "sent a
          // WhatsApp" over "Failed").
          event.touch?.status === "failed" || event.touch?.status === "expired"
            ? "tried to send"
            : "sent"
        } ${event.channel === "SMS" ? "an SMS" : "a WhatsApp"}${
          event.template_label ? ` · ${event.template_label}` : ""
        }`,
      };
    case "stage": {
      if (event.sale) return saleText(who, event.sale, event.stage_label);
      // Lead OS: how it moved (reopen, close, Junk) and why, in plain
      // sentences (owner, 25 Oct 2026: "New → New Lead" was hard to read).
      const to = event.stage_label ?? "a new stage";
      const why = event.outcome_reason_label ?? event.reason_label;
      const detail = [why, event.note].filter(Boolean).join(" · ");
      // A new stage list moved it, not a person (Lead OS, AUT-2218).
      if (event.move_source === "template")
        return {
          title: event.from_label
            ? `Stages updated: ${event.from_label} is now ${to}`
            : `Stages updated: now in ${to}`,
          detail: detail || undefined,
        };
      // A move to Won says what the deal was worth (ph1-13, 1 Nov 2026).
      const worth = event.amount
        ? ` · ${inr(event.amount)}`
        : event.refund?.amount
          ? ` · ${inr(event.refund.amount)} given back`
          : event.refund
            ? " · money given back"
            : "";
      const title =
        event.action === "reopen"
          ? `${who} reopened this lead in ${to}`
          : event.action === "close" || event.action === "reclassify"
            ? `${who} closed this lead as ${to}${worth}`
            : `${who} moved this lead to ${to}${worth}`;
      const was =
        event.from_label && event.from_label !== to
          ? `It was in ${event.from_label}`
          : null;
      return {
        title,
        detail: [was, detail].filter(Boolean).join(" · ") || undefined,
      };
    }
    case "meeting": {
      const at = event.starts_at ? when(event.starts_at) : null;
      const how = event.mode_label ? ` · ${event.mode_label}` : "";
      switch (event.meeting_action) {
        case "scheduled":
          return {
            title: `${who} booked a meeting for ${at ?? "later"}${how}`,
          };
        case "rescheduled":
          return {
            title: `${who} moved the meeting to ${at ?? "a new time"}${how}`,
            detail: event.from_starts_at
              ? `It was ${when(event.from_starts_at)}`
              : undefined,
          };
        case "done":
          return {
            title: "The meeting happened",
            detail: event.note ?? undefined,
          };
        case "missed":
          return {
            title: "They missed the meeting",
            detail: event.note ?? undefined,
          };
        case "cancelled":
          return {
            title: "The meeting was called off",
            detail: event.note ?? undefined,
          };
        default:
          return { title: "Meeting updated" };
      }
    }
    case "scheduled":
      return {
        title: event.next_action_at
          ? `${who} booked the next call for ${when(event.next_action_at)}`
          : `${who} booked the next call`,
      };
    // A task says what it is and what happened to it (22 Dec 2026: these rows
    // read only "Updated").
    case "task": {
      const kind = TASK_KINDS.find((item) => item.key === event.task_kind);
      const what =
        kind && kind.key !== "other" ? `the task “${kind.label}”` : "a task";
      // When it is for belongs to its words, as a booked call's does: under
      // them stands only when this happened ("Due today 2:39 pm · 2:24 pm"
      // read as two times for one thing).
      const due = event.due_at ? when(event.due_at) : null;
      const dueFor = due ? ` for ${due}` : "";
      switch (event.task_action) {
        case "created":
          return { title: `${who} added ${what}${dueFor}` };
        case "done":
          return { title: `${who} finished ${what}` };
        case "undone":
          return { title: `${who} put back ${what}${dueFor}` };
        case "snoozed":
          return { title: `${who} moved ${what}${due ? ` to ${due}` : ""}` };
        case "cancelled":
          return { title: `${who} removed ${what}` };
        // It goes with its lead: to the new owner, or to nobody yet.
        case "reassigned":
          return {
            title: event.owner_name
              ? `${upperFirst(what)}${dueFor} went to ${event.owner_name} with the lead`
              : `${upperFirst(what)}${dueFor} moved with the lead`,
          };
        default:
          return { title: `${who} changed ${what}${dueFor}` };
      }
    }
    default:
      return { title: event.note ?? "Updated" };
  }
}
