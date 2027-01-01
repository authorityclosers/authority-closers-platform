"use client";

/**
 * May we call, may we write: what this person said to each, on the lead's own
 * page. One row with both answers; a tap opens the one sheet that notes a new
 * one. A stop stays: nobody changes it here.
 */

import { Phone } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { HeroCall, WhatsAppMark } from "../dashboard/hero-call";
import { Sheet } from "../ui/sheet";
import {
  commandId,
  LeadsError,
  type CallsClosed,
  type LeadDetail,
  type LeadPermit,
  type PermitLine,
  type PermitState,
} from "./leads-client";
import {
  notePermit,
  STATE_WORDS,
  type PermitAnswer,
  type PermitChannel,
} from "./permission-client";
import { dayWords, today, whenWords } from "./money/money-words";
import money from "./money/person-sheet.module.css";
import styles from "./permission.module.css";

const NAME: Record<PermitChannel, string> = {
  call: "Phone call",
  whatsapp: "WhatsApp",
};
/** Good to go, waiting, or closed: the word's colour. */
const TONE: Record<PermitState, string | undefined> = {
  not_asked: undefined,
  asked: "wait",
  yes: "yes",
  no: "no",
  stop: "no",
};

/** A new seller who may not call yet: one kind sentence, and the way on. */
export function CallsClosedNote({ closed }: { closed: CallsClosed }) {
  return (
    <div className={styles.closed} role="status">
      <p>{closed.words}</p>
      <Link
        className={money.go}
        href={closed.href}
        data-sx-feature="calls_closed_learn"
      >
        {closed.label}
      </Link>
    </div>
  );
}

/** Why there is no Call button on this lead. */
export function NoCalls({ permit }: { permit: LeadPermit }) {
  return (
    <p className={styles.noCalls}>
      {permit.call.state === "stop"
        ? "They asked us to stop calling."
        : "They said no to calls."}
    </p>
  );
}

export function PermitRow({
  detail,
  onChanged,
}: {
  detail: LeadDetail;
  onChanged: (next: LeadDetail) => void;
}) {
  const [at, setAt] = useState<PermitChannel | null>(null);
  // The sheet's words stay while it slides away.
  const [last, setLast] = useState<PermitChannel>("call");
  const permit = detail.permit;
  if (!permit) return null;
  const channels: PermitChannel[] = ["call", "whatsapp"];
  return (
    <div className={styles.row}>
      {channels.map((channel) => (
        <button
          key={channel}
          type="button"
          aria-haspopup="dialog"
          aria-label={`${NAME[channel]}: ${STATE_WORDS[permit[channel].state]}`}
          data-sx-feature={
            channel === "call" ? "lead_permit_call" : "lead_permit_whatsapp"
          }
          onClick={() => {
            setLast(channel);
            setAt(channel);
          }}
        >
          {channel === "call" ? (
            <Phone size={18} aria-hidden="true" />
          ) : (
            <span className={styles.mark}>
              <WhatsAppMark />
            </span>
          )}
          <span>
            <small>{NAME[channel]}</small>
            <b data-tone={TONE[permit[channel].state]}>
              {STATE_WORDS[permit[channel].state]}
            </b>
          </span>
        </button>
      ))}
      <Sheet
        open={at !== null}
        onClose={() => setAt(null)}
        title={last === "call" ? "May we call?" : "May we WhatsApp?"}
        data-sx-feature="lead_permit_sheet"
      >
        <Answer
          key={`${last}:${permit[last].state}:${permit[last].noted_at ?? ""}`}
          leadId={detail.lead.lead_id}
          channel={last}
          line={permit[last]}
          canNote={permit.can_note}
          onSaved={(next) => {
            setAt(null);
            onChanged(next);
          }}
        />
      </Sheet>
    </div>
  );
}

/** "On a call, 3 Jan, noted by Asha". */
const saidWords = (line: PermitLine) =>
  [
    line.how,
    line.said_on ? dayWords(line.said_on) : null,
    line.by ? `noted by ${line.by}` : null,
  ]
    .filter(Boolean)
    .join(", ");

const HOWS = ["On a call", "On WhatsApp", "On Instagram", "Face to face"];
const PICKS: PermitAnswer["state"][] = ["asked", "yes", "no", "stop"];

function Answer({
  leadId,
  channel,
  line,
  canNote,
  onSaved,
}: {
  leadId: string;
  channel: PermitChannel;
  line: PermitLine;
  canNote: boolean;
  onSaved: (next: LeadDetail) => void;
}) {
  const [pick, setPick] = useState<PermitAnswer["state"] | null>(null);
  const [how, setHow] = useState("");
  const [day, setDay] = useState(today());
  const [callAt, setCallAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [fault, setFault] = useState<string | null>(null);
  // One try's own mark: a tap again after a lost answer is done once.
  const [mark] = useState(commandId);
  const save = async () => {
    if (!pick || busy) return;
    if (pick === "yes" && how.trim().length < 4) {
      setFault("Say where they said yes.");
      return;
    }
    setBusy(true);
    setFault(null);
    try {
      onSaved(
        await notePermit(
          leadId,
          {
            channel,
            state: pick,
            how: how.trim() || null,
            said_on: day || null,
            call_at:
              channel === "call" && pick === "yes" && callAt
                ? new Date(callAt).toISOString()
                : null,
          },
          mark,
        ),
      );
    } catch (error) {
      setFault(
        error instanceof LeadsError ? error.message : "Not saved. Try again.",
      );
      setBusy(false);
    }
  };
  const said = saidWords(line);
  const answered = line.state === "yes" || line.state === "no";
  return (
    <div className={`${money.view} ${styles.answer}`}>
      <div className={styles.now}>
        <b data-tone={TONE[line.state]}>{STATE_WORDS[line.state]}</b>
        {said ? <p>{said}</p> : null}
        {line.call_at ? (
          <p>
            Good time to call:{" "}
            {new Date(line.call_at).toLocaleString("en-IN", {
              day: "numeric",
              month: "short",
              hour: "numeric",
              minute: "2-digit",
              hour12: true,
              timeZone: "Asia/Kolkata",
            })}
          </p>
        ) : null}
        {!line.said_on && line.noted_at ? (
          <p>{whenWords(line.noted_at)}</p>
        ) : null}
      </div>
      {line.state === "stop" ? (
        <p className={money.note}>
          {channel === "call"
            ? "Nobody can call them. This stays."
            : "Nobody can write to them. Only their own new message opens it."}
        </p>
      ) : !canNote ? (
        <p className={money.note}>The lead’s owner or a manager notes it.</p>
      ) : (
        <>
          <div
            className={money.steps}
            role="group"
            aria-label="What they said now"
          >
            {PICKS.filter((state) => state !== "asked" || !answered)
              .filter((state) => state !== line.state)
              .map((state) => (
                <button
                  key={state}
                  type="button"
                  aria-pressed={pick === state}
                  data-sx-feature="lead_permit_pick"
                  onClick={() => {
                    setPick(state);
                    setFault(null);
                  }}
                >
                  {state === "asked"
                    ? "I asked"
                    : state === "stop"
                      ? "Stop"
                      : STATE_WORDS[state]}
                </button>
              ))}
          </div>
          {pick === "yes" ? (
            <>
              <div className={money.field}>
                <span id="permit-how">Where they said it</span>
                <div className={styles.hows}>
                  {HOWS.map((word) => (
                    <button
                      key={word}
                      type="button"
                      aria-pressed={how === word}
                      data-sx-feature="lead_permit_how"
                      onClick={() => {
                        setHow(word);
                        setFault(null);
                      }}
                    >
                      {word}
                    </button>
                  ))}
                </div>
                <input
                  value={how}
                  maxLength={200}
                  aria-labelledby="permit-how"
                  placeholder="Or in your words"
                  onChange={(event) => setHow(event.target.value)}
                />
              </div>
              <label className={money.field}>
                <span>Day</span>
                <input
                  type="date"
                  value={day}
                  max={today()}
                  onChange={(event) => setDay(event.target.value)}
                />
              </label>
              {channel === "call" ? (
                <label className={money.field}>
                  <span>A good time to call, if they gave one</span>
                  <input
                    type="datetime-local"
                    value={callAt}
                    onChange={(event) => setCallAt(event.target.value)}
                  />
                </label>
              ) : null}
            </>
          ) : pick === "stop" ? (
            <p className={money.note}>
              {channel === "call"
                ? "Nobody can call them after this. You can’t take it back."
                : "Nobody can write to them after this. You can’t take it back."}
            </p>
          ) : null}
          {fault ? (
            <p className={money.note} data-tone="late" role="alert">
              {fault}
            </p>
          ) : null}
          {pick ? (
            <HeroCall
              phone={false}
              disabled={busy}
              aria-busy={busy || undefined}
              data-sx-feature="lead_permit_save"
              onClick={() => void save()}
            >
              {busy ? "Saving…" : pick === "stop" ? "Stop for good" : "Save"}
            </HeroCall>
          ) : null}
        </>
      )}
    </div>
  );
}
