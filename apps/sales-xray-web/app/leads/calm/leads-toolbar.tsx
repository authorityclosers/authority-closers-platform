"use client";

import {
  Clock,
  Ellipsis,
  Phone,
  Search,
  Settings,
  TriangleAlert,
  UserRound,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { Picker, type PickerOption } from "../../ui/picker";
import { MADE_WORDS } from "../lead-filters";
import {
  readSourceOptions,
  readTags,
  type ListMade,
  type ListMore,
} from "../leads-client";
import styles from "./leads-toolbar.module.css";

function Filter({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string | null;
  options: readonly PickerOption[];
  onChange: (value: string | null) => void;
}) {
  const selected = options.find((item) => item.key === value);
  return (
    <Picker
      title={label}
      ariaLabel={selected ? `${label}: ${selected.label}` : label}
      value={value}
      options={options}
      all={{ label: `Any ${label.toLowerCase()}` }}
      display={selected?.label ?? label}
      className={styles.filter}
      onChange={onChange}
    />
  );
}

export function CalmLeadsToolbar({
  search,
  onSearch,
  filter,
  stages,
  people,
  owner,
  noPerson,
  canScope,
  unassigned,
  waiting,
  untouched,
  onUntouched,
  onOwner,
  onFilter,
  onSettings,
  onAssign,
  extra,
  activeFilters,
}: {
  search: string;
  onSearch: (value: string) => void;
  filter: ListMore;
  stages: readonly PickerOption[];
  people: readonly PickerOption[];
  owner: string | null;
  noPerson: boolean;
  canScope: boolean;
  unassigned: number | null;
  waiting?: number;
  untouched: boolean;
  onUntouched: () => void;
  onOwner: (value: string | null) => void;
  onFilter: (value: ListMore) => void;
  onSettings: () => void;
  onAssign?: () => void;
  extra?: ReactNode;
  activeFilters?: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [forms, setForms] = useState<PickerOption[]>([]);
  const [tags, setTags] = useState<PickerOption[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    void readSourceOptions(controller.signal).then(
      (answer) => {
        if (!controller.signal.aborted) {
          setForms(
            (answer.form ?? []).map(({ value, label }) => ({
              key: value,
              label,
            })),
          );
        }
      },
      () => undefined,
    );
    void readTags(controller.signal).then(
      (answer) => {
        if (!controller.signal.aborted)
          setTags(
            answer.tags.map((tag) => ({
              key: tag.tag_id,
              label: tag.name,
              count: tag.leads,
            })),
          );
      },
      () => undefined,
    );
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (
        event.key !== "/" ||
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      if (
        event.target instanceof Element &&
        event.target.closest(
          "input, textarea, select, [contenteditable], [role=listbox]",
        )
      )
        return;
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      input.current?.focus();
    };
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, []);

  return (
    <div className={styles.toolbar} aria-label="Lead filters">
      <div className={styles.line}>
        <label className={styles.search}>
          <Search size={14} aria-hidden="true" />
          <input
            ref={input}
            type="search"
            value={search}
            placeholder="Name or phone"
            aria-label="Search leads"
            aria-keyshortcuts="/"
            onChange={(event) => onSearch(event.target.value)}
          />
          {search ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                onSearch("");
                input.current?.focus();
              }}
            >
              <X size={14} aria-hidden="true" />
            </button>
          ) : (
            <kbd aria-hidden="true">/</kbd>
          )}
        </label>
        <Filter
          label="Form"
          value={filter.form ?? null}
          options={forms}
          onChange={(form) => onFilter({ form })}
        />
        {canScope ? (
          <Filter
            label="Owner"
            value={noPerson ? "none" : owner}
            options={[
              { key: "none", label: "No person", count: unassigned },
              ...people,
            ]}
            onChange={onOwner}
          />
        ) : null}
        <Filter
          label="Stage"
          value={filter.step ?? null}
          options={stages}
          onChange={(step) => onFilter({ step })}
        />
        <Filter
          label="Came in"
          value={filter.created ?? null}
          options={Object.entries(MADE_WORDS).map(([key, label]) => ({
            key,
            label,
          }))}
          onChange={(created) =>
            onFilter({
              created: created as ListMade | null,
              since: null,
              until: null,
            })
          }
        />
        <button
          type="button"
          className={styles.chip}
          aria-pressed={untouched}
          onClick={onUntouched}
        >
          Untouched
        </button>
        {tags.length || filter.tag ? (
          <Filter
            label="Tag"
            value={filter.tag ?? null}
            options={tags}
            onChange={(tag) => onFilter({ tag })}
          />
        ) : null}
        {extra}
        <div className={styles.end}>
          <button
            type="button"
            className={styles.settings}
            aria-label="Leads settings"
            aria-haspopup="dialog"
            onClick={onSettings}
          >
            <Settings size={15} aria-hidden="true" />
          </button>
        </div>
      </div>
      {canScope || waiting || untouched || activeFilters ? (
        <div className={styles.chips}>
          {waiting ? (
            <span className={styles.warning}>
              <Clock size={13} aria-hidden="true" /> Not called · over 1 h{" "}
              <b>{waiting.toLocaleString("en-IN")}</b>
            </span>
          ) : null}
          {untouched ? (
            <button type="button" className={styles.chip} onClick={onUntouched}>
              Never called <X size={12} aria-hidden="true" />
            </button>
          ) : null}
          {canScope && unassigned !== null && (unassigned > 0 || noPerson) ? (
            <button
              type="button"
              className={styles.chip}
              aria-pressed={noPerson}
              onClick={() => onOwner(noPerson ? null : "none")}
            >
              <UserRound size={13} aria-hidden="true" /> No person{" "}
              <span>{unassigned.toLocaleString("en-IN")}</span>
            </button>
          ) : null}
          {activeFilters}
          {onAssign && unassigned ? (
            <span className={styles.assignment}>
              <TriangleAlert size={13} aria-hidden="true" />
              No person: {unassigned.toLocaleString("en-IN")}{" "}
              {unassigned === 1 ? "lead" : "leads"}
              <button type="button" aria-haspopup="dialog" onClick={onAssign}>
                Assign
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function CalmListActions({
  onCall,
  onMore,
}: {
  onCall?: () => void;
  onMore: () => void;
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <>
      <span
        ref={(node) => {
          const shell = node?.closest("[data-shell-content]");
          if (shell)
            setSlot(shell.querySelector<HTMLElement>("[data-shell-toolbar]"));
        }}
        hidden
      />
      {slot
        ? createPortal(
            <div className={styles.pageActions}>
              {onCall ? (
                <button type="button" className={styles.call} onClick={onCall}>
                  <Phone size={14} aria-hidden="true" /> Call next
                </button>
              ) : null}
              <button
                type="button"
                className={styles.more}
                aria-label="More lead actions"
                aria-haspopup="dialog"
                onClick={onMore}
              >
                <Ellipsis size={16} aria-hidden="true" />
              </button>
            </div>,
            slot,
          )
        : null}
    </>
  );
}
