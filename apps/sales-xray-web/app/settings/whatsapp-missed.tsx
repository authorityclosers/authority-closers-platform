"use client";

/**
 * New leads who got no first message lately. The row stands where the first
 * message is set up and counts them; its screen lists them, and a person sends
 * each one theirs. Nothing here goes out by itself: every tap is the lead's own
 * WhatsApp send, with its checks (a yes, the template, the limits).
 */
import { Check, UserRound, UserRoundX } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { LeadsError, when } from "../leads/leads-client";
import {
  waAnswer,
  waCall,
  type WaConversation,
  type WaMissedLeads,
  type WaNumber,
  type WaTemplate,
} from "../leads/whatsapp-client";
import { ReachLine } from "../leads/whatsapp-reach";
import styles from "../leads/whatsapp-reach.module.css";
import { Empty } from "../ui/kit";
import { appHref } from "./app-screen-links";
import { PhoneFold, PhoneLink, PhoneRows, PhoneRowsGhost } from "./phone-rows";

const words = (reason: unknown) =>
  reason instanceof LeadsError
    ? reason.message
    : "Check your connection and try again.";

/** "12 new leads got no first message", and why most of them didn't. */
export function MissedRow({ number }: { number: WaNumber }) {
  const missed = number.missed;
  if (!missed?.count) return null;
  return (
    <PhoneRows name="Missed">
      <PhoneLink
        icon={UserRoundX}
        tone="problem"
        title={
          missed.count === 1
            ? "1 new lead got no first message"
            : `${missed.count} new leads got no first message`
        }
        sub={`Last ${missed.days} days · ${missed.reasons
          .slice(0, 2)
          .map((item) =>
            missed.reasons.length > 1
              ? `${item.words} (${item.count})`
              : item.words,
          )
          .join(" · ")}`}
        href={`${appHref("whatsapp")}/missed`}
        feature="settings_whatsapp_missed_open"
      />
    </PhoneRows>
  );
}

type Lead = WaMissedLeads["leads"][number];

function MissedLead({
  lead,
  number,
  template,
  open,
}: {
  lead: Lead;
  number: WaNumber;
  template: WaTemplate | undefined;
  /** This number can message leads now. */
  open: boolean;
}) {
  const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const first = number.autoReplies.firstReply;
  // One message, one id: a second tap after a lost answer, or another manager's
  // tap on the same list, never sends it twice.
  const command = useRef<string | null>(lead.commandId ?? null);
  const send = async () => {
    setState("busy");
    setError(null);
    command.current ??= crypto.randomUUID();
    try {
      const { body, refused } = await waAnswer<WaConversation>(
        `/leads/${lead.leadId}/whatsapp`,
        {
          method: "POST",
          body: JSON.stringify({
            commandId: command.current,
            numberId: number.id,
            template: first.template,
            language: first.language,
            values: lead.values,
            ...(template?.file ? { mediaId: first.mediaId } : {}),
          }),
        },
      );
      if (refused) {
        command.current = null;
        setError(
          body.messages.filter((item) => item.direction === "out").at(-1)
            ?.error ?? "WhatsApp didn’t take it.",
        );
        setState("idle");
      } else setState("sent");
    } catch (reason) {
      setError(words(reason));
      setState("idle");
    }
  };
  const about = [
    when(lead.at),
    lead.contacted ? "Someone reached them since" : null,
    open && lead.needsYes
      ? `${lead.reason}, no yes to WhatsApp yet`
      : lead.reason,
  ].filter(Boolean);
  return (
    <PhoneFold
      icon={UserRound}
      tone="leads"
      title={lead.name}
      sub={error ?? about.join(" · ")}
      control={
        state === "sent" ? (
          <span className={styles.sent} role="status">
            <Check size={16} aria-hidden="true" />
            Sent
          </span>
        ) : open && lead.ready ? (
          <button
            type="button"
            className={styles.send}
            disabled={state === "busy"}
            aria-label={`Send ${lead.name} the first message`}
            data-sx-feature="settings_whatsapp_missed_send"
            onClick={() => void send()}
          >
            {state === "busy" ? "Sending…" : "Send"}
          </button>
        ) : (
          <Link
            className={styles.send}
            href={`/leads?lead=${encodeURIComponent(lead.leadId)}`}
            aria-label={`Open ${lead.name}`}
            data-sx-feature="settings_whatsapp_missed_lead"
          >
            Open
          </Link>
        )
      }
    />
  );
}

/** Causes that hold back only what goes out by itself. */
const PEOPLE_CAN = new Set(["people_only", "hours"]);

export function MissedLeads({
  number,
  templates,
}: {
  number: WaNumber;
  templates: WaTemplate[];
}) {
  const [list, setList] = useState<WaMissedLeads | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    waCall<WaMissedLeads>(`/whatsapp/numbers/${number.id}/missed`).then(
      (next) => {
        if (!live) return;
        setFailed(null);
        setList(next);
      },
      (reason: unknown) => live && setFailed(words(reason)),
    );
    return () => {
      live = false;
    };
  }, [number.id, tries]);
  if (!list)
    return failed ? (
      <Empty
        data-sx-feature="settings_whatsapp_missed_again"
        icon={UserRoundX}
        title={failed}
        action={{
          label: "Try again",
          onClick: () => setTries((count) => count + 1),
        }}
      />
    ) : (
      <PhoneRowsGhost rows={[4]} label="Loading leads" />
    );
  if (!list.leads.length)
    return (
      <Empty icon={Check} title="Every new lead got their first message" />
    );
  const first = number.autoReplies.firstReply;
  const template = templates.find(
    (item) => item.name === first.template && item.language === first.language,
  );
  const open = !number.blocks?.some((block) => !PEOPLE_CAN.has(block.key));
  return (
    <>
      <ReachLine number={number} />
      <PhoneRows name="Leads without a first message">
        {list.leads.map((lead) => (
          <MissedLead
            key={lead.leadId}
            lead={lead}
            number={number}
            template={template}
            open={open}
          />
        ))}
      </PhoneRows>
    </>
  );
}
