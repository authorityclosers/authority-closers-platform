"use client";

import { appOrigin } from "../app-origin";
import {
  CircleAlert,
  Ellipsis,
  ExternalLink,
  FileText,
  Link2,
  Pencil,
  Phone,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { acquisition, record, submissionPath } from "../acquisition-client";
import { renameCall } from "../call-label-client";
import { clearCallFacts } from "../call-facts";
import { forgetCall } from "../calls-cache";
import { herePath, plainPath } from "../plain-path";
import { clearPromisesDone } from "../promises-done";
// The report's own looks stay here, so the order of the styles stays as it is.
import "../call-signals.module.css";
import "../report-entities.module.css";
import { clearSpeakerProfiles } from "../speaker-profiles";
import { TOP_PLACE_LAYER, topPlace } from "../ui/top-place";
import type { ShellRecentCall } from "./shell-store";
import { useSlide } from "./use-slide";
import styles from "./recent-call-item.module.css";

const UNTITLED = "Untitled call";
const GAP = 6;
const EDGE = 8;

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters =
    parts.length > 1 ? parts[0][0] + parts[1][0] : name.trim().slice(0, 2);
  return letters.toUpperCase() || "·";
}
const noSubscription = () => () => {};

/** How the call stands, as the row's icon in line with the pages' icons above:
 *  a report, one being written (three moving bars), one that needs a look, or
 *  just a call. The row's words say it to a screen reader. */
function Mark({ tone = "idle" }: { tone?: ShellRecentCall["tone"] }) {
  const Icon =
    tone === "ready" ? FileText : tone === "attention" ? CircleAlert : Phone;
  return (
    <span className={styles.mark} data-tone={tone} aria-hidden="true">
      {tone === "active" ? (
        <>
          <i />
          <i />
          <i />
        </>
      ) : (
        <Icon size={15} strokeWidth={1.75} />
      )}
    </span>
  );
}

/** Whose call it is, on one line. The row's icon already says it is a call, so
 *  the narrow list drops "Call with"; a name still longer than its room slides
 *  to its end and back. The tip keeps the call's whole name. */
function Name({ call, whole }: { call: ShellRecentCall; whole: string }) {
  const room = useRef<HTMLSpanElement>(null);
  const words = useRef<HTMLSpanElement>(null);
  const short = whole.replace(/^call with\s+(?=\S)/i, "");
  useSlide(room, words, short);
  return (
    <span
      ref={room}
      className={styles.name}
      data-unnamed={call.name === UNTITLED ? "" : undefined}
    >
      <span ref={words}>{short}</span>
    </span>
  );
}

/**
 * One call in the sidebar's Recents: hover reveals a ⋯ menu (rename, copy
 * link, open in a new tab, delete). Rename opens an inline editor.
 * Only the call's owner may rename or delete it, so others' calls offer
 * just the link actions.
 */
export function RecentCallItem({
  call,
  href,
  onChange,
  index = 0,
  mine = true,
  owner = null,
}: {
  call: ShellRecentCall;
  href: string;
  /** Position in the list, for the staggered entrance. */
  index?: number;
  /** The viewer owns this call, so it may be renamed or deleted. */
  mine?: boolean;
  /** "You" or the owner's name, when the list can mix people. */
  owner?: string | null;
  /** The updated call, or null once it has been deleted. */
  onChange: (next: ShellRecentCall | null) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  // The open call's row is highlighted; the path is read on every render.
  const pathname = useSyncExternalStore(noSubscription, herePath, () => null);
  const current =
    pathname !== null &&
    href.includes(call.id) &&
    pathname ===
      plainPath(new URL(href, "https://sales-xray.invalid").pathname);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [copied, setCopied] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // Only where the browser has no popovers: the page's end (ui/top-place.ts).
  const [over, setOver] = useState<Element | null>(null);
  // Enter submits and the input then loses focus: save only once.
  const saving = useRef(false);

  // Owner, 18 Oct: the menu sat under the rows below it (each row's entrance
  // animation makes it its own layer). It now opens in the top layer, just
  // below the dots and over the page, so no row or date shows through it.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const anchor = moreRef.current;
    if (!menuOpen || !menu || !anchor) return;
    if (over) menu.style.zIndex = TOP_PLACE_LAYER;
    try {
      menu.showPopover?.();
    } catch {
      // Already open: it is fixed-position anyway.
    }
    const place = () => {
      const dots = anchor.getBoundingClientRect();
      const width = menu.offsetWidth;
      const height = menu.offsetHeight;
      const left =
        dots.left + width + EDGE <= window.innerWidth
          ? dots.left
          : Math.max(EDGE, dots.right - width);
      const below = dots.bottom + GAP + height + EDGE <= window.innerHeight;
      menu.style.left = `${left}px`;
      menu.style.top = `${
        below ? dots.bottom + GAP : Math.max(EDGE, dots.top - GAP - height)
      }px`;
      menu.dataset.side = below ? "bottom" : "top";
    };
    place();
    let frame = 0;
    const follow = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    // The delete question is taller than the list; keep it on screen.
    const resized =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(follow);
    resized?.observe(menu);
    window.addEventListener("resize", follow);
    document.addEventListener("scroll", follow, true);
    return () => {
      cancelAnimationFrame(frame);
      resized?.disconnect();
      window.removeEventListener("resize", follow);
      document.removeEventListener("scroll", follow, true);
      try {
        menu.hidePopover?.();
      } catch {
        // Already closed.
      }
    };
  }, [menuOpen, over]);

  useEffect(() => {
    if (!menuOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !rowRef.current?.contains(event.target) &&
        !menuRef.current?.contains(event.target)
      ) {
        setMenuOpen(false);
        setConfirmingDelete(false);
      }
    };
    const closeEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMenuOpen(false);
      setConfirmingDelete(false);
      moreRef.current?.focus();
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeEscape);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing]);

  function startRename() {
    setMenuOpen(false);
    setConfirmingDelete(false);
    setProblem("");
    setEditing(true);
  }

  async function saveRename(event?: FormEvent) {
    event?.preventDefault();
    if (saving.current) return;
    const typed = inputRef.current?.value.trim() ?? "";
    const current = call.name === UNTITLED ? "" : call.name;
    if (typed === current) {
      setEditing(false);
      return;
    }
    saving.current = true;
    setBusy(true);
    try {
      const label = await renameCall(
        call.id,
        typed || null,
        call.revision ?? 0,
      );
      onChange({
        ...call,
        name: label.displayName ?? UNTITLED,
        revision: label.revision,
      });
      setEditing(false);
      setProblem("");
    } catch {
      setProblem("Couldn’t rename this call. Try again.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(
        new URL(href, appOrigin(window.location.origin)).toString(),
      );
      setCopied(true);
      window.setTimeout(() => {
        setCopied(false);
        setMenuOpen(false);
      }, 900);
    } catch {
      setProblem("Couldn’t copy the link.");
    }
  }

  async function deleteCall() {
    if (busy) return;
    setBusy(true);
    try {
      const deleted = record(
        await acquisition(submissionPath(call.id), {
          method: "DELETE",
          headers: { "Idempotency-Key": `delete:${call.id}` },
        }),
      );
      if (!["deleting", "deleted"].includes(String(deleted.state)))
        throw new Error("delete_unconfirmed");
      clearCallFacts(call.id);
      clearSpeakerProfiles(call.id);
      clearPromisesDone(call.id);
      await forgetCall(call.id);
      setMenuOpen(false);
      // A full navigation discards the deleted report and its playback state.
      if (
        herePath() === plainPath(new URL(href, window.location.origin).pathname)
      )
        window.location.replace("/analysis/calls");
      onChange(null);
    } catch {
      setProblem("Couldn’t delete this call. Try again.");
      setBusy(false);
    }
  }

  // Until it has a saved name, the date beside it says which call it is.
  const shown = call.name === UNTITLED ? "Sales call" : call.name;
  const onTop = (menu: ReactNode) => (over ? createPortal(menu, over) : menu);

  return (
    <div
      ref={rowRef}
      className={styles.row}
      style={{ "--i": index } as CSSProperties}
      data-menu-open={menuOpen || undefined}
      data-editing={editing || undefined}
    >
      {editing ? (
        <form className={styles.renameForm} onSubmit={saveRename}>
          <Mark tone={call.tone} />
          <input
            data-sx-feature="shell_recent_call_item_call_name"
            ref={inputRef}
            className={styles.renameInput}
            defaultValue={call.name === UNTITLED ? "" : call.name}
            placeholder={UNTITLED}
            maxLength={120}
            aria-label="Call name"
            aria-invalid={problem ? true : undefined}
            disabled={busy}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setEditing(false);
                setProblem("");
              }
            }}
            onBlur={() => void saveRename()}
          />
        </form>
      ) : (
        <Link
          data-sx-feature="shell_recent_call_item_link_open"
          href={href}
          className={styles.link}
          title={[shown, owner && !mine ? `${owner}'s call` : null, call.status]
            .filter(Boolean)
            .join(" · ")}
          data-current={current ? "" : undefined}
          aria-current={current ? "page" : undefined}
        >
          <Mark tone={call.tone} />
          <Name call={call} whole={shown} />
          {call.status && <span className={styles.srOnly}>{call.status}</span>}
          {owner ? (
            <span
              className={styles.owner}
              data-mine={mine ? "" : undefined}
              title={mine ? "Your call" : `${owner}'s call`}
            >
              <span aria-hidden="true">{mine ? "You" : initials(owner)}</span>
              <span className={styles.srOnly}>
                {mine ? "Your call" : `${owner}'s call`}
              </span>
            </span>
          ) : null}
          <span className={styles.date}>{call.date}</span>
        </Link>
      )}
      {!editing && (
        <button
          data-sx-feature="shell_recent_call_item_menu_open"
          ref={moreRef}
          type="button"
          className={styles.more}
          aria-label={`More options for ${shown}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => {
            setOver(topPlace(event.currentTarget));
            setMenuOpen((open) => !open);
            setConfirmingDelete(false);
            setProblem("");
          }}
        >
          <Ellipsis size={16} aria-hidden="true" />
        </button>
      )}
      {menuOpen &&
        onTop(
          <div
            data-sx-feature="shell_recent_call_item_delete_this_call_and_menu"
            ref={menuRef}
            className={styles.menu}
            role="menu"
            aria-label={shown}
            popover="manual"
          >
            {confirmingDelete ? (
              <div className={styles.confirm}>
                <p>Delete this call and its report?</p>
                <div className={styles.confirmActions}>
                  <button
                    data-sx-feature="shell_recent_call_item_delete_call"
                    type="button"
                    role="menuitem"
                    className={styles.danger}
                    disabled={busy}
                    onClick={() => void deleteCall()}
                  >
                    {busy ? "Deleting…" : "Delete"}
                  </button>
                  <button
                    data-sx-feature="shell_recent_call_item_keep"
                    type="button"
                    role="menuitem"
                    disabled={busy}
                    onClick={() => setConfirmingDelete(false)}
                  >
                    Keep
                  </button>
                </div>
              </div>
            ) : (
              <>
                {mine ? (
                  <button
                    data-sx-feature="shell_recent_call_item_rename"
                    type="button"
                    role="menuitem"
                    onClick={startRename}
                  >
                    <Pencil size={14} aria-hidden="true" />
                    Rename
                  </button>
                ) : null}
                <button
                  data-sx-feature="shell_recent_call_item_copy_link"
                  type="button"
                  role="menuitem"
                  onClick={() => void copyLink()}
                >
                  <Link2 size={14} aria-hidden="true" />
                  {copied ? "Link copied" : "Copy link"}
                </button>
                <a
                  data-sx-feature="shell_recent_call_item_open_in_new_tab"
                  role="menuitem"
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => setMenuOpen(false)}
                >
                  <ExternalLink size={14} aria-hidden="true" />
                  Open in new tab
                </a>
                {mine ? (
                  <>
                    <span className={styles.separator} aria-hidden="true" />
                    <button
                      data-sx-feature="shell_recent_call_item_confirming_delete"
                      type="button"
                      role="menuitem"
                      className={styles.dangerItem}
                      onClick={() => setConfirmingDelete(true)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      Delete…
                    </button>
                  </>
                ) : null}
              </>
            )}
          </div>,
        )}
      {problem && (
        <p className={styles.problem} role="status">
          {problem}
        </p>
      )}
    </div>
  );
}
