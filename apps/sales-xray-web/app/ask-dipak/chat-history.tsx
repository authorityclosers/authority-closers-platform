"use client";

import {
  Bookmark,
  ChevronRight,
  Search,
  SquarePen,
  Target,
  X,
  MoreHorizontal,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useBackClose } from "../ui/back-close";
import { go } from "./nav";
import type { Summary } from "./chat-state";
import css from "./chat.module.css";

/** Calendar-day groups, so a conversation from late last night stays Yesterday. */
export function historyGroup(date: string, now = new Date()): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const at = new Date(date);
  const day = new Date(at.getFullYear(), at.getMonth(), at.getDate());
  const days = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  return days <= 0
    ? "Today"
    : days === 1
      ? "Yesterday"
      : days < 7
        ? "Previous 7 days"
        : "Earlier";
}

export function ChatHistory({
  open,
  onClose,
  history,
  active,
  busy,
  onResume,
  onNew,
  onMutate,
  missions,
  children,
  error,
  savedOnly = false,
  onSavedOnly,
}: {
  error?: string;
  savedOnly?: boolean;
  onSavedOnly?: (saved: boolean) => void;
  open: boolean;
  onClose: () => void;
  history: readonly Summary[];
  active?: string;
  busy: boolean;
  onResume: (id: string) => void;
  onNew: () => void;
  onMutate: (
    id: string,
    method: "DELETE" | "PATCH",
    title?: string,
  ) => Promise<boolean>;
  missions: number | null;
  children: ReactNode;
}) {
  useBackClose(open, onClose);
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open) node.showModal();
    else node.close();
  }, [open]);
  const items = history.filter((item) =>
    item.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  );
  return (
    <dialog
      ref={dialog}
      className={css.drawer}
      aria-label="Conversation history"
      onCancel={onClose}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={css.drawerBody}>
        <div className={css.drawerTop}>
          <label className={css.historySearch}>
            <Search size={18} aria-hidden="true" />
            <input
              type="search"
              aria-label="Search conversations"
              placeholder="Search conversations"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <button type="button" aria-label="Close history" onClick={onClose}>
            <X size={22} aria-hidden="true" />
          </button>
        </div>
        <nav className={css.drawerNav} aria-label="Ask Dipak tools">
          <button type="button" onClick={onNew} disabled={busy}>
            <SquarePen size={20} aria-hidden="true" />
            Start new chat
          </button>
          <button type="button" onClick={() => go({ kind: "missions" })}>
            <Target size={20} aria-hidden="true" />
            My missions <span>{missions ?? ""}</span>
          </button>
          <button type="button" onClick={() => go({ kind: "saved" })}>
            <Bookmark size={20} aria-hidden="true" />
            Saved lessons
          </button>
          <button type="button" onClick={() => go({ kind: "topics" })}>
            <Search size={20} aria-hidden="true" />
            Explore topics <ChevronRight size={18} aria-hidden="true" />
          </button>
          <button type="button" onClick={() => go({ kind: "search" })}>
            <Search size={20} aria-hidden="true" />
            Search lessons
          </button>
        </nav>
        {onSavedOnly && (
          <button
            type="button"
            className={css.savedFilter}
            aria-pressed={savedOnly}
            onClick={() => onSavedOnly(!savedOnly)}
          >
            <Bookmark size={18} aria-hidden="true" />
            {savedOnly ? "Show all conversations" : "Saved answers"}
          </button>
        )}
        {savedOnly && <h2 className={css.savedTitle}>Saved answers</h2>}
        <section className={css.history} aria-label="Past conversations">
          <h2 className={css.srOnly}>History</h2>
          {!items.length && (
            <p className={css.hint}>
              {query
                ? "No matching conversations."
                : savedOnly
                  ? "No saved answers yet. Use Save below any answer."
                  : "No conversations yet. Start with a sales question."}
            </p>
          )}
          {items.map((item, index) => {
            const group = historyGroup(item.updated_at);
            return (
              <div key={item.id} className={css.historyItem}>
                {(index === 0 ||
                  historyGroup(items[index - 1].updated_at) !== group) && (
                  <h3>{group}</h3>
                )}
                <div className={css.historyRow}>
                  <button
                    type="button"
                    onClick={() => onResume(item.id)}
                    disabled={busy}
                    aria-current={active === item.id ? "true" : undefined}
                  >
                    {item.title}
                  </button>
                  <details>
                    <summary aria-label={`Manage ${item.title}`}>
                      <MoreHorizontal size={18} aria-hidden="true" />
                    </summary>
                    <div className={css.historyActions}>
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(item.id);
                          setTitle(item.title);
                        }}
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleting(item.id)}
                      >
                        Delete
                      </button>
                    </div>
                  </details>
                </div>
                {editing === item.id && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void onMutate(item.id, "PATCH", title).then(() =>
                        setEditing(null),
                      );
                    }}
                  >
                    <input
                      aria-label="Conversation title"
                      maxLength={160}
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                    <button disabled={busy || !title.trim()}>Save title</button>
                    <button type="button" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                  </form>
                )}
                {deleting === item.id && (
                  <div role="alert">
                    <p>
                      Delete this conversation permanently? Saved lessons and
                      missions stay on your account.
                    </p>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void onMutate(item.id, "DELETE").then(() =>
                          setDeleting(null),
                        )
                      }
                    >
                      Delete conversation
                    </button>
                    <button type="button" onClick={() => setDeleting(null)}>
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </section>
        {error && (
          <p role="alert" className={css.error}>
            {error}
          </p>
        )}
        <div className={css.drawerSecondary}>{children}</div>
        <footer className={css.privacy}>
          Your conversations are private to you.
          <br />
          AI mentor based on Dipak’s approved material.
        </footer>
      </div>
    </dialog>
  );
}
