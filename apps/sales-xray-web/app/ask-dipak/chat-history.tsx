"use client";

import {
  Bookmark,
  Compass,
  Lock,
  Search,
  SquarePen,
  Target,
  X,
  MoreHorizontal,
  Pencil,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useBackClose } from "../ui/back-close";
import { Skeleton } from "../ui/kit";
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

/** Close the row's ⋯ menu (a <details>) once one of its items is picked. */
function closeMenu(from: HTMLElement) {
  const menu = from.closest("details");
  if (menu) menu.open = false;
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
  loading = false,
  savedOnly = false,
  onSavedOnly,
}: {
  error?: string;
  /** The list of past chats is still on its way. */
  loading?: boolean;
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
      data-sx-feature="askdipak_chat_conversation_history_dialog"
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
              data-sx-feature="askdipak_history_search"
              data-sx-search=""
              data-sx-results={items.length}
              type="search"
              aria-label="Search conversations"
              placeholder="Search conversations"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <button
            data-sx-feature="askdipak_chat_close_history"
            type="button"
            aria-label="Close history"
            onClick={onClose}
          >
            <X size={22} aria-hidden="true" />
          </button>
        </div>
        {/* One list of rows, then the chats, the way ChatGPT's menu reads
            (owner, 12 Dec 2026: "check ChatGPT how it's nicely made"). */}
        <nav className={css.drawerNav} aria-label="Ask Dipak tools">
          <button
            data-sx-feature="askdipak_chat_history_start_new_chat"
            type="button"
            onClick={onNew}
            disabled={busy}
          >
            <SquarePen size={20} aria-hidden="true" />
            Start new chat
          </button>
          <button
            data-sx-feature="askdipak_chat_history_explore_lessons"
            type="button"
            onClick={() => go({ kind: "topics" })}
          >
            <Compass size={20} aria-hidden="true" />
            Explore lessons
          </button>
          <button
            data-sx-feature="askdipak_chat_history_my_missions"
            type="button"
            onClick={() => go({ kind: "missions" })}
          >
            <Target size={20} aria-hidden="true" />
            Pinned skills
            {missions ? <span className={css.navCount}>{missions}</span> : null}
          </button>
          <button
            data-sx-feature="askdipak_chat_history_saved_lessons"
            type="button"
            onClick={() => go({ kind: "saved" })}
          >
            <Bookmark size={20} aria-hidden="true" />
            Saved lessons
          </button>
        </nav>
        <div className={css.chatsHead}>
          <h2>{savedOnly ? "Saved answers" : "Chats"}</h2>
          {onSavedOnly && (
            <button
              data-sx-feature="askdipak_chat_history_saved_only"
              type="button"
              className={css.savedFilter}
              aria-pressed={savedOnly}
              onClick={() => onSavedOnly(!savedOnly)}
            >
              {savedOnly ? "All chats" : "Saved answers"}
            </button>
          )}
        </div>
        <section className={css.history} aria-label="Past conversations">
          <h2 className={css.srOnly}>History</h2>
          {!items.length && loading && !error ? (
            <div className={css.historyLoading} role="status">
              <span className={css.srOnly}>Opening your chats</span>
              <Skeleton width="78%" height={14} />
              <Skeleton width="62%" height={14} />
              <Skeleton width="70%" height={14} />
            </div>
          ) : null}
          {!items.length && !loading && (
            <p className={css.hint}>
              {query
                ? "No matching conversations."
                : savedOnly
                  ? "No saved answers yet. Use Save below any answer."
                  : "Your chats with Dipak will show up here."}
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
                    data-sx-feature="askdipak_chat_history_resume"
                    type="button"
                    onClick={() => onResume(item.id)}
                    disabled={busy}
                    aria-current={active === item.id ? "true" : undefined}
                  >
                    {item.title}
                  </button>
                  <details>
                    <summary
                      data-sx-feature="askdipak_chat_history_expand"
                      aria-label={`Manage ${item.title}`}
                    >
                      <MoreHorizontal size={18} aria-hidden="true" />
                    </summary>
                    {/* A small menu like ChatGPT's: icon + word, one line each
                        (owner, 12 Dec 2026: the words broke one letter a line). */}
                    <div
                      data-sx-feature="askdipak_chat_history_actions_menu"
                      className={css.historyActions}
                      role="menu"
                    >
                      <button
                        data-sx-feature="askdipak_chat_history_rename"
                        type="button"
                        role="menuitem"
                        onClick={(e) => {
                          closeMenu(e.currentTarget);
                          setDeleting(null);
                          setEditing(item.id);
                          setTitle(item.title);
                        }}
                      >
                        <Pencil size={16} aria-hidden="true" />
                        Rename
                      </button>
                      <button
                        data-sx-feature="askdipak_history_delete_open"
                        type="button"
                        role="menuitem"
                        data-danger=""
                        onClick={(e) => {
                          closeMenu(e.currentTarget);
                          setEditing(null);
                          setDeleting(item.id);
                        }}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                        Delete
                      </button>
                    </div>
                  </details>
                </div>
                {editing === item.id && (
                  <form
                    className={css.historyEdit}
                    onSubmit={(e) => {
                      e.preventDefault();
                      void onMutate(item.id, "PATCH", title).then(() =>
                        setEditing(null),
                      );
                    }}
                  >
                    <input
                      data-sx-feature="askdipak_chat_history_conversation_title"
                      autoFocus
                      aria-label="Conversation title"
                      maxLength={160}
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                    <button
                      data-sx-feature="askdipak_chat_history_save_title"
                      disabled={busy || !title.trim()}
                    >
                      Save title
                    </button>
                    <button
                      data-sx-feature="askdipak_history_rename_cancel"
                      type="button"
                      onClick={() => setEditing(null)}
                    >
                      Cancel
                    </button>
                  </form>
                )}
                {deleting === item.id && (
                  <div role="alert" className={css.historyConfirm}>
                    <p>
                      Delete this chat? Saved lessons and pinned skills stay.
                    </p>
                    <button
                      data-sx-feature="askdipak_history_delete_confirm"
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void onMutate(item.id, "DELETE").then(() =>
                          setDeleting(null),
                        )
                      }
                    >
                      Delete
                    </button>
                    <button
                      data-sx-feature="askdipak_history_delete_cancel"
                      type="button"
                      onClick={() => setDeleting(null)}
                    >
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
          <Lock size={14} aria-hidden="true" />
          <span>
            Private to you · AI mentor based on Dipak’s approved material
          </span>
        </footer>
      </div>
    </dialog>
  );
}
