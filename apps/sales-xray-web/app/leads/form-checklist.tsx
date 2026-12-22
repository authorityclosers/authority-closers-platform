"use client";

/**
 * A long list of lead forms to pick from (owner, 9 Dec 2026: a workspace has
 * 84 Meta forms, soon hundreds; picking and unpicking one by one is painful).
 * One component for both places that pick forms: a Page's forms on the Meta
 * connection and the "Form is" condition of a lead rule.
 *
 * Search by name, id or Page; Select all and Deselect all act on the forms
 * shown, so a search narrows what they touch; "Only active forms" hides the
 * rest; the count says how many are picked of how many exist. With forms from
 * several Pages the list is grouped by Page. A picked id the list no longer
 * has (a form deleted at Meta) is still shown, so a rule can drop it.
 * It only reports the new set; the caller decides when that is saved.
 */

import { useId, useMemo, useState } from "react";

import styles from "./form-checklist.module.css";

export type ChecklistForm = Readonly<{
  id: string;
  name: string;
  /** Meta's word (ACTIVE, ARCHIVED, ...); empty when unknown. */
  status?: string;
  /** Leads Meta holds for the form, when it says. */
  leads?: number | null;
  /** When the form was made, when it is known. */
  createdAt?: string | null;
  /** The Page (or other place) the form belongs to; groups the list. */
  group?: string;
}>;

const STATUS_WORDS: Record<string, string> = {
  ACTIVE: "Active",
  ARCHIVED: "Archived",
  DRAFT: "Draft",
  DELETED: "Deleted",
  UNLISTED: "No longer listed",
};

export const statusWords = (status: string | undefined): string =>
  status ? (STATUS_WORDS[status] ?? "Not active") : "";

/** A form that can bring leads: Meta says ACTIVE, or says nothing. */
export const isActiveForm = (form: ChecklistForm): boolean =>
  !form.status || form.status === "ACTIVE";

// A picked id no list has is always shown: it is the one thing to fix.
const hides = (form: ChecklistForm): boolean =>
  !isActiveForm(form) && form.status !== "UNLISTED";

const plural = (count: number, word: string) =>
  `${count.toLocaleString("en-IN")} ${word}${count === 1 ? "" : "s"}`;

/** When a form was made: "3 Nov", with the year once it is not this one. */
export function madeOn(
  iso: string | null | undefined,
  now: Date = new Date(),
): string {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return "";
  return at.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** Newest first where the dates are known; the rest keep their order after them. */
export function newestFirst(forms: readonly ChecklistForm[]): ChecklistForm[] {
  const at = (form: ChecklistForm) => Date.parse(form.createdAt ?? "") || 0;
  return [...forms].sort((a, b) => at(b) - at(a));
}

/** Whether a form matches what was typed: every word is in its name, id, Page or date. */
export function formMatches(form: ChecklistForm, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay =
    `${form.name} ${form.id} ${form.group ?? ""} ${madeOn(form.createdAt)}`.toLowerCase();
  return words.every((word) => hay.includes(word));
}

export function FormChecklist({
  forms,
  selected,
  onChange,
  label,
  disabled = false,
  defaultOnlyActive = false,
}: {
  forms: readonly ChecklistForm[];
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  /** Names the list for people using a screen reader. */
  label: string;
  disabled?: boolean;
  /** Start with archived and other forms that bring no leads hidden. */
  defaultOnlyActive?: boolean;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [onlyActive, setOnlyActive] = useState(defaultOnlyActive);

  // Picked ids the list doesn't have still show, last, so they can be dropped.
  const all = useMemo(() => {
    const known = new Set(forms.map((form) => form.id));
    const lost = [...selected]
      .filter((formId) => !known.has(formId))
      .map<ChecklistForm>((formId) => ({
        id: formId,
        name: `Form ${formId}`,
        status: "UNLISTED",
        group: "No longer listed",
      }));
    return [...newestFirst(forms), ...lost];
  }, [forms, selected]);
  // Two forms with one name are told apart by their ids; nobody else needs one.
  const twice = useMemo(() => {
    const seen = new Set<string>();
    const more = new Set<string>();
    for (const { name } of all) (seen.has(name) ? more : seen).add(name);
    return more;
  }, [all]);

  const shown = useMemo(
    () =>
      all.filter(
        (form) => (!onlyActive || !hides(form)) && formMatches(form, query),
      ),
    [all, onlyActive, query],
  );
  // Picked forms the filter hides still count; the line says so.
  const hiddenPicked = onlyActive
    ? all.filter((form) => selected.has(form.id) && hides(form)).length
    : 0;
  const groups = useMemo(() => {
    const named = new Map<string, ChecklistForm[]>();
    for (const form of shown) {
      const key = form.group ?? "";
      named.set(key, [...(named.get(key) ?? []), form]);
    }
    return [...named.entries()];
  }, [shown]);
  const grouped = groups.length > 1 || (groups[0]?.[0] ?? "") !== "";
  const toSelect = shown.filter((form) => !selected.has(form.id)).length;
  const toDrop = shown.filter((form) => selected.has(form.id)).length;
  const filtered = shown.length !== all.length;
  const hiddenNote = hiddenPicked
    ? ` · ${plural(hiddenPicked, "inactive form")} picked, hidden`
    : "";

  const set = (ids: readonly string[], on: boolean) => {
    const next = new Set(selected);
    for (const formId of ids) {
      if (on) next.add(formId);
      else next.delete(formId);
    }
    onChange(next);
  };
  const row = (form: ChecklistForm) => (
    <li key={form.id}>
      <label
        className={styles.row}
        data-on={selected.has(form.id) ? "" : undefined}
      >
        <input
          type="checkbox"
          checked={selected.has(form.id)}
          disabled={disabled}
          onChange={(event) => set([form.id], event.target.checked)}
        />
        <span className={styles.copy}>
          <strong>{form.name}</strong>
          <small data-status={form.status}>
            {[
              statusWords(form.status),
              form.leads == null ? "" : plural(form.leads, "lead"),
              madeOn(form.createdAt) ? `made ${madeOn(form.createdAt)}` : "",
              twice.has(form.name) ? `ID …${form.id.slice(-6)}` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </small>
        </span>
      </label>
    </li>
  );

  return (
    <div className={styles.picker} role="group" aria-label={label}>
      <div className={styles.toolbar}>
        <input
          type="search"
          className={styles.search}
          aria-label="Search forms"
          placeholder="Search forms"
          autoComplete="off"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.action}
            disabled={disabled || toSelect === 0}
            onClick={() =>
              set(
                shown.map((form) => form.id),
                true,
              )
            }
          >
            Select all{filtered ? ` ${shown.length} shown` : ""}
          </button>
          <button
            type="button"
            className={styles.action}
            disabled={disabled || toDrop === 0}
            onClick={() =>
              set(
                shown.map((form) => form.id),
                false,
              )
            }
          >
            Deselect all{filtered ? ` ${shown.length} shown` : ""}
          </button>
        </div>
        <label className={styles.only}>
          <input
            type="checkbox"
            checked={onlyActive}
            onChange={(event) => setOnlyActive(event.target.checked)}
          />
          Only active forms
        </label>
        <p className={styles.count} role="status" id={`${id}-count`}>
          <strong>
            {selected.size.toLocaleString("en-IN")} of{" "}
            {all.length.toLocaleString("en-IN")} selected
          </strong>
          {filtered ? ` · ${shown.length.toLocaleString("en-IN")} shown` : ""}
          {hiddenNote}
        </p>
      </div>
      {shown.length === 0 ? (
        <p className={styles.empty}>
          {all.length === 0
            ? "No forms to pick from yet."
            : query.trim()
              ? `No forms match “${query.trim()}”.`
              : "No active forms. Turn off “Only active forms” to see the rest."}
        </p>
      ) : (
        <ul className={styles.list} aria-describedby={`${id}-count`}>
          {grouped
            ? groups.map(([group, items]) => (
                <li key={group} className={styles.group}>
                  <p className={styles.groupName}>
                    <strong>{group || "Other forms"}</strong>
                    <small>
                      {items.filter((form) => selected.has(form.id)).length} of{" "}
                      {items.length}
                    </small>
                  </p>
                  <ul className={styles.rows}>{items.map(row)}</ul>
                </li>
              ))
            : groups[0][1].map(row)}
        </ul>
      )}
    </div>
  );
}
