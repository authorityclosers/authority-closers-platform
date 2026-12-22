"use client";

import { useEffect, useMemo, useState, type ComponentType } from "react";
import type { AcquisitionStudio } from "../../../acquisition-studio";
import { AcquisitionShell } from "../../../acquisition-shell";
import { AcquisitionError } from "../../../acquisition-client";
import { earlyFetch } from "../../../early-reads";
import { notify } from "../../../notice-center";
import {
  preloadSavedReport,
  type SavedReportPreload,
  type ScopedSavedReport,
} from "../../../report-preload";
import { useWorkspaceAccess } from "../../../workspace-access";
import { CallOpeningSkeletonContent } from "../../../shell/call-opening-skeleton";
import { OpeningCurtain } from "./opening-curtain";

type Details = typeof AcquisitionStudio;
let detailsModule: Promise<
  typeof import("../../../acquisition-studio")
> | null = null;

function loadDetails() {
  // Share code loading across a workspace change; private report data is
  // still held only in the identity-scoped component state below.
  return (detailsModule ??= import("../../../acquisition-studio").catch(
    (error: unknown) => {
      detailsModule = null;
      throw error;
    },
  ));
}

/**
 * A saved call's report: its data first, then the page that shows it. The
 * report's outline stands from the first moment until the report itself does.
 */
export function SavedReportPage({ callId }: { callId: string }) {
  const access = useWorkspaceAccess();
  const context =
    access?.authenticated && access.status === "ready" ? access.context : null;
  const identityKey = context
    ? JSON.stringify([context.personId, context.sessionId, context.tenantId])
    : null;
  const key = identityKey ? `${identityKey}:${callId}` : null;
  const [loaded, setLoaded] = useState<{
    key: string;
    value: SavedReportPreload;
  } | null>(null);
  const [Details, setDetails] = useState<ComponentType<
    Parameters<Details>[0]
  > | null>(null);
  const [round, setRound] = useState(0);
  const value = loaded?.key === key ? loaded.value : null;

  useEffect(() => {
    // Give the small, authorised summary reads the connection first. Starting
    // the large details download immediately competes with them on phones.
    if (!value) return;
    let cancelled = false;
    void loadDetails().then(
      (module) => {
        if (!cancelled) setDetails(() => module.AcquisitionStudio);
      },
      () => {
        if (!cancelled)
          notify({
            id: "report-details-load",
            tone: "error",
            title: "Report details didn't load",
            message: "Your report is safe. Try again.",
            action: {
              label: "Try again",
              run: () => setRound((value) => value + 1),
            },
          });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [round, value]);

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    void preloadSavedReport(
      callId,
      async (path, signal) => {
        const response = await earlyFetch(path, {
          signal,
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          headers: { accept: "application/json" },
        });
        if (!response.ok) throw new AcquisitionError(response.status);
        return response.json();
      },
      controller.signal,
    ).then((value) => {
      if (!controller.signal.aborted) setLoaded({ key, value });
    });
    return () => controller.abort();
  }, [key, callId]);

  const seed = useMemo<ScopedSavedReport | undefined>(
    () =>
      value?.state === "ready" && identityKey
        ? { callId, identityKey, value }
        : undefined,
    [callId, identityKey, value],
  );
  // Processing, permission errors and retries keep the studio's existing flow.
  if (Details && value)
    return (
      <>
        <Details requestedCallId={callId} initialSavedReport={seed} />
        {seed ? <OpeningCurtain key={callId} /> : null}
      </>
    );
  return (
    <AcquisitionShell
      authenticated={access?.authenticated === true}
      active="calls"
      mobileFit
      pageName="Report"
      loading={!context}
    >
      <CallOpeningSkeletonContent />
    </AcquisitionShell>
  );
}
