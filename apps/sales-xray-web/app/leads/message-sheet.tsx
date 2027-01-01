"use client";

/**
 * Message a lead on WhatsApp or SMS with a ready, name-filled message
 * (Privyr's quick responses, NeoDove's after-call templates; UX study item 2).
 * The seller reads it, changes it if they like, and it opens in their own
 * WhatsApp or Messages app with the text ready. The lead's history gets
 * "Sent a WhatsApp · Tried calling"; the text itself is never stored.
 */

import { MessageSquareText } from "lucide-react";
import { createContext, useState } from "react";

import { notify } from "../notice-center";
import { ActionSheet } from "./action-sheet";
import {
  displayPhone,
  fillTemplate,
  firstName,
  heldByLimits,
  logMessage,
  smsHref,
  whatsappHref,
  type Channel,
  type LeadDetail,
  type MessageTemplate,
  type OutreachGuard,
} from "./leads-client";
import { isHeld, SendGuard, useOutreach } from "./outreach";
import { buzz } from "./native-phone";
import { useSayCheck } from "./say/use-say-check";
import { WhatsAppGlyph } from "./whatsapp-glyph";
import styles from "./message-sheet.module.css";

// Kept as a re-export for existing composers; the list imports the small context.
export { MessageSetup } from "./message-context";

/** The ready message for a follow-up whose time has passed. */
const MISSED_FOLLOW_UP = "missed_follow_up";

/** Opens the composer for the open lead, starting with a ready message. */
export const OpenMessage = createContext<
  ((preset?: string | null) => void) | null
>(null);

export type MessageTarget = {
  leadId: string;
  name: string;
  phone: string;
  interest: string | null;
};

export function MessageSheet({
  open,
  target,
  templates,
  myName,
  org,
  preset,
  late = false,
  channel: initialChannel = "whatsapp",
  manager = false,
  outreach = null,
  holds = false,
  onClose,
  onLogged,
  onHeld,
  onFollowUp,
  workSlot,
}: {
  /** Held for this seller: book the next call for when it is OK again. */
  onFollowUp?: (at: Date) => Promise<void>;
  /** The first moment the team works from a time: the follow-up's slot. */
  workSlot?: (at: Date) => Date;
  /** An owner, admin or manager: may send past a hold once, with a reason. */
  manager?: boolean;
  /** The lead's own counter (its main channel), shown until this channel's is read. */
  outreach?: OutreachGuard | null;
  /** Words are held against the founder's approved prices first (say/). */
  holds?: boolean;
  /** The send was held by the outreach limits: read the lead again. */
  onHeld?: () => void;
  open: boolean;
  target: MessageTarget | null;
  templates: MessageTemplate[];
  myName: string;
  org: string;
  /** The ready message to start with, such as "missed_call" after a missed call. */
  preset?: string | null;
  /** The follow-up's time has passed: the message that says sorry leads. */
  late?: boolean;
  /** The channel the person tapped (WhatsApp or SMS). */
  channel?: Channel;
  onClose: () => void;
  onLogged?: (next: LeadDetail) => void;
}) {
  const fill = (template: MessageTemplate | undefined) =>
    template && target
      ? fillTemplate(template.text, {
          leadName: target.name,
          myName,
          org,
          interest: target.interest,
        })
      : "";
  const ready = late
    ? [...templates].sort(
        (a, b) =>
          Number(b.key === MISSED_FOLLOW_UP) -
          Number(a.key === MISSED_FOLLOW_UP),
      )
    : templates;
  const first = ready.find((template) => template.key === preset) ?? ready[0];
  const [channel, setChannel] = useState<Channel>(initialChannel);
  const [picked, setPicked] = useState<string | null>(first?.key ?? null);
  const chosen = templates.find((template) => template.key === picked);
  // What the seller changed stays with its ready message: a look at another
  // one and back keeps it. A tap on the picked one gives its own words back.
  const [changed, setChanged] = useState<Record<string, string | undefined>>(
    {},
  );
  const text = changed[picked ?? ""] ?? fill(chosen);
  const write = (key: string | null, words?: string) =>
    setChanged((now) => ({ ...now, [key ?? ""]: words }));
  const edited = !!chosen && text.trim() !== fill(chosen).trim();
  // The counter for this channel before the send (v1.95): read when it opens.
  const { guard, reload, checking } = useOutreach(
    open && target ? target.leadId : null,
    channel,
    outreach,
  );

  const [asItIs, setAsItIs] = useState<string | null>(null);
  const said = useSayCheck(
    holds && open && target ? target.leadId : null,
    text.trim(),
  );
  // The owner's tap counts for the words he read, not for the next ones.
  const stops = Boolean(said.held) && asItIs !== text;
  const waits = checking || said.checking;

  if (!target) return null;
  // Held: no message to write while nobody may send it (v1.95 judge: a live
  // composer under a hold was a dead end), and for a manager the reasons
  // first, the message once it is allowed (judge round 2: the templates and
  // the box pushed Send anyway below the fold).
  const held = isHeld(guard);
  const href =
    channel === "whatsapp"
      ? whatsappHref(target.phone, text.trim())
      : smsHref(target.phone, text.trim());

  const sent = () => {
    buzz("done");
    void logMessage(target.leadId, {
      channel,
      template: picked,
      edited: edited || !picked,
    })
      .then((next) => onLogged?.(next))
      .catch((problem: unknown) => {
        // Held by the outreach limits after all (it changed meanwhile).
        if (!heldByLimits(problem)) return;
        notify({
          id: "outreach-held",
          tone: "info",
          title: (problem as Error).message,
        });
        reload();
        onHeld?.();
      });
    // Leave the sheet up for a moment, so coming back shows where you were.
    window.setTimeout(onClose, 400);
  };

  return (
    <ActionSheet
      open={open}
      title={`Message ${firstName(target.name) === "there" ? target.name : firstName(target.name)}`}
      sub={displayPhone(target.phone)}
      onClose={onClose}
    >
      <div className={styles.body}>
        <div className={styles.channels} role="group" aria-label="Send with">
          <button
            type="button"
            aria-pressed={channel === "whatsapp"}
            data-channel="whatsapp"
            onClick={() => setChannel("whatsapp")}
          >
            <WhatsAppGlyph size={18} />
            WhatsApp
          </button>
          <button
            type="button"
            aria-pressed={channel === "sms"}
            data-channel="sms"
            onClick={() => setChannel("sms")}
          >
            <MessageSquareText size={16} aria-hidden="true" />
            SMS
          </button>
        </div>
        {held ? null : (
          <>
            <div
              className={styles.templates}
              role="group"
              aria-label="Ready messages"
            >
              {ready.map((template) => (
                <button
                  key={template.key}
                  type="button"
                  className={styles.template}
                  aria-pressed={picked === template.key}
                  title={template.label}
                  onClick={() => {
                    if (picked === template.key) write(template.key);
                    setPicked(template.key);
                  }}
                >
                  {template.label}
                </button>
              ))}
            </div>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Your message</span>
              <textarea
                rows={5}
                value={text}
                maxLength={1000}
                onChange={(event) => write(picked, event.target.value)}
              />
            </label>
            {said.held ? (
              <div className={styles.wrong} role="alert">
                <p>{said.held}</p>
                {said.canGo ? (
                  <button
                    type="button"
                    data-sx-feature="say_held_as_it_is"
                    aria-pressed={!stops}
                    onClick={() => setAsItIs(stops ? text : null)}
                  >
                    Send as it is
                  </button>
                ) : null}
              </div>
            ) : null}
            <p className={styles.hint}>
              Opens your own {channel === "whatsapp" ? "WhatsApp" : "Messages"}{" "}
              with this text. Sales XRay notes only that you sent it.
            </p>
          </>
        )}
        <SendGuard
          leadId={target.leadId}
          name={target.name}
          guard={guard}
          manager={manager}
          onPassed={reload}
          onFollowUp={onFollowUp}
          workSlot={workSlot}
        >
          <div className={styles.foot}>
            <a
              className={styles.send}
              data-channel={channel}
              href={href}
              target={channel === "whatsapp" ? "_blank" : undefined}
              rel="noreferrer"
              aria-disabled={!text.trim() || waits || stops || undefined}
              aria-busy={waits || undefined}
              onClick={(event) => {
                // Not before this channel's limits are read (PR #663 review: a
                // held send must not open WhatsApp while its guard loads).
                if (!text.trim() || waits || stops) {
                  event.preventDefault();
                  return;
                }
                sent();
              }}
            >
              {channel === "whatsapp" ? (
                <WhatsAppGlyph size={20} />
              ) : (
                <MessageSquareText size={18} aria-hidden="true" />
              )}
              {waits
                ? "Checking…"
                : channel === "whatsapp"
                  ? "Open WhatsApp"
                  : "Open Messages"}
            </a>
          </div>
        </SendGuard>
      </div>
    </ActionSheet>
  );
}
