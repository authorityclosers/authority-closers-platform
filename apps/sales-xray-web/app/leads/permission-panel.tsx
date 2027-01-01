"use client";

/**
 * Settings, Lead rules: ask people before calling them. Off until the owner
 * switches it on; then Start calling takes everyone but a no, or a yes only.
 * Answers a company already has come in from a file, seen before they are kept.
 */

import { FileSpreadsheet, PhoneCall } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { HeroCall } from "../dashboard/hero-call";
import { displayName } from "../display-name";
import { notify } from "../notice-center";
import card from "../organisation/setup/lead-split.module.css";
import { OnOff } from "../organisation/setup/on-off";
import { PhoneFold, PhoneRows } from "../settings/phone-rows";
import { Sheet } from "../ui/sheet";
import { LeadsError } from "./leads-client";
import money from "./money/person-sheet.module.css";
import {
  readPermission,
  savePermission,
  sendPermitFile,
  STATE_WORDS,
  type PermissionRule,
  type PermitFileRead,
  type PermitFileRow,
} from "./permission-client";
import styles from "./permission.module.css";

const sayFailed = (title: string, error: unknown) =>
  notify({
    id: "permission-failed",
    tone: "error",
    title,
    message:
      error instanceof LeadsError ? error.message : "Try again in a moment.",
  });

export function PermissionPanel({ desk = false }: { desk?: boolean }) {
  const [rule, setRule] = useState<PermissionRule | null>(null);
  const [busy, setBusy] = useState(false);
  const [filling, setFilling] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    readPermission(controller.signal).then(
      (next) => {
        if (typeof next?.on === "boolean") setRule(next);
      },
      // An older server has none: the page is as it was.
      () => undefined,
    );
    return () => controller.abort();
  }, []);
  if (!rule || (!rule.on && !rule.can_set)) return null;
  const save = async (next: Partial<Pick<PermissionRule, "on" | "calls">>) => {
    if (busy) return;
    setBusy(true);
    try {
      setRule(await savePermission(next));
    } catch (error) {
      sayFailed("Not saved", error);
    } finally {
      setBusy(false);
    }
  };
  const turn = (
    <OnOff
      label="Ask before calling"
      on={rule.on}
      disabled={!rule.can_set || busy}
      feature="permission_on"
      onChange={(on) => void save({ on })}
    />
  );
  const inside = rule.on ? (
    <div className={styles.rule}>
      <div className={money.field}>
        <span id="permission-calls">Start calling takes</span>
        <div
          className={money.steps}
          role="group"
          aria-labelledby="permission-calls"
        >
          {(
            [
              ["open", "Yes and not asked"],
              ["only_yes", "Only yes"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={rule.calls === key}
              disabled={!rule.can_set || busy}
              data-sx-feature="permission_calls"
              onClick={() => void save({ calls: key })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {rule.can_fill ? (
        <button
          type="button"
          className={money.quiet}
          data-sx-feature="permission_file_open"
          onClick={() => setFilling(true)}
        >
          <FileSpreadsheet size={18} aria-hidden="true" />
          Fill from a file
        </button>
      ) : null}
    </div>
  ) : null;
  const sheet = (
    <Sheet
      open={filling}
      onClose={() => setFilling(false)}
      title="Fill from a file"
      data-sx-feature="permission_file"
    >
      <FileFill onDone={() => setFilling(false)} />
    </Sheet>
  );
  if (!desk)
    return (
      <>
        <PhoneRows name="Ask before calling">
          <PhoneFold
            icon={PhoneCall}
            tone="leads"
            title="Ask before calling"
            control={turn}
            open={rule.on}
          >
            {inside}
          </PhoneFold>
        </PhoneRows>
        {sheet}
      </>
    );
  return (
    <section className={card.card} aria-labelledby="permission-title">
      <div className={card.head}>
        <h3 id="permission-title" className={card.title}>
          Ask before calling
        </h3>
        {turn}
      </div>
      <p className={card.sub}>
        Each lead shows if they said yes to a call. A no is never called.
      </p>
      {inside}
      {sheet}
    </section>
  );
}

const FATE: Record<PermitFileRow["fate"], string> = {
  new: "will be noted",
  same: "same as now",
  stop: "asked to stop, stays",
  second: "for a second number, not noted",
  not_here: "not in your leads",
  nothing: "no answer in the file",
  fault: "can’t be read",
};
const ORDER = Object.keys(FATE) as PermitFileRow["fate"][];
const SHOWN = 30;

const answers = (row: PermitFileRow) =>
  [
    row.call ? `Call: ${STATE_WORDS[row.call]}` : null,
    row.whatsapp ? `WhatsApp: ${STATE_WORDS[row.whatsapp]}` : null,
  ]
    .filter(Boolean)
    .join(", ");

function FileFill({ onDone }: { onDone: () => void }) {
  const pick = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [read, setRead] = useState<PermitFileRead | null>(null);
  const [busy, setBusy] = useState(false);
  const [fault, setFault] = useState<string | null>(null);
  const send = async (from: File, digest: string | null) => {
    setBusy(true);
    setFault(null);
    try {
      const next = await sendPermitFile(from, digest);
      if (!next.saved) {
        setRead(next);
        return;
      }
      const count = next.counts.new ?? 0;
      notify({
        id: "permission-file",
        tone: "success",
        title: `${count} ${count === 1 ? "person" : "people"} noted`,
      });
      onDone();
    } catch (error) {
      if (!digest) setRead(null);
      setFault(
        error instanceof LeadsError
          ? error.message
          : "It didn’t work. Try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  const count = read?.counts.new ?? 0;
  const rows = read
    ? [...read.rows].sort(
        (a, b) => ORDER.indexOf(a.fate) - ORDER.indexOf(b.fate),
      )
    : [];
  return (
    <div className={money.view}>
      <p className={money.note}>
        A column with phone numbers, and “Call permission” or “WhatsApp
        permission” with yes, no, stop or asked. “How” and “When” if you have
        them.
      </p>
      <input
        ref={pick}
        type="file"
        hidden
        accept=".csv,.xlsx,.xls,.tsv,text/csv"
        aria-label="File with their answers"
        onChange={(event) => {
          const next = event.target.files?.[0] ?? null;
          event.target.value = "";
          if (!next) return;
          setFile(next);
          setRead(null);
          void send(next, null);
        }}
      />
      {read ? (
        <>
          <ul className={money.list} aria-label="What the file says">
            {rows.slice(0, SHOWN).map((row) => (
              <li
                key={row.row}
                data-quiet={row.fate === "new" ? undefined : ""}
              >
                <div className={money.row}>
                  <span>
                    <strong>{displayName(row.name)}</strong>
                    <small>
                      {row.note ?? (answers(row) || FATE[row.fate])}
                    </small>
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <p className={money.note}>
            {ORDER.filter((fate) => read.counts[fate])
              .map((fate) => `${read.counts[fate]} ${FATE[fate]}`)
              .join(", ")}
          </p>
        </>
      ) : null}
      {fault ? (
        <p className={money.note} data-tone="late" role="alert">
          {fault}
        </p>
      ) : null}
      {read && count && file ? (
        <HeroCall
          phone={false}
          disabled={busy}
          aria-busy={busy || undefined}
          data-sx-feature="permission_file_save"
          onClick={() => void send(file, read.digest)}
        >
          {busy
            ? "Saving…"
            : `Note ${count} ${count === 1 ? "person" : "people"}`}
        </HeroCall>
      ) : null}
      <button
        type="button"
        className={read && count ? money.quiet : money.go}
        disabled={busy}
        data-sx-feature="permission_file_pick"
        onClick={() => pick.current?.click()}
      >
        {busy && !read
          ? "Reading…"
          : read
            ? "Pick another file"
            : "Pick a file"}
      </button>
    </div>
  );
}
