"use client";

import { Archive, CircleHelp, RotateCcw, Search, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { displayName } from "../../display-name";
import { Button, Empty, SkeletonRow } from "../../ui/kit";
import { Sheet } from "../../ui/sheet";
import { commandId, undoBulkJob, type LeadRow } from "../leads-client";
import { failWords, UNDONE_EVENT } from "../manage-bar";
import {
  readShelfHistory,
  type Shelf,
  type ShelfFilters,
  type ShelfHistory,
  type ShelfHistoryEntry,
} from "../shelf-client";
import { OwnerMark } from "./leads-grid";
import styles from "./shelf.module.css";

type Props = {
  shelf: Shelf;
  canManage: boolean;
  leads: LeadRow[] | null;
  total: number;
  picked: ReadonlySet<string>;
  filters: ShelfFilters;
  movers: ReadonlyMap<string, string>;
  busy: boolean;
  version: number;
  onFilter: (filter: ShelfFilters) => void;
  onToggle: (id: string) => void;
  onSelect: (ids: string[]) => void;
  onMore?: () => void;
  loadingMore: boolean;
  onOpen?: (id: string) => void;
  onRestore: (
    ids: string[],
    command?: string,
    toArchive?: boolean,
  ) => Promise<boolean>;
  onPurge?: (ids: string[], command?: string) => Promise<void>;
};

type Confirmation = {
  action: "restore" | "purge" | "archive";
  ids: string[];
  command: string;
};

const timestamp = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
});

function when(iso: string | null | undefined) {
  return iso ? timestamp.format(new Date(iso)) : "—";
}

function HistoryList({
  title,
  entries,
  busy,
  deleted = false,
  onUndo,
}: {
  title: string;
  entries: ShelfHistoryEntry[];
  busy: boolean;
  deleted?: boolean;
  onUndo: (job: string) => void;
}) {
  const Icon = deleted ? Trash2 : RotateCcw;
  return (
    <section className={styles.history}>
      <header>
        <h3>{title}</h3>
      </header>
      {entries.length ? (
        <ul>
          {entries.map((entry) => (
            <li key={entry.entry_id}>
              <Icon size={16} aria-hidden="true" />
              <strong>
                {entry.lead_name ||
                  `${entry.count} ${entry.count === 1 ? "lead" : "leads"}`}
              </strong>
              <time dateTime={entry.at}>
                {when(entry.at)}
                <small>{entry.actor}</small>
              </time>
              {entry.undo_job_id ? (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => onUndo(entry.undo_job_id!)}
                >
                  Undo
                </Button>
              ) : entry.undone ? (
                <small>Undone</small>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p>
          {deleted
            ? "No permanent deletions in the last 30 days."
            : "No recent restores."}
        </p>
      )}
    </section>
  );
}

export function CalmShelf({
  shelf,
  canManage,
  leads,
  total,
  picked,
  filters,
  movers,
  busy,
  version,
  onFilter,
  onToggle,
  onSelect,
  onMore,
  loadingMore,
  onOpen,
  onRestore,
  onPurge,
}: Props) {
  const bin = shelf === "bin";
  const title = bin ? "Bin" : "Archived";
  const [tab, setTab] = useState<"list" | "history">("list");
  const [help, setHelp] = useState(false);
  const [history, setHistory] = useState<ShelfHistory | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pendingSearch, setPendingSearch] = useState(filters.search ?? "");

  useEffect(() => {
    if (tab !== "history") return;
    const controller = new AbortController();
    void readShelfHistory(shelf, controller.signal).then(
      (value) => {
        if (controller.signal.aborted) return;
        setHistory(value);
        setHistoryError(null);
      },
      (reason: unknown) => {
        if (!controller.signal.aborted)
          setHistoryError(failWords(reason, "History couldn't load."));
      },
    );
    return () => controller.abort();
  }, [tab, shelf, version]);

  useEffect(() => {
    if (pendingSearch.trim() === (filters.search ?? "")) return;
    const timer = window.setTimeout(
      () => onFilter({ ...filters, search: pendingSearch.trim() }),
      250,
    );
    return () => window.clearTimeout(timer);
  }, [pendingSearch, filters, onFilter]);

  const ask = (action: Confirmation["action"], ids: string[]) => {
    setTyped("");
    setError(null);
    setConfirm({ action, ids, command: commandId() });
  };

  const single =
    confirm?.ids.length === 1
      ? leads?.find((row) => row.lead_id === confirm.ids[0])
      : undefined;
  const name = single
    ? displayName(single.name)
    : `${confirm?.ids.length ?? 0} leads`;
  const purge = confirm?.action === "purge";
  const archive = confirm?.action === "archive";
  const destination =
    single && bin && single.archived_at ? "Archived" : "All leads";
  const allSelected =
    !!leads?.length && leads.every((lead) => picked.has(lead.lead_id));

  const execute = async () => {
    if (!confirm || busy || (purge && typed.trim() !== name)) return;
    try {
      if (purge && onPurge) await onPurge(confirm.ids, confirm.command);
      else if (!(await onRestore(confirm.ids, confirm.command, archive))) {
        setError(
          archive
            ? "Couldn't move to Archived. Try again."
            : "Couldn't restore. Try again.",
        );
        return;
      }
      setConfirm(null);
    } catch (reason) {
      setError(
        failWords(reason, "Couldn't delete the selected leads. Try again."),
      );
    }
  };

  const undo = async (job: string) => {
    if (undoing) return;
    setUndoing(true);
    try {
      await undoBulkJob(job);
      window.dispatchEvent(new Event(UNDONE_EVENT));
    } catch (reason) {
      setHistoryError(failWords(reason, "Couldn't undo that restore."));
    } finally {
      setUndoing(false);
    }
  };

  return (
    <section className={styles.page} aria-label={title}>
      <header className={styles.heading}>
        <h2>{title}</h2>
        <p>
          {bin
            ? "Leads stay here until an owner or admin restores or deletes them for good."
            : "Archived leads are off the work lists and counts. Restore them to bring them back."}
        </p>
      </header>
      {canManage ? (
        <nav className={styles.tabs} aria-label={`${title} views`}>
          <button
            type="button"
            aria-current={tab === "list" ? "page" : undefined}
            onClick={() => setTab("list")}
          >
            {bin ? "In the Bin" : "Archived leads"}{" "}
            <span>{total.toLocaleString("en-IN")}</span>
          </button>
          <button
            type="button"
            aria-current={tab === "history" ? "page" : undefined}
            onClick={() => setTab("history")}
          >
            History
          </button>
        </nav>
      ) : null}
      {tab === "history" ? (
        <div className={styles.historyStack}>
          {historyError ? <p role="alert">{historyError}</p> : null}
          {history ? (
            <>
              <HistoryList
                title="Restored in the last 7 days"
                entries={history.restored}
                busy={undoing}
                onUndo={(job) => void undo(job)}
              />
              {bin ? (
                <HistoryList
                  title="Deleted for good"
                  entries={history.deleted}
                  busy={undoing}
                  deleted
                  onUndo={(job) => void undo(job)}
                />
              ) : null}
            </>
          ) : !historyError ? (
            <SkeletonRow />
          ) : null}
        </div>
      ) : (
        <>
          <div className={styles.filters}>
            <label className={styles.search}>
              <Search size={16} aria-hidden="true" />
              <input
                type="search"
                aria-label="Name or phone"
                placeholder="Name or phone"
                maxLength={80}
                value={pendingSearch}
                onChange={(event) => setPendingSearch(event.target.value)}
              />
            </label>
            {canManage ? (
              <>
                <select
                  aria-label="Moved by"
                  value={filters.movedBy ?? ""}
                  onChange={(event) =>
                    onFilter({
                      ...filters,
                      movedBy: event.target.value || undefined,
                    })
                  }
                >
                  <option value="">{bin ? "Deleted by" : "Archived by"}</option>
                  {[...movers].map(([id, actor]) => (
                    <option key={id} value={id}>
                      {displayName(actor)}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Why"
                  value={filters.reason ?? ""}
                  onChange={(event) => {
                    const value = event.target.value;
                    onFilter({
                      ...filters,
                      reason:
                        value === "present" || value === "missing"
                          ? value
                          : undefined,
                    });
                  }}
                >
                  <option value="">Why</option>
                  <option value="present">Reason given</option>
                  <option value="missing">No reason given</option>
                </select>
              </>
            ) : null}
            {bin ? (
              <button
                type="button"
                className={styles.help}
                onClick={() => setHelp(true)}
              >
                <CircleHelp size={15} aria-hidden="true" /> How the Bin works
              </button>
            ) : null}
          </div>
          {!leads ? (
            <div className={styles.loading} aria-busy="true">
              {Array.from({ length: 3 }, (_, index) => (
                <SkeletonRow key={index} />
              ))}
            </div>
          ) : leads.length ? (
            <div className={styles.tableWrap}>
              <table aria-label={bin ? "Leads in the Bin" : "Archived leads"}>
                <thead>
                  <tr>
                    <th scope="col">
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={() =>
                          onSelect(
                            allSelected
                              ? []
                              : leads.map((lead) => lead.lead_id),
                          )
                        }
                        aria-label="Select visible leads"
                      />
                    </th>
                    <th scope="col">Name · phone</th>
                    <th scope="col">{bin ? "Moved to Bin" : "Archived"}</th>
                    <th scope="col">Why</th>
                    <th scope="col">Form → Person</th>
                    <th scope="col">Goes back as</th>
                    <th scope="col" className={styles.budget}>
                      Budget
                    </th>
                    <th scope="col">
                      <span className={styles.srOnly}>Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {leads.map((lead) => {
                    const leadName = displayName(lead.name);
                    const at = bin ? lead.binned_at : lead.archived_at;
                    return (
                      <tr
                        key={lead.lead_id}
                        data-selected={picked.has(lead.lead_id) || undefined}
                      >
                        <td>
                          <input
                            type="checkbox"
                            checked={picked.has(lead.lead_id)}
                            onChange={() => onToggle(lead.lead_id)}
                            aria-label={`Select ${leadName}`}
                          />
                        </td>
                        <td>
                          {onOpen ? (
                            <button
                              type="button"
                              className={styles.name}
                              onClick={() => onOpen(lead.lead_id)}
                            >
                              {leadName}
                            </button>
                          ) : (
                            <strong className={styles.name}>{leadName}</strong>
                          )}
                          <small>
                            {lead.phone ||
                              (lead.phone_last4
                                ? `•••• ${lead.phone_last4}`
                                : "—")}
                          </small>
                        </td>
                        <td>
                          <time dateTime={at ?? undefined}>{when(at)}</time>
                          <small>
                            {lead.shelf_actor_name
                              ? displayName(lead.shelf_actor_name)
                              : "—"}
                          </small>
                        </td>
                        <td className={styles.reason}>
                          {lead.shelf_reason || "—"}
                        </td>
                        <td>
                          {lead.form_name || lead.source_label}
                          <small className={styles.owner}>
                            {lead.owner_name ? (
                              <>
                                <OwnerMark name={lead.owner_name} />{" "}
                                {displayName(lead.owner_name)}
                              </>
                            ) : (
                              "No person"
                            )}
                          </small>
                        </td>
                        <td>
                          <span className={styles.stage}>
                            <i />
                            {lead.stage_label}
                          </span>
                          <small>
                            {bin && lead.archived_at ? "Archived" : "All leads"}
                          </small>
                        </td>
                        <td className={styles.budget}>
                          {lead.budget_label || "—"}
                        </td>
                        <td>
                          <Button
                            className={styles.restore}
                            variant="secondary"
                            disabled={busy}
                            onClick={() => ask("restore", [lead.lead_id])}
                          >
                            <RotateCcw size={14} aria-hidden="true" /> Restore
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty
              icon={bin ? Trash2 : Archive}
              title={
                Object.values(filters).some(Boolean)
                  ? "No matching leads"
                  : bin
                    ? "The Bin is empty"
                    : "Nothing archived"
              }
            />
          )}
          {leads ? (
            <p className={styles.count}>
              {total.toLocaleString("en-IN")} {total === 1 ? "lead" : "leads"}{" "}
              {bin ? "in the Bin" : "archived"}
            </p>
          ) : null}
          {onMore ? (
            <Button variant="ghost" disabled={loadingMore} onClick={onMore}>
              {loadingMore ? "Loading…" : "Show more"}
            </Button>
          ) : null}
          {picked.size ? (
            <div
              className={styles.bulk}
              role="toolbar"
              aria-label="Selected leads"
            >
              <strong>{picked.size} selected</strong>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => ask("restore", [...picked])}
              >
                Restore
              </Button>
              {bin ? (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => ask("archive", [...picked])}
                >
                  Move to Archived
                </Button>
              ) : null}
              {onPurge ? (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => ask("purge", [...picked])}
                >
                  Delete for good
                </Button>
              ) : null}
              <Button variant="ghost" onClick={() => onSelect([])}>
                Clear
              </Button>
            </div>
          ) : null}
        </>
      )}
      {help ? (
        <Sheet
          open
          onClose={() => setHelp(false)}
          title="How the Bin works"
          wide="center"
        >
          <div className={styles.explainer}>
            <p>A lead moved to the Bin leaves the work lists and counts.</p>
            <p>
              Restore brings it back to its previous list with its history,
              stage and owner.
            </p>
            <p>Owners and admins can delete it for good after confirming.</p>
          </div>
        </Sheet>
      ) : null}
      {confirm ? (
        <Sheet
          open
          onClose={() => {
            if (!busy) setConfirm(null);
          }}
          title={
            purge
              ? `Delete ${name} for good?`
              : archive
                ? `Move ${name} to Archived?`
                : `Restore ${name}?`
          }
          wide="center"
          footer={
            <div className={styles.confirmActions}>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => setConfirm(null)}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={busy || (purge && typed.trim() !== name)}
                onClick={() => void execute()}
              >
                {purge
                  ? "Delete for good"
                  : archive
                    ? "Move to Archived"
                    : "Restore"}
              </Button>
            </div>
          }
        >
          <div className={styles.explainer}>
            {purge ? (
              <label>
                Type <strong>{name}</strong> to confirm.
                <input
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                />
              </label>
            ) : archive ? (
              <p>
                These leads move to Archived with their stage, owner and
                history.
              </p>
            ) : (
              <p>
                {single
                  ? `Returns to ${destination} as ${single.stage_label} · ${single.owner_name ? displayName(single.owner_name) : "No person"}.`
                  : "Each lead returns to its previous list, stage and owner."}
              </p>
            )}
            {error ? <p role="alert">{error}</p> : null}
          </div>
        </Sheet>
      ) : null}
    </section>
  );
}
