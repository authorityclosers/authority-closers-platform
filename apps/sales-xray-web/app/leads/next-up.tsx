"use client";

/**
 * "Call Amber": the next person, by name, with what was said last in one line
 * over the button, and a tap that opens the dialer at once (it only opened the
 * lead, and each call took two green buttons). The lead opens under the dialer,
 * so its question is there on the way back.
 */
import { PhoneCall } from "lucide-react";
import { useEffect, useState } from "react";

import { notify } from "../notice-center";
import { hasIPhoneTools, placeIPhoneCall } from "../shell/iphone-tools";
import {
  dialPhone,
  readNext,
  rememberCall,
  type LeadDetail,
} from "./leads-client";
import { inPhoneApp, startPhoneCall } from "./native-phone";
import styles from "./next-up.module.css";

export type NextUp = Readonly<{ lead: LeadDetail | null; onCall: () => void }>;

/** The next person to call, leaving `skip` out; undefined while it is read,
 *  null when nobody is due. Read again when `version` changes. */
export function useNextLead(
  on: boolean,
  skip: string | null,
  version: number,
): LeadDetail | null | undefined {
  const [next, setNext] = useState<{
    skip: string | null;
    lead: LeadDetail | null;
  } | null>(null);
  useEffect(() => {
    if (!on) return;
    const controller = new AbortController();
    const look = () =>
      void readNext(skip ?? undefined, controller.signal, null, true).then(
        (lead) => {
          if (!controller.signal.aborted)
            setNext({ skip, lead: lead?.phone ? lead : null });
        },
        () => {
          // Without internet the last one known stays.
          if (!controller.signal.aborted)
            setNext((now) => (now?.skip === skip ? now : { skip, lead: null }));
        },
      );
    look();
    window.addEventListener("online", look);
    return () => {
      controller.abort();
      window.removeEventListener("online", look);
    };
  }, [on, skip, version]);
  return next && next.skip === skip ? next.lead : undefined;
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/** What was said last, in one line; else what they asked about. */
export function lastSaid(detail: LeadDetail): string {
  const note = detail.events.find((event) => event.note?.trim())?.note;
  return (
    note?.replace(/\s+/g, " ").trim() ||
    detail.lead.interest?.trim() ||
    (detail.lead.calls ? "No note yet" : "First call")
  );
}

/** Opens the phone's dialer with this lead's number. */
export async function dialLead(detail: LeadDetail): Promise<void> {
  const { lead, phone } = detail;
  if (!phone) return;
  const number = dialPhone(phone);
  if (inPhoneApp()) {
    try {
      await startPhoneCall({
        leadId: lead.lead_id,
        number: phone,
        name: lead.name,
      });
    } catch {
      notify({
        id: "dialer",
        tone: "error",
        title: "Couldn’t open the dialer",
        message: "Check your sign-in and try again.",
      });
    }
    return;
  }
  if (hasIPhoneTools() && (await placeIPhoneCall(lead.lead_id, number))) return;
  rememberCall(lead.lead_id);
  window.location.href = `tel:${number}`;
}

export function CallNextUp({
  next,
  className,
}: {
  next: NextUp;
  className?: string;
}) {
  if (!next.lead) return null;
  return (
    <div className={styles.next}>
      <p className={styles.said}>{lastSaid(next.lead)}</p>
      <button
        type="button"
        className={`${className ?? ""} ${styles.call}`}
        data-sx-feature="call_next_lead"
        aria-label={`Call ${next.lead.lead.name}`}
        onClick={next.onCall}
      >
        <PhoneCall size={20} aria-hidden="true" />
        Call {firstName(next.lead.lead.name)}
      </button>
    </div>
  );
}
