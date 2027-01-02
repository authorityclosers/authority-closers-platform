"use client";

/**
 * The seller's unsent changes, always in sight (owner, 24 Oct 2026, P0:
 * never a silent failure). Mounted in the app frame, it:
 * - sends what waits at the start, after signing in, on reconnect, on return
 *   to the app, and when the next retry is due (write-queue.ts);
 * - shows a corner card while anything waits ("1 change not sent yet", with
 *   Send now), then "All changes saved" once it has gone;
 * - shows each change the server refused when sent again, with its words and
 *   Open lead, so nothing is dropped without the person seeing it. Opening the
 *   lead keeps the change: the card then offers Send again, on the lead as it
 *   is now; only closing the card lets it go;
 * - shows a change the server keeps failing on the same way, while the others
 *   go on: Send again, or close the card to drop it.
 */

import { useEffect, useRef, useState } from "react";

import { when } from "../leads/leads-client";
import { tasksChanged } from "../leads/tasks-changed";
import { dismissNotice, notify } from "../notice-center";
import { useAppRouter } from "../shell/app-router";
import { leaveTo } from "../shell/leave-to";
import { telemetry } from "../telemetry";
import { useWorkspaceAccess } from "../workspace-access";
import { onWorkspaceChange } from "../workspace-change";
import {
  discardWrite,
  loadWriteMirror,
  replayWrites,
  resendWrite,
  retryStorage,
  setWriteIdentity,
  unsentWrites,
  useWrites,
  writtenTime,
  writtenWords,
  type QueuedWrite,
} from "./write-queue";

export const WAITING_NOTICE = "writes-waiting";
export const STORAGE_NOTICE = "writes-storage";
/** How long a change may be on its way, online, before the card says it waits. */
export const WAITING_GRACE_MS = 2_500;

/** The leads page opened on one lead (leads-client.ts leadLink). */
const leadHref = (leadId: string) =>
  `/leads?lead=${encodeURIComponent(leadId)}`;

/** The lead moved on, or it waited too long: the same words may still go. */
const mayGoAgain = (item: QueuedWrite) =>
  item.status === 409 || item.status === null || item.status === 0;

/** Given to somebody else, or deleted: there is no lead to open here. */
const leadGone = (item: QueuedWrite) =>
  item.lead !== null && item.status === 404;

function refusedMessage(item: QueuedWrite, looked: boolean): string {
  const why = item.stuck
    ? "Sales XRay couldn't save this one. It is kept on this phone."
    : leadGone(item)
      ? "This lead isn't on your desk any more."
      : item.status === 409
        ? "The lead changed before this could be sent."
        : item.status === null || item.status === 0
          ? "It waited too long to be sent."
          : "Sales XRay didn't accept it.";
  const words = writtenWords(item);
  const time = writtenTime(item);
  const next = item.stuck
    ? " Send it again, or close this to drop it."
    : leadGone(item)
      ? ""
      : !item.lead
        ? mayGoAgain(item)
          ? ""
          : " Enter it again."
        : !mayGoAgain(item)
          ? " Open the lead and enter it again."
          : looked
            ? " Still right? Send it again."
            : " Look at the lead, then send it again.";
  return `${why}${next}${
    words
      ? ` You wrote: “${words.length > 140 ? `${words.slice(0, 140)}…` : words}”${time ? `, ${when(time)}` : ""}`
      : ""
  }`;
}

export function WriteSync() {
  // The App Router, or null where none is drawn (tests, static previews).
  const router = useAppRouter();
  const access = useWorkspaceAccess();
  const context = access?.authenticated === true ? access.context : null;
  const who = context ? `${context.personId}:${context.tenantId}` : null;

  // At the start and after signing in: what waits for this person goes now.
  useEffect(() => {
    setWriteIdentity(who);
    // Copies only IndexedDB kept (an app closed right after a save) join first.
    if (who) void loadWriteMirror().then(() => replayWrites({ force: true }));
  }, [who]);

  // Again on reconnect and on return to the app.
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === "visible")
        void replayWrites({ force: true });
    };
    window.addEventListener("online", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("online", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, []);

  const {
    waiting,
    check,
    stuck,
    sending,
    nextAt,
    signIn,
    storageFull,
    oldestAt,
    failed,
    elsewhere,
  } = useWrites();

  // The session has moved to another workspace (another tab, or a switch whose
  // answer was lost): the account is read again and the app follows it.
  const lookAgain = useRef(access?.retry);
  useEffect(() => {
    lookAgain.current = access?.retry;
  });
  useEffect(() => {
    if (elsewhere) lookAgain.current?.();
  }, [elsewhere, nextAt]);

  // And when the next retry is due; set anew after each round, whose next one
  // may be due at the very same time.
  useEffect(() => {
    if (!nextAt || sending) return;
    const timer = window.setTimeout(
      () => void replayWrites(),
      Math.max(1_000, nextAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [nextAt, sending]);

  const shown = useRef(0);
  useEffect(() => {
    if (waiting > 0) {
      const show = () => {
        shown.current = waiting;
        notify({
          id: WAITING_NOTICE,
          tone: "info",
          title:
            waiting === 1
              ? "1 change not sent yet"
              : `${waiting} changes not sent yet`,
          message: signIn
            ? "Kept on this phone. Sign in again and it goes to Sales XRay."
            : "Kept on this phone. It goes to Sales XRay as soon as it answers.",
          action: {
            label: sending ? "Sending…" : "Send now",
            run: () => void replayWrites({ force: true }),
          },
          // Closing it hides it until something changes; the change still waits.
          onDismiss: async () => undefined,
        });
      };
      // Online, a save usually goes within a second: the card waits a moment,
      // and a change sent in that moment never flashes it over the sheet
      // (Redmi QA G2, 10 Nov 2026: every note and outcome flashed "1 change
      // not sent yet" for half a second). Once a send has failed, offline, or
      // signed out, at once; once shown, it keeps its count.
      const now =
        shown.current > 0 ||
        signIn ||
        failed ||
        (typeof navigator !== "undefined" && navigator.onLine === false);
      if (now) {
        show();
        return;
      }
      const timer = window.setTimeout(show, WAITING_GRACE_MS);
      return () => window.clearTimeout(timer);
    }
    if (shown.current > 0) {
      shown.current = 0;
      dismissNotice(WAITING_NOTICE);
      // A task that waited here is on the list now.
      tasksChanged();
      // Saved only when nothing is left: a refused or stuck one has its card.
      if (!check.length && !stuck.length)
        notify({
          id: "writes-sent",
          tone: "success",
          title: "All changes saved",
        });
    }
  }, [waiting, sending, signIn, check.length, stuck.length, failed]);

  // A stuck one is not in that count: once it has gone, the lists read again too.
  const held = useRef(0);
  useEffect(() => {
    if (stuck.length < held.current) tasksChanged();
    held.current = stuck.length;
  }, [stuck.length]);

  // The phone's storage refused: say so, never lose it silently (orchestrator,
  // 24 Oct 2026). The changes wait in the app while it runs; Try again stores them.
  useEffect(() => {
    if (!storageFull) {
      dismissNotice(STORAGE_NOTICE);
      return;
    }
    const count = waiting + check.length + stuck.length;
    notify({
      id: STORAGE_NOTICE,
      tone: "error",
      noReport: true,
      title: "Couldn't save on this phone",
      message: `${count === 1 ? "1 change waits" : `${count} changes wait`} only while Sales XRay stays open. Free some space on this phone, then try again.`,
      action: { label: "Try again", run: () => void retryStorage() },
      onDismiss: async () => undefined,
    });
  }, [storageFull, waiting, check.length, stuck.length]);

  // Admin sees phones holding unsent work: counts and age only, never what
  // the changes say (orchestrator, 24 Oct 2026).
  const reported = useRef<string | null>(null);
  useEffect(() => {
    if (!who) return;
    const unsent = waiting + stuck.length;
    const key = `${who}:${unsent}:${check.length}`;
    if (reported.current === key) return;
    const first = reported.current === null;
    reported.current = key;
    if (first && !unsent && !check.length) return;
    telemetry.track("sx.writes_waiting", {
      waiting: unsent,
      refused: check.length,
      oldest_min: oldestAt
        ? Math.min(
            43_200,
            Math.max(0, Math.round((Date.now() - oldestAt) / 60_000)),
          )
        : 0,
    });
  }, [who, waiting, check.length, stuck.length, oldestAt]);

  // Each card belongs to its person and workspace (persona QA, 31 Oct 2026): it
  // shows only while its change is theirs, goes the moment it isn't, and its Open
  // lead never leads into another workspace.
  const cards = useRef(new Set<string>());
  // Changes whose lead was opened from their card: they offer Send again.
  const [looked, setLooked] = useState<ReadonlySet<string>>(new Set());
  const current = useRef(who);
  useEffect(() => {
    current.current = who;
  }, [who]);
  useEffect(() => {
    const mine = [...check, ...stuck].filter((item) => item.identity === who);
    const keep = new Set(mine.map((item) => `writes-check-${item.id}`));
    for (const id of cards.current)
      if (!keep.has(id)) {
        dismissNotice(id);
        cards.current.delete(id);
      }
    for (const item of mine) {
      const id = `writes-check-${item.id}`;
      cards.current.add(id);
      const lead = leadGone(item) ? null : item.lead;
      const again =
        item.stuck || (mayGoAgain(item) && (!lead || looked.has(item.id)));
      const sendAgain = () => {
        void resendWrite(item.id).then((sent) => {
          if (!sent)
            notify({
              id: "writes-again",
              tone: "info",
              title: "Not sent yet",
              message: item.stuck
                ? "Sales XRay couldn't save it yet. It is still on this phone."
                : "Check your internet, then send it again.",
              timeout: 6000,
            });
          else if (
            item.stuck &&
            !unsentWrites().some((one) => one.id === item.id)
          )
            notify({ id: "writes-sent", tone: "success", title: "Saved" });
        });
      };
      notify({
        id,
        tone: "error",
        noReport: true,
        title: item.stuck
          ? `${item.label} isn't saved yet`
          : `${item.label} wasn't saved`,
        message: refusedMessage(item, again),
        action: again
          ? { label: "Send again", run: sendAgain }
          : lead
            ? {
                label: "Open lead",
                icon: "open",
                run: () => {
                  // The change stays on this phone: the card now sends it.
                  setLooked((known) => new Set([...known, item.id]));
                  // In the app, never a reload: the frame stays and Leads shows
                  // its own loading rows (QA robot 18bb2450, 3 Nov 2026: blank
                  // for over a second on a slow network).
                  if (current.current === item.identity)
                    leaveTo(leadHref(lead), router);
                },
              }
            : undefined,
        onDismiss: async () => discardWrite(item.id),
      });
    }
  }, [check, stuck, who, router, looked]);
  // A workspace switch in place: every card of the one left goes at once.
  useEffect(
    () =>
      onWorkspaceChange(() => {
        for (const id of cards.current) dismissNotice(id);
        cards.current.clear();
      }),
    [],
  );

  return null;
}
