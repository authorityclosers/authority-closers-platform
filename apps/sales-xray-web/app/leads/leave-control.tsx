"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { CalendarOff } from "lucide-react";
import { everyWhileSeen } from "../ui/while-seen";
import { PhoneAction, PhoneLink, PhoneSlot } from "../settings/phone-rows";
import { Button, Field, Panel } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { DidntLoad, useLoadDeadline } from "../ui/didnt-load";
import { commandId } from "./leads-client";
import {
  availabilityWords,
  readMyAvailability,
  saveAvailability,
  type Availability,
  type LeaveChoice,
} from "./leave-client";
import styles from "./leave-control.module.css";

/** The leave sheet, opened on the revision it was asked with. */
export function LeaveForm({
  value,
  self,
  close,
  changed,
}: {
  value: Availability;
  self: boolean;
  close: () => void;
  changed: (value: Availability) => void;
}) {
  const formId = useId();
  const [start, setStart] = useState(
    value.state === "ended" ? value.today : (value.starts_on ?? value.today),
  );
  const [end, setEnd] = useState(
    value.state === "ended" ? "" : (value.ends_on ?? ""),
  );
  const [reason, setReason] = useState(
    value.state === "ended" ? "" : (value.reason ?? ""),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // A dropped response may already have committed. Retry the same choice with its
  // original id; changing the choice creates another id and the revision gate protects it.
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const request = async (choice: LeaveChoice) => {
    if (busy) return;
    const key = JSON.stringify(choice);
    if (attempt.current?.key !== key)
      attempt.current = { key, id: commandId() };
    setBusy(true);
    setError("");
    try {
      changed(await saveAvailability(value, choice, attempt.current.id));
      close();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Availability could not be saved. Try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  const booked = value.state === "scheduled" || value.state === "on_leave";
  return (
    <Sheet
      open
      onClose={() => {
        if (!busy) close();
      }}
      title={self ? "Your leave and availability" : `Leave for ${value.name}`}
      description="Leave dates use India time. Your Taking new leads preference stays as you set it."
      footer={
        <div className={styles.actions}>
          {booked ? (
            <Button
              disabled={busy}
              onClick={() => void request({ status: "available" })}
            >
              {value.state === "scheduled"
                ? "Cancel booked leave"
                : self
                  ? "I'm back (available)"
                  : "Mark available now"}
            </Button>
          ) : null}
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" disabled={busy}>
            {busy
              ? "Saving…"
              : booked
                ? "Update leave dates"
                : "Set as on leave"}
          </Button>
        </div>
      }
    >
      <form
        id={formId}
        className={styles.form}
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          if (!start) {
            setError("Start date is required.");
            return;
          }
          if (end && end < start) {
            setError("End date must be on or after the start date.");
            return;
          }
          void request({
            status: "on_leave",
            starts_on: start,
            ends_on: end || null,
            reason: reason.trim() || null,
          });
        }}
      >
        <p className={styles.status} data-state={value.state}>
          {leaveWords(value)}
        </p>
        <p>
          During leave, automatic assignment skips {self ? "you" : value.name}{" "}
          and routes new leads to available teammates. Leads already assigned
          stay with {self ? "you" : "them"}.
        </p>
        <Field label="Leave start date">
          <input
            type="date"
            required
            value={start}
            disabled={busy}
            onChange={(event) => setStart(event.target.value)}
          />
        </Field>
        <Field
          label="Leave end date"
          hint="Leave blank for indefinite leave. The end date is included."
        >
          <input
            type="date"
            min={start || undefined}
            value={end}
            disabled={busy}
            onChange={(event) => setEnd(event.target.value)}
          />
        </Field>
        <Field label="Leave reason" hint="Optional, up to 200 characters.">
          <input
            maxLength={200}
            value={reason}
            disabled={busy}
            placeholder="Annual leave or sick leave"
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        {error ? (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}

export function LeaveControl({
  value,
  self = false,
  canEdit = false,
  onChanged,
  showLeads = false,
}: {
  value: Availability;
  self?: boolean;
  canEdit?: boolean;
  onChanged: (value: Availability) => void;
  showLeads?: boolean;
}) {
  // Freeze the revision the editor opened with. A background refresh must not
  // silently authorize overwriting a teammate's newer leave decision.
  const [open, setOpen] = useState<Availability | null>(null);
  return (
    <div className={styles.control}>
      <span className={styles.status} data-state={value.state}>
        {leaveWords(value)}
      </span>
      {showLeads ? (
        <Link
          href={`/leads?who=team&side=inbound&stage=open&seller=${encodeURIComponent(value.person_id)}`}
          prefetch={false}
        >
          {value.assigned_leads} open Inbound leads
        </Link>
      ) : null}
      {value.can_edit !== false && (self || canEdit) ? (
        <Button
          onClick={() => setOpen(value)}
          aria-label={`Manage leave for ${self ? "yourself" : value.name}`}
        >
          {value.state === "scheduled" || value.state === "on_leave"
            ? "Manage leave"
            : "Schedule leave"}
        </Button>
      ) : null}
      {open ? (
        <LeaveForm
          value={open}
          self={self}
          close={() => setOpen(null)}
          changed={onChanged}
        />
      ) : null}
    </div>
  );
}

/** "20 Dec": a day of the leave in a row's few words. */
const shortDay = (day: string | null) => {
  const at = day ? new Date(`${day}T00:00:00`) : null;
  return at && !Number.isNaN(at.getTime())
    ? at.toLocaleDateString("en-IN", { day: "numeric", month: "short" })
    : "";
};

/** Where the leave stands, in a row's few words. */
function leaveShort(value: Availability): string {
  if (value.state === "scheduled")
    return `From ${shortDay(value.starts_on)}${value.ends_on ? ` to ${shortDay(value.ends_on)}` : ""}`;
  if (value.state === "on_leave")
    return value.ends_on
      ? `On leave to ${shortDay(value.ends_on)}`
      : "On leave";
  return "None booked";
}

/** The same for someone else's row, whole on its own: "On leave to 24 Dec",
 *  "Leave from 28 Dec to 2 Jan". */
export function leaveLine(value: Availability): string {
  if (value.state === "scheduled")
    return `Leave ${leaveShort(value).replace(/^From/, "from")}`;
  return value.state === "on_leave" ? leaveShort(value) : "";
}

/** Where someone stands, away or not, with its days said as people say them. */
const leaveWords = (value: Availability) =>
  leaveLine(value) || availabilityWords(value);

export function MyLeave({
  onChanged,
  onAvailability,
  row = false,
}: {
  onChanged?: () => void;
  onAvailability?: (value: Availability) => void;
  /** One of the Settings rows: it opens the same sheet. */
  row?: boolean;
}) {
  const [editing, setEditing] = useState<Availability | null>(null);
  const [value, setValue] = useState<Availability | null>(null);
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);
  const late = useLoadDeadline(!value && !failed);
  useEffect(() => {
    const controller = new AbortController();
    const load = () =>
      void readMyAvailability(controller.signal)
        .then((answer) => {
          if (!controller.signal.aborted) {
            setValue(answer);
            setFailed(false);
            onAvailability?.(answer);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) setFailed(true);
        });
    load();
    const stop = everyWhileSeen(load, 60000);
    return () => {
      controller.abort();
      stop();
    };
  }, [version, onAvailability]);
  const took = (answer: Availability) => {
    setValue(answer);
    onAvailability?.(answer);
    onChanged?.();
  };
  if (row) {
    if (failed || late)
      return (
        <PhoneSlot>
          <DidntLoad
            what="Your availability"
            onRetry={() => setVersion((count) => count + 1)}
          />
        </PhoneSlot>
      );
    if (!value || value.can_edit === false)
      return (
        <PhoneLink
          icon={CalendarOff}
          tone="me"
          title="Leave"
          value={value ? leaveShort(value) : null}
        />
      );
    const away = value.state === "scheduled" || value.state === "on_leave";
    return (
      <>
        <PhoneAction
          feature="leads_leave_manage"
          icon={CalendarOff}
          tone="me"
          title="Leave"
          sub={
            away
              ? [leaveShort(value), value.reason].filter(Boolean).join(" · ")
              : undefined
          }
          value={away ? null : leaveShort(value)}
          label={`Manage leave for yourself: ${leaveWords(value)}`}
          onTap={() => setEditing(value)}
        />
        {editing ? (
          <LeaveForm
            value={editing}
            self
            close={() => setEditing(null)}
            changed={took}
          />
        ) : null}
      </>
    );
  }
  return (
    <Panel title="Leave and availability">
      {failed || late ? (
        <DidntLoad
          what="Your availability"
          onRetry={() => setVersion((count) => count + 1)}
        />
      ) : value ? (
        <>
          {value.state === "on_leave" ? (
            <p className={styles.said}>
              You are on leave. New leads go to your teammates.
            </p>
          ) : null}
          {value.reason &&
          (value.state === "scheduled" || value.state === "on_leave") ? (
            <p className={styles.said}>{value.reason}</p>
          ) : null}
          <LeaveControl value={value} self onChanged={took} />
        </>
      ) : (
        <p role="status" className={styles.said}>
          Loading your availability…
        </p>
      )}
    </Panel>
  );
}
