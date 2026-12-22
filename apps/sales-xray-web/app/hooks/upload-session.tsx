"use client";

import type { AcquisitionError } from "../acquisition-client";
import { audioFormat, sizeBand, track } from "../telemetry";
import {
  createContext,
  useContext,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

export type UploadMeta = Readonly<{
  intentId: string;
  fileName: string;
  totalBytes: number;
  /** The report language chosen with the consent; an adopting view keeps it. */
  reportLanguage: string | null;
  /** The intake that owns the upload, for links back to it. */
  homeHref: string;
  /** Filled after hashing locally, before the source PUT begins. */
  sourceSha256: string | null;
}>;

/**
 * The analysis start a saved upload's Analyse click authorized. It lives only
 * in this document's memory; a reload or another view never recreates it.
 */
export type AnalysisStart =
  | Readonly<{ state: "checking" | "starting" }>
  | Readonly<{ state: "accepted" }>
  | Readonly<{
      state: "needs_action";
      message: string;
      /** The server's own refusal, when that is what stopped it. */
      refusal?: AcquisitionError;
    }>;

export type AnalysisStartSettled = Extract<
  AnalysisStart,
  { state: "accepted" | "needs_action" }
>;

const START_FAILED =
  "Your recording is saved, but analysis could not be started. Open the call to try again.";

type ActiveUpload = UploadMeta &
  (
    | Readonly<{ phase: "preparing" }>
    | Readonly<{ phase: "uploading" }>
    | Readonly<{
        phase: "saved";
        submissionId: string;
        analysis?: AnalysisStart;
      }>
    | Readonly<{
        phase: "interrupted";
        reconciliation: "unknown" | "missing";
      }>
  );

export type UploadSnapshot =
  | Readonly<{ phase: "idle" }>
  | (ActiveUpload & Readonly<{ viewed: boolean }>)
  | Readonly<{ phase: "account_changed"; viewed: false }>;

export type UploadAccountContext = Readonly<{
  personId: string;
  sessionId: string;
  tenantId: string;
}>;

export type UploadAccountObservation = Readonly<{
  status: string;
  authenticated: boolean | null;
  context: UploadAccountContext | null;
}>;

function accountKeyOf(context: UploadAccountContext) {
  return JSON.stringify([
    context.personId,
    context.sessionId,
    context.tenantId,
  ]);
}

export class UploadCancelledError extends Error {
  constructor() {
    super("upload_cancelled");
    this.name = "UploadCancelledError";
  }
}

export class UploadInProgressError extends Error {
  constructor() {
    super("upload_in_progress");
    this.name = "UploadInProgressError";
  }
}

export class UploadReconciliationRequiredError extends Error {
  constructor() {
    super("upload_reconciliation_required");
    this.name = "UploadReconciliationRequiredError";
  }
}

const IDLE: UploadSnapshot = Object.freeze({ phase: "idle" });

/**
 * Owns the one live source upload for this document. It is mounted by the root
 * layout, which persists across App Router client navigation, so the transport
 * is not aborted when the view that started it unmounts. A full reload still
 * ends it: while bytes are in flight the store asks the browser to confirm
 * leaving. It records only transport facts; it never infers analysis progress.
 */
export class UploadSessionStore {
  private snapshot: UploadSnapshot = IDLE;
  private readonly listeners = new Set<() => void>();
  private controller: AbortController | null = null;
  private startController: AbortController | null = null;
  private live: Promise<unknown> | null = null;
  private retainedFile: Readonly<{ intentId: string; file: File }> | null =
    null;
  private viewers = 0;
  private arrived: number | null = null;
  private readonly arrivedListeners = new Set<() => void>();
  private accountKey: string | null = null;
  private accountObserved = false;
  private uploadOwnerKey: string | null = null;
  private uploadOwnerObserved = false;
  private signOutLocked = false;

  private readonly confirmLeave = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    // Older browsers show the prompt only when a return value is set.
    event.returnValue = "";
  };

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = () => this.snapshot;

  /** How much has gone has its own listeners: it changes many times a second,
   *  and only what shows it is drawn again. */
  readonly subscribeArrived = (listener: () => void) => {
    this.arrivedListeners.add(listener);
    return () => {
      this.arrivedListeners.delete(listener);
    };
  };

  readonly getArrived = () => this.arrived;

  /** Bind transport memory to the existing server-confirmed workspace. */
  observeAccount(observation: UploadAccountObservation) {
    const nextKey = observation.context
      ? accountKeyOf(observation.context)
      : observation.status === "unauthenticated"
        ? null
        : undefined;
    // Loading, chooser and unavailable states do not establish a different
    // identity. Keep the last confirmed binding until the server resolves it.
    if (nextKey === undefined) return;
    if (!this.accountObserved) {
      this.accountObserved = true;
      this.accountKey = nextKey;
      return;
    }
    if (nextKey === this.accountKey) return;
    this.accountKey = nextKey;
    if (
      this.snapshot.phase === "preparing" ||
      this.snapshot.phase === "uploading" ||
      this.snapshot.phase === "interrupted"
    ) {
      const currentController = this.controller;
      this.controller = null;
      this.live = null;
      this.retainedFile = null;
      this.uploadOwnerKey = null;
      this.uploadOwnerObserved = false;
      this.guardUnload(false);
      this.publishAccountChanged();
      // Invalidate the task's completion handler before aborting it so an
      // old-account response cannot replace the explicit warning.
      currentController?.abort();
    } else if (this.snapshot.phase === "saved") {
      const currentStart = this.startController;
      this.startController = null;
      this.retainedFile = null;
      this.guardUnload(false);
      this.publish(null);
      // The authorization belonged to the previous identity; its late result
      // is dropped because the start is no longer the current owner.
      currentStart?.abort();
    }
  }

  requiresSignOutConfirmation() {
    return (
      this.snapshot.phase === "preparing" ||
      this.snapshot.phase === "uploading" ||
      this.snapshot.phase === "interrupted" ||
      this.snapshot.phase === "account_changed"
    );
  }

  beginSignOut(confirmedUnresolved = false): boolean {
    if (this.signOutLocked) return false;
    if (this.requiresSignOutConfirmation() && !confirmedUnresolved)
      return false;
    this.signOutLocked = true;
    return true;
  }

  cancelSignOut() {
    this.signOutLocked = false;
  }

  /** Called only after the canonical logout endpoint confirms 204. */
  completeSignOut() {
    const currentController = this.controller;
    const currentStart = this.startController;
    this.controller = null;
    this.startController = null;
    this.live = null;
    this.retainedFile = null;
    this.accountKey = null;
    this.accountObserved = true;
    this.uploadOwnerKey = null;
    this.uploadOwnerObserved = false;
    this.signOutLocked = false;
    this.guardUnload(false);
    this.publish(null);
    currentController?.abort();
    currentStart?.abort();
  }

  /**
   * Starts the transport. Only one upload may be live at a time. `start`, when
   * given, is the analysis start the same click authorized; the store owns it
   * after the source is saved so client navigation cannot drop or repeat it.
   */
  run<T extends { submissionId: string }>(
    meta: UploadMeta,
    file: File,
    task: (signal: AbortSignal) => Promise<T>,
    start?: (
      saved: T,
      signal: AbortSignal,
      onPhase: (phase: "checking" | "starting") => void,
    ) => Promise<AnalysisStartSettled>,
  ): Promise<T> {
    if (this.signOutLocked) return Promise.reject(new UploadInProgressError());
    if (
      this.startController ||
      this.snapshot.phase === "preparing" ||
      this.snapshot.phase === "uploading"
    )
      return Promise.reject(new UploadInProgressError());
    if (this.snapshot.phase === "interrupted") {
      if (
        this.snapshot.intentId !== meta.intentId ||
        this.snapshot.fileName !== meta.fileName ||
        this.snapshot.totalBytes !== meta.totalBytes ||
        this.snapshot.reportLanguage !== meta.reportLanguage ||
        this.snapshot.homeHref !== meta.homeHref ||
        this.retainedFile?.intentId !== meta.intentId ||
        this.retainedFile.file !== file
      )
        return Promise.reject(new UploadReconciliationRequiredError());
    }
    const controller = new AbortController();
    this.controller = controller;
    this.uploadOwnerKey = this.accountKey;
    this.uploadOwnerObserved = this.accountObserved;
    this.retainedFile = { intentId: meta.intentId, file };
    this.publish({ ...meta, phase: "preparing" });
    this.guardUnload(true);
    // Analytics only: the file's size band and format, never its name.
    const began = Date.now();
    track("sx.upload_started", {
      size_band: sizeBand(meta.totalBytes),
      format: audioFormat(meta.fileName),
    });
    const ended = (outcome: "saved" | "interrupted" | "cancelled") =>
      track("sx.upload_finished", {
        outcome,
        seconds: Math.round((Date.now() - began) / 1000),
      });
    const live = Promise.resolve()
      .then(() => {
        if (controller.signal.aborted) throw new UploadCancelledError();
        return task(controller.signal);
      })
      .then(
        (result) => {
          ended("saved");
          if (this.controller === controller) {
            this.retainedFile = null;
            this.finish({
              ...this.latestMeta(meta),
              phase: "saved",
              submissionId: result.submissionId,
              ...(start ? { analysis: { state: "checking" } as const } : {}),
            });
            if (start)
              this.beginStart(result.submissionId, (signal, onPhase) =>
                start(result, signal, onPhase),
              );
          }
          return result;
        },
        (error: unknown) => {
          const cancelled = controller.signal.aborted;
          ended(cancelled ? "cancelled" : "interrupted");
          if (this.controller === controller)
            this.finish({
              ...this.latestMeta(meta),
              phase: "interrupted",
              reconciliation: "unknown",
            });
          throw cancelled ? new UploadCancelledError() : error;
        },
      );
    this.live = live;
    // Views attach their own handlers; this keeps an unobserved rejection quiet.
    live.catch(() => {});
    return live;
  }

  /** The live transport of an upload started by an earlier view. */
  adopt(intentId: string): Promise<unknown> | null {
    return (this.snapshot.phase === "preparing" ||
      this.snapshot.phase === "uploading") &&
      this.snapshot.intentId === intentId
      ? this.live
      : null;
  }

  /** The selected File remains in memory while the outcome is unresolved. */
  fileFor(intentId: string): File | null {
    if (
      this.snapshot.phase === "idle" ||
      this.snapshot.phase === "saved" ||
      this.snapshot.phase === "account_changed" ||
      this.snapshot.intentId !== intentId ||
      this.retainedFile?.intentId !== intentId
    )
      return null;
    return this.retainedFile.file;
  }

  canReconcile(intentId: string) {
    return (
      this.snapshot.phase === "interrupted" &&
      this.snapshot.intentId === intentId &&
      this.accountObserved &&
      this.uploadOwnerObserved &&
      this.accountKey === this.uploadOwnerKey
    );
  }

  sourceDigest(intentId: string, sha256: string) {
    if (
      (this.snapshot.phase === "preparing" ||
        this.snapshot.phase === "uploading" ||
        this.snapshot.phase === "interrupted") &&
      this.snapshot.intentId === intentId
    )
      this.publish({ ...this.snapshot, sourceSha256: sha256 });
  }

  markReconciled(intentId: string, submissionId: string) {
    const current = this.snapshot;
    if (
      (current.phase !== "preparing" &&
        current.phase !== "uploading" &&
        current.phase !== "interrupted") ||
      current.intentId !== intentId
    )
      return;
    this.retainedFile = null;
    this.controller = null;
    this.live = null;
    this.guardUnload(false);
    this.publish({ ...current, phase: "saved", submissionId });
  }

  markMissing(intentId: string) {
    const current = this.snapshot;
    if (
      (current.phase !== "preparing" &&
        current.phase !== "uploading" &&
        current.phase !== "interrupted") ||
      current.intentId !== intentId
    )
      return;
    this.controller = null;
    this.live = null;
    this.guardUnload(false);
    this.publish({
      ...current,
      phase: "interrupted",
      reconciliation: "missing",
    });
  }

  /** Aborts the transport. The outcome stays unknown until it is read back. */
  cancel(intentId: string) {
    if (
      (this.snapshot.phase === "preparing" ||
        this.snapshot.phase === "uploading") &&
      this.snapshot.intentId === intentId
    )
      this.controller?.abort();
  }

  markSending(intentId: string) {
    const current = this.snapshot;
    if (current.phase === "preparing" && current.intentId === intentId)
      this.publish({ ...current, phase: "uploading" });
  }

  /**
   * How much of the file has gone, as the browser counts its bytes: 0-1 in
   * whole percents, 1 only when all of it has; null when it can't be told.
   */
  markArrived(intentId: string, fraction: number | null) {
    const current = this.snapshot;
    if (current.phase === "uploading" && current.intentId === intentId)
      this.setArrived(fraction);
  }

  /** The saved call whose authorized analysis start is still running. */
  startingSubmissionId(): string | null {
    return this.startController && this.snapshot.phase === "saved"
      ? this.snapshot.submissionId
      : null;
  }

  /** Clears a finished outcome once a view has shown or applied it. */
  settle(intentId: string) {
    // Opening the call or remounting a view never drops a pending start.
    if (this.startController) return;
    if (
      this.snapshot.phase === "saved" &&
      this.snapshot.intentId === intentId
    ) {
      this.retainedFile = null;
      this.uploadOwnerKey = null;
      this.uploadOwnerObserved = false;
      this.publish(null);
    }
  }

  /**
   * Clears the saved outcome once a server read, made for `context`, lists
   * this exact call with a ready report. Acceptance alone never clears it, a
   * pending start is never dropped, and a read for another identity than the
   * one that started the upload is ignored.
   */
  settleReportReady(submissionId: string, context: UploadAccountContext) {
    const current = this.snapshot;
    const key = accountKeyOf(context);
    if (
      current.phase !== "saved" ||
      current.submissionId !== submissionId ||
      !this.accountObserved ||
      !this.uploadOwnerObserved ||
      this.accountKey !== key ||
      this.uploadOwnerKey !== key
    )
      return;
    this.settle(current.intentId);
  }

  /** A view that shows the upload itself hides the minimized indicator. */
  view(): () => void {
    this.viewers += 1;
    this.refreshViewed();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.viewers -= 1;
      this.refreshViewed();
    };
  }

  private beginStart(
    submissionId: string,
    start: (
      signal: AbortSignal,
      onPhase: (phase: "checking" | "starting") => void,
    ) => Promise<AnalysisStartSettled>,
  ) {
    const controller = new AbortController();
    this.startController = controller;
    // Leaving now would lose the in-memory authorization; ask first.
    this.guardUnload(true);
    const publishAnalysis = (analysis: AnalysisStart) => {
      const current = this.snapshot;
      if (
        this.startController !== controller ||
        current.phase !== "saved" ||
        current.submissionId !== submissionId
      )
        return;
      this.publish({ ...current, analysis });
    };
    const settle = (settled: AnalysisStartSettled) => {
      if (this.startController !== controller) return;
      publishAnalysis(settled);
      this.startController = null;
      this.guardUnload(false);
    };
    void Promise.resolve()
      .then(() => {
        if (controller.signal.aborted) throw new UploadCancelledError();
        return start(controller.signal, (state) => publishAnalysis({ state }));
      })
      .then(settle, () =>
        settle({ state: "needs_action", message: START_FAILED }),
      );
  }

  private finish(next: ActiveUpload) {
    this.controller = null;
    this.live = null;
    // A failed transport does not prove that the server rejected the bytes.
    // Keep the native leave prompt until a safe read resolves that ambiguity.
    this.guardUnload(
      next.phase === "interrupted" && next.reconciliation === "unknown",
    );
    this.publish(next);
  }

  private latestMeta(meta: UploadMeta): UploadMeta {
    const current = this.snapshot;
    return current.phase !== "idle" &&
      current.phase !== "account_changed" &&
      current.intentId === meta.intentId
      ? { ...meta, sourceSha256: current.sourceSha256 ?? meta.sourceSha256 }
      : meta;
  }

  private guardUnload(active: boolean) {
    if (typeof window === "undefined") return;
    if (active) window.addEventListener("beforeunload", this.confirmLeave);
    else window.removeEventListener("beforeunload", this.confirmLeave);
  }

  private publish(next: ActiveUpload | null) {
    this.snapshot = next ? { ...next, viewed: this.viewers > 0 } : IDLE;
    if (next?.phase !== "uploading") this.setArrived(null);
    for (const listener of [...this.listeners]) listener();
  }

  private publishAccountChanged() {
    this.snapshot = { phase: "account_changed", viewed: false };
    this.setArrived(null);
    for (const listener of [...this.listeners]) listener();
  }

  private setArrived(fraction: number | null) {
    const next =
      fraction === null
        ? null
        : Math.floor(Math.min(1, Math.max(0, fraction)) * 100 + 1e-9) / 100;
    if (next === this.arrived) return;
    this.arrived = next;
    for (const listener of [...this.arrivedListeners]) listener();
  }

  private refreshViewed() {
    const current = this.snapshot;
    const viewed = this.viewers > 0;
    if (
      current.phase === "idle" ||
      current.phase === "account_changed" ||
      current.viewed === viewed
    )
      return;
    this.snapshot = { ...current, viewed };
    for (const listener of [...this.listeners]) listener();
  }
}

const UploadSessionContext = createContext<UploadSessionStore | null>(null);

export function UploadSessionProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => new UploadSessionStore());
  return (
    <UploadSessionContext.Provider value={store}>
      {children}
    </UploadSessionContext.Provider>
  );
}

/** Null where no root provider exists, such as the learner-web embed. */
export function useUploadSession() {
  return useContext(UploadSessionContext);
}

const subscribeNowhere = () => () => {};
const idleSnapshot = () => IDLE;

export function useUploadSnapshot(): UploadSnapshot {
  const store = useUploadSession();
  return useSyncExternalStore(
    store ? store.subscribe : subscribeNowhere,
    store ? store.getSnapshot : idleSnapshot,
    idleSnapshot,
  );
}

const notKnown = () => null;

/** How much of the file being sent has gone (0-1); null when nothing is being
 *  sent, or the browser can't say. */
export function useUploadArrived(): number | null {
  const store = useUploadSession();
  return useSyncExternalStore(
    store ? store.subscribeArrived : subscribeNowhere,
    store ? store.getArrived : notKnown,
    notKnown,
  );
}
