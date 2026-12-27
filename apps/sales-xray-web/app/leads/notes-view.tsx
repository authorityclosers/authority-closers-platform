"use client";

/**
 * Notes (owner, 24 Oct 2026: "she has to see notes ... she just can't"; v0.89):
 * everything written on the seller's leads, newest first, a note on its own or
 * the remark saved with a call's outcome, with who wrote it and when. A few
 * words find the notes that say them. A tap opens the lead at that note.
 */

import { NotebookPen, Search } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { displayName, shortName } from "../display-name";
import { notify } from "../notice-center";
import { SlideText } from "../report-library/call-parts";
import { Avatar, Button, Empty, SkeletonRow } from "../ui/kit";
import { LeadsError, ago, readNotes, type ActivityItem } from "./leads-client";
import {
  keepOnEntry,
  leaveAtRow,
  onEntry,
  useBackAtRow,
} from "./notes/left-at";
import { useLastAnswer } from "../shell/last-answer";
import styles from "./notes.module.css";

type Loaded = {
  q: string;
  items: ActivityItem[];
  next: string | null;
};

/** The words looked for: two letters at least, else none. */
export function notesQuery(text: string): string {
  const words = text.trim();
  return words.length >= 2 ? words : "";
}

/** The list's own shape while it is read. */
function NotesGhost() {
  return (
    <ol className={styles.list} aria-busy="true">
      {Array.from({ length: 6 }, (_, index) => (
        <li key={index} className={styles.ghost}>
          <SkeletonRow avatar={36} lines={3} end={false} />
        </li>
      ))}
    </ol>
  );
}

/** The page's own shape while it opens, so nothing moves when it is here. */
export function NotesLoading() {
  return (
    <section className={styles.notes} aria-label="Notes">
      <span className={styles.find} aria-hidden="true">
        <Search size={16} />
      </span>
      <NotesGhost />
    </section>
  );
}

/** The words looked for, on this page's history entry. */
const WORDS = "sxNotes";
const never = () => () => undefined;

export function NotesView({
  onOpen,
  now = () => new Date(),
}: {
  /** Open the lead at the note written at this time. */
  onOpen: (leadId: string, at: string) => void;
  now?: () => Date;
}) {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [older, setOlder] = useState(false);
  // The newest notes as they stood last. What was searched for is not kept.
  const { last, keep, refused } = useLastAnswer<Loaded>(
    q ? null : "notes",
    (value) => Array.isArray((value as Loaded).items),
  );
  const [gone, setGone] = useState(false);
  // Back from a lead finds the search as it was left (after the first render,
  // so the server's page and this one are the same).
  const hydrated = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  const [restored, setRestored] = useState(false);
  if (hydrated && !restored) {
    setRestored(true);
    const words = onEntry(WORDS);
    if (words) {
      setText(words);
      setQ(notesQuery(words));
    }
  }

  // A short pause after typing, so each letter is not a read.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setQ(notesQuery(text));
      keepOnEntry(WORDS, text);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [text]);

  useEffect(() => {
    const controller = new AbortController();
    readNotes(q || null, null, controller.signal).then(
      (page) => {
        const read = { q, items: page.items, next: page.next_before };
        keep(read);
        setLoaded(read);
      },
      (reason: unknown) => {
        if (reason instanceof DOMException && reason.name === "AbortError")
          return;
        if (refused(reason)) setGone(true);
        notify({
          id: "notes-failed",
          tone: "error",
          title: "Notes didn't load",
          message: reason instanceof LeadsError ? reason.message : "Try again.",
        });
      },
    );
    return () => controller.abort();
  }, [q, keep, refused]);

  const shown = loaded && loaded.q === q ? loaded : q || gone ? null : last;

  const showOlder = async () => {
    if (!shown?.next) return;
    setOlder(true);
    try {
      const page = await readNotes(q || null, shown.next);
      setLoaded((value) => {
        // The newest page came meanwhile: these are not the ones after it.
        if (value && (value.q !== q || value.next !== shown.next)) return value;
        const above = value ?? shown;
        return {
          ...above,
          items: [...above.items, ...page.items],
          next: page.next_before,
        };
      });
    } catch (reason) {
      notify({
        id: "notes-older-failed",
        tone: "error",
        title: "Older notes didn't load",
        message: reason instanceof LeadsError ? reason.message : "Try again.",
      });
    } finally {
      setOlder(false);
    }
  };

  const items = shown?.items ?? [];
  const list = useRef<HTMLOListElement>(null);
  useBackAtRow(list, items.length > 0);
  return (
    <section className={styles.notes} aria-label="Notes">
      <label className={styles.find}>
        <Search size={16} aria-hidden="true" />
        <input
          type="search"
          value={text}
          placeholder="Search notes"
          aria-label="Search notes"
          maxLength={80}
          enterKeyHint="search"
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      {!shown ? (
        <NotesGhost />
      ) : items.length === 0 ? (
        <Empty
          icon={NotebookPen}
          title={q ? "No notes say that" : "No notes yet"}
          text={
            q
              ? "Try other words, or a lead's name."
              : "Notes you write on a lead, and after a call, show here, newest first."
          }
        />
      ) : (
        <ol className={styles.list} aria-label="Notes, newest first" ref={list}>
          {items.map((item) => (
            <li key={item.event_id} data-left-row={item.event_id}>
              <button
                type="button"
                className={styles.row}
                data-lead-row=""
                onClick={() => {
                  leaveAtRow(item.event_id);
                  onOpen(item.lead_id, item.event.at);
                }}
              >
                <Avatar name={displayName(item.lead_name)} size={36} />
                <span className={styles.text}>
                  <strong>
                    <SlideText>{displayName(item.lead_name)}</SlideText>
                  </strong>
                  <small>{item.event.note}</small>
                  <span className={styles.by}>
                    {item.event.actor_name ? (
                      <Avatar
                        name={displayName(item.event.actor_name)}
                        photoUrl={
                          item.event.actor_photo_url ??
                          (item.event.actor_person_id
                            ? `/v1/people/${encodeURIComponent(item.event.actor_person_id)}/photo`
                            : undefined)
                        }
                        size={18}
                      />
                    ) : null}
                    <span>
                      {[
                        item.event.actor_name
                          ? shortName(item.event.actor_name)
                          : null,
                        item.stage_label,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                </span>
                <time dateTime={item.event.at}>
                  {ago(item.event.at, now())}
                </time>
              </button>
            </li>
          ))}
        </ol>
      )}
      {shown?.next ? (
        <Button variant="ghost" onClick={showOlder} disabled={older}>
          {older ? "Loading…" : "Show older"}
        </Button>
      ) : null}
    </section>
  );
}
