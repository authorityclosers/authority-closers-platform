"use client";

/**
 * Mounted once in the app's frame for a signed-in person: takes a new version
 * at the next natural moment, and says so with a small pop-up, once per
 * version and phone. One pop-up at a time, only in a calm moment.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { useIPhoneApp } from "../in-app-client";
import { answerAccount } from "../leads/pending-answer";
import { onPhoneSignal } from "../leads/native-phone";
import { useUploadSnapshot } from "../hooks/upload-session";
import { notify } from "../notice-center";
import { herePath, plainPath } from "../plain-path";
import { useAppRouter } from "../shell/app-router";
import { leaveTo } from "../shell/leave-to";
import { claimUpdateCard } from "../shell/update-card-rules";
import { serverNow } from "../shell/updates-client";
import { useCanHere } from "../workspace-role";
import type { useShellUpdates } from "../shell/updates-store";
import { everyWhileSeen } from "../ui/while-seen";
import { useWorkspaceAccess } from "../workspace-access";
import {
  arrivedSince,
  keepArrival,
  keepOffered,
  keepTaken,
  mayTake,
  newsLines,
  offerSoon,
  takePlace,
  toldLately,
  waitingSince,
  wasOffered,
} from "./arrival";
import { busyWith, lastTap, lastTouch, watchCalm } from "./calm";
import { newsFor, type NewsEntry } from "./news";
import { takeByItself } from "./take-by-itself";
import {
  refreshUpdates,
  rereadPhone,
  servedRelease,
  takeStoreUpdate,
  takeUpdate,
  updatesNow,
  useAppUpdates,
  type Browser,
} from "./use-app-updates";
import { UpdateSheet, type Popup } from "./update-sheet";
import { say, waitingId, wayOf, type Facts } from "./update-state";

/** A version that waits this long while the app is in use offers itself. */
export const READY_AFTER_MS = 10 * 60_000;
const LOOK_EVERY_MS = 10 * 60_000;
const CALM_EVERY_MS = 2_000;
const HANDS_OFF_MS = 1_500;
/** Room between two pop-ups. */
const BETWEEN_MS = 5 * 60_000;
export const UPDATES_HREF = "/settings/app-updates";

let lastPopupAt = -Infinity;

/** Pages that are read or filled in from top to bottom: no pop-up over them. */
const quietPage = (path: string) =>
  /^\/analysis\/(?!calls(?:\/|$))/.test(path) ||
  path.startsWith("/welcome") ||
  path.startsWith(UPDATES_HREF);

const withoutStore = (): Facts => ({ ...updatesNow(), storeVersion: null });

type Next = Readonly<{ popup: Popup; shown: () => void }>;

/** What there is to say now, the most important first. */
export function nextPopup(
  facts: Facts,
  updates: Pick<ReturnType<typeof useShellUpdates>, "notes" | "status">,
  entries: readonly NewsEntry[],
  iPhone: boolean,
  now: number,
): Next | null {
  const { own } = facts;
  const since = arrivedSince(own, now);
  if (own && since !== null) {
    if (updates.status === "loading") return null;
    const lines = newsLines(entries, updates.notes, since, iPhone);
    // Another version minutes later: one pop-up tells both, a little later.
    if (lines.length && toldLately(now)) return null;
    if (lines.length)
      return {
        popup: { kind: "arrived", lines },
        shown: () => {
          keepArrival(own, true, now);
          let storage: Storage | null = null;
          try {
            storage = window.sessionStorage;
          } catch {}
          claimUpdateCard(storage);
        },
      };
    // Nothing a person sees: taken without a word.
    if (updates.status === "ready") keepArrival(own, false, now);
  }
  const { storeVersion } = facts;
  if (storeVersion && !wasOffered(`store:${storeVersion}`)) {
    const { title, line } = say("store", facts);
    return {
      popup: { kind: "store", title, line },
      shown: () => keepOffered(`store:${storeVersion}`),
    };
  }
  const id = waitingId(facts);
  if (
    id &&
    !wasOffered(`ready:${id}`) &&
    now - waitingSince(id, now) >= READY_AFTER_MS
  )
    return {
      popup: {
        kind: "ready",
        line: say("waiting", facts).line,
        takes: wayOf(facts) !== "hand",
      },
      shown: () => keepOffered(`ready:${id}`),
    };
  return null;
}

/** Never into an empty page: the website has to answer before it loads again. */
async function answers(): Promise<boolean> {
  try {
    await servedRelease();
    return true;
  } catch {
    return false;
  }
}

/** "Update now", from the pop-up or the page: a file on its way goes first. */
export async function takeNow(
  facts: Facts,
  uploading: boolean,
  browser?: Browser,
) {
  if (uploading) {
    notify({
      id: "app-update",
      tone: "info",
      title: "A file is still going up",
      message: "Update when it is done.",
    });
    return;
  }
  const reloads = wayOf(facts) === "reload";
  if ((!reloads || (await answers())) && (await takeUpdate(facts, browser)))
    return;
  notify({
    id: "app-update",
    tone: "error",
    title: "Couldn’t update from here",
    message: reloads
      ? "Look at your internet, then try again."
      : "Close the app fully, then open it again.",
  });
}

/** A file goes up, or the report asked for with it is being started: that
 *  order lives in this page only (upload-session.tsx). */
export function useUploading(): boolean {
  const upload = useUploadSnapshot();
  if (upload.phase === "saved")
    return ["checking", "starting"].includes(upload.analysis?.state ?? "");
  return upload.phase === "preparing" || upload.phase === "uploading";
}

export function UpdatesHost({
  updates,
}: {
  updates: ReturnType<typeof useShellUpdates>;
}) {
  const router = useAppRouter();
  const iPhone = useIPhoneApp();
  const can = useCanHere();
  const facts = useAppUpdates();
  const uploading = useUploading();
  const account = answerAccount(useWorkspaceAccess()?.context ?? null);
  const [popup, setPopup] = useState<Popup | null>(null);
  const [open, setOpen] = useState(false);
  const now = { facts, updates, can, iPhone, uploading, account, open };
  const latest = useRef(now);
  useEffect(() => {
    latest.current = now;
  });
  const busy = useCallback(
    () =>
      busyWith({
        account: latest.current.account,
        uploading: latest.current.uploading,
      }) !== null,
    [],
  );

  // An update closed the app on another screen: open that one again.
  const placed = useRef(false);
  useEffect(() => {
    if (placed.current || !router) return;
    placed.current = true;
    const path = takePlace(Date.now());
    if (path && herePath() === "/dashboard" && plainPath(path) !== "/dashboard")
      router.replace(path);
  }, [router]);

  useEffect(() => {
    const stopCalm = watchCalm();
    const first = window.setTimeout(() => void refreshUpdates(), 4_000);
    const stopLooks = everyWhileSeen(
      () => void refreshUpdates(),
      LOOK_EVERY_MS,
    );
    // Back in front, the Android app looks for new pages by itself: read what
    // it found once it has had a moment to download them.
    let after: number | undefined;
    const stopSignal = onPhoneSignal((signal) => {
      if (signal !== "resume") return;
      window.clearTimeout(after);
      after = window.setTimeout(() => void rereadPhone(), 45_000);
    });
    const stopTaking = takeByItself({
      way: () => wayOf(withoutStore()),
      reread: async (net) => {
        await (net ? refreshUpdates() : rereadPhone());
      },
      waiting: () => {
        const at = withoutStore();
        // Without internet the website has nothing to load again from; the
        // Android app's new copy is on the phone already.
        if (at.failed && wayOf(at) === "reload") return false;
        const id = waitingId(at);
        return id !== null && mayTake(id, Date.now());
      },
      busy,
      take: async () => {
        const id = waitingId(withoutStore());
        return id !== null && keepTaken(id, Date.now()) && takeUpdate();
      },
      lastTap,
      lastTouch,
      missed: () => {
        const id = waitingId(withoutStore());
        if (id) offerSoon(id);
      },
    });
    return () => {
      window.clearTimeout(first);
      window.clearTimeout(after);
      stopLooks();
      stopSignal();
      stopTaking();
      stopCalm();
    };
  }, [busy]);

  useEffect(() => {
    const look = () => {
      const at = latest.current;
      const now = Date.now();
      if (
        at.open ||
        document.visibilityState === "hidden" ||
        now - lastPopupAt < BETWEEN_MS ||
        now - lastTouch() < HANDS_OFF_MS ||
        quietPage(herePath()) ||
        busy()
      )
        return;
      const next = nextPopup(
        at.facts,
        at.updates,
        newsFor(at.can),
        at.iPhone,
        serverNow(),
      );
      if (!next) return;
      lastPopupAt = now;
      next.shown();
      setPopup(next.popup);
      setOpen(true);
    };
    const timer = window.setInterval(look, CALM_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [busy]);

  if (!popup) return null;
  const close = () => setOpen(false);
  return (
    <UpdateSheet
      popup={popup}
      open={open}
      onClose={close}
      onGo={() => {
        close();
        if (popup.kind === "arrived") leaveTo(UPDATES_HREF, router);
        else if (popup.kind === "store") void takeStoreUpdate(facts);
        else void takeNow(facts, uploading);
      }}
    />
  );
}

/** Tests: a pop-up may show at once. */
export function resetPopupsForTests() {
  lastPopupAt = -Infinity;
}
