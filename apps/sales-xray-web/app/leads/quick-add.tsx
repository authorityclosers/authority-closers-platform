"use client";

/**
 * Quick add (owner P0, 23 Oct 2026: "typing to add"): a name, Tab, a number,
 * Enter, and the lead is in; the line empties for the next one. In the table it
 * is the last line, its boxes under Name and Phone; on phones (and an empty
 * list) it sits above the list. A number that is already a lead says so while
 * it is typed, as Add lead does, and the lead rules pick the owner. Rows pasted
 * into it (several cells or lines from a sheet) go to the import instead.
 */

import { Plus } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";

import { displayName } from "../display-name";
import { notify } from "../notice-center";
import { useFlow } from "../telemetry-flows";
import { useDraft } from "./drafts";
import { keptLead } from "./kept-lead";
import { LeadsError, addLead, matchLead, type LeadMatch } from "./leads-client";
import styles from "./leads-table.module.css";

type QuickAdd = {
  name: string;
  phone: string;
  catalogue: string;
  setCatalogue: (value: string) => void;
  setName: (value: string) => void;
  setPhone: (value: string) => void;
  busy: boolean;
  /** Already a lead: why Add waits. */
  hint: string | null;
  canAdd: boolean;
  submit: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onPaste: (event: ClipboardEvent<HTMLInputElement>) => void;
  /** Pasting rows opens the import. */
  takesRows: boolean;
};

/** Rows pasted into quick add: the import reads them (owner P0, 23 Oct 2026). */
export type PasteRows = (text: string) => void;

function useQuickAdd(
  pipeline: string | null,
  onAdded: () => void,
  onPasteRows?: PasteRows,
): [QuickAdd, RefObject<HTMLInputElement | null>] {
  // Kept as drafts: Back, refresh or a closed app never lose them (robot,
  // 1 Nov 2026: 5fc635af, 2ccf3f9f).
  const [name, setName] = useDraft("quick-add:name");
  const [phone, setPhone] = useDraft("quick-add:phone");
  const [catalogue, setCatalogue] = useDraft("quick-add:catalogue");
  const [busy, setBusy] = useState(false);
  const [match, setMatch] = useState<{
    phone: string;
    value: LeadMatch;
  } | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const digits = phone.replace(/\D/g, "").length;
  useEffect(() => {
    if (digits < 10) return;
    const asked = phone;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      matchLead(asked, controller.signal).then(
        (value) => setMatch({ phone: asked, value }),
        () => undefined,
      );
    }, 400);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [phone, digits]);
  const existing =
    match && match.phone === phone && match.value.found ? match.value : null;
  const hint = existing
    ? existing.name
      ? `Already a lead: ${displayName(existing.name)}${existing.stage_label ? ` · ${existing.stage_label}` : ""}`
      : "Already a teammate's lead"
    : null;
  const canAdd = !busy && name.trim().length > 0 && existing === null;

  // One run per lead in the weekly friction report: typed, told it is already
  // a lead, Enter refused, added, cleared with Escape, or left on the page.
  const flow = useFlow("add_lead", { via: "quick" });
  const typed = name.trim().length > 0 || digits > 0;
  const duplicate = existing !== null;
  useEffect(() => {
    if (typed) flow.step(duplicate ? "duplicate" : "form");
  }, [flow, typed, duplicate]);

  const submit = () => {
    if (!canAdd) {
      if (!busy && typed) flow.blocked(duplicate ? "duplicate" : "form");
      return;
    }
    setBusy(true);
    addLead({
      source: "manual",
      name: name.trim(),
      catalogue: catalogue.trim() || undefined,
      phone: phone.trim() || undefined,
      assign: "rules",
      ...(pipeline ? { pipeline } : {}),
    })
      .then(
        () => {
          flow.done({ step: "save" });
          setCatalogue("");
          setName("");
          setPhone("");
          setMatch(null);
          onAdded();
          nameRef.current?.focus();
        },
        (reason: unknown) => {
          if (reason instanceof LeadsError && reason.kept) {
            // Safe on this phone and added by itself: the line empties, so
            // nobody types the same person in twice.
            keptLead(name.trim());
            flow.done({ step: "save" });
            setCatalogue("");
            setName("");
            setPhone("");
            setMatch(null);
            nameRef.current?.focus();
            return;
          }
          notify({
            id: "quick-add",
            tone: "error",
            title: "That lead wasn't added",
            message:
              reason instanceof LeadsError ? reason.message : "Try again.",
          });
        },
      )
      .finally(() => setBusy(false));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      submit();
    } else if (event.key === "Escape" && (name || phone)) {
      event.preventDefault();
      flow.cancel();
      setName("");
      setPhone("");
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    if (!onPasteRows) return;
    const text = event.clipboardData.getData("text");
    // Several cells or lines: a sheet's rows, not one name or number.
    if (!/[\t\n]/.test(text.trim())) return;
    event.preventDefault();
    onPasteRows(text);
  };

  return [
    {
      name,
      phone,
      catalogue,
      setCatalogue,
      setName,
      setPhone,
      busy,
      hint,
      canAdd,
      submit,
      onKeyDown,
      onPaste,
      takesRows: !!onPasteRows,
    },
    nameRef,
  ];
}

function NameBox({
  add,
  word,
  inputRef,
}: {
  add: QuickAdd;
  word: string;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  return (
    <input
      ref={inputRef}
      className={styles.quickInput}
      value={add.name}
      onChange={(event) => add.setName(event.target.value)}
      onKeyDown={add.onKeyDown}
      onPaste={add.onPaste}
      placeholder={
        add.takesRows
          ? `New ${word}'s name, or paste rows`
          : `New ${word}'s name`
      }
      aria-label={`New ${word}'s name`}
      autoComplete="name"
      autoCapitalize="words"
      maxLength={200}
    />
  );
}

function PhoneBox({ add, word }: { add: QuickAdd; word: string }) {
  return (
    <input
      className={styles.quickInput}
      value={add.phone}
      onChange={(event) => add.setPhone(event.target.value)}
      onKeyDown={add.onKeyDown}
      onPaste={add.onPaste}
      placeholder="Phone"
      aria-label={`New ${word}'s phone`}
      type="tel"
      inputMode="tel"
      autoComplete="off"
      maxLength={40}
    />
  );
}

function AddButton({ add }: { add: QuickAdd }) {
  return (
    <button
      type="button"
      className={styles.quickButton}
      onClick={add.submit}
      disabled={!add.canAdd}
    >
      <Plus size={14} aria-hidden="true" />
      {add.busy ? "Adding…" : "Add"}
    </button>
  );
}

/** The table's last line: boxes under Name and Phone, Add at its end. */
export function QuickAddRow({
  pipeline,
  onAdded,
  onPasteRows,
  before,
  after,
  word = "lead",
}: {
  /** The list's own word for one of its people ("creator"). */
  word?: string;
  pipeline: string | null;
  onAdded: () => void;
  onPasteRows?: PasteRows;
  /** Columns ahead of Name (the tick column while selecting). */
  before: number;
  /** Columns after Phone and Stage (the phone box spans both: a whole
      number needs more room than the Phone column's last four digits). */
  after: number;
}) {
  const [add, nameRef] = useQuickAdd(pipeline, onAdded, onPasteRows);
  return (
    <tr className={styles.quickRow}>
      {before ? <td colSpan={before} /> : null}
      <td data-column="name">
        <NameBox add={add} word={word} inputRef={nameRef} />
      </td>
      <td colSpan={2}>
        <PhoneBox add={add} word={word} />
      </td>
      <td colSpan={after}>
        <span className={styles.quickEnd}>
          {add.hint ? (
            <small className={styles.quickHint} role="status">
              {add.hint}
            </small>
          ) : null}
          <AddButton add={add} />
        </span>
      </td>
    </tr>
  );
}

/** Above the list (phones, or nothing listed yet): the same boxes in a line. */
export function QuickAddBar({
  pipeline,
  onAdded,
  onPasteRows,
  word = "lead",
}: {
  word?: string;
  pipeline: string | null;
  onAdded: () => void;
  onPasteRows?: PasteRows;
}) {
  const [add, nameRef] = useQuickAdd(pipeline, onAdded, onPasteRows);
  return (
    <div className={styles.quickAdd} role="group" aria-label={`Add ${word}`}>
      <NameBox add={add} word={word} inputRef={nameRef} />
      <PhoneBox add={add} word={word} />
      <input
        className={styles.quickInput}
        style={{ gridColumn: "1 / -1", gridRow: 2 }}
        aria-label="Catalogue item"
        placeholder="Catalogue item (optional)"
        maxLength={200}
        value={add.catalogue}
        onChange={(event) => add.setCatalogue(event.target.value)}
        onKeyDown={add.onKeyDown}
      />
      <AddButton add={add} />
      {add.hint ? (
        <small className={styles.quickHint} role="status">
          {add.hint}
        </small>
      ) : null}
    </div>
  );
}
