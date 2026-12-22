"use client";

import { FileText, Phone, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { AcquisitionShell } from "../acquisition-shell";
import { talkWords } from "../report-library/call-parts";
import { whenWords } from "../outreach/outreach-words";
import { usePhoneHead } from "../shell/phone-head";
import { useWorkspaceAccess } from "../workspace-access";
import {
  fetchProspectDetail,
  type ProspectCall,
  type ProspectDetail,
  ProspectsContractError,
} from "../prospects-client";
import { Avatar } from "../ui/kit";
import { ProspectInformation } from "../prospect-information";
import informationStyles from "../prospect-information.module.css";
import { ProspectsAccessState } from "./prospects-access-state";
import { ProspectsGhost } from "./prospects-list-view";
import styles from "./prospects-page.module.css";
import { useLatestCallReport } from "../prospect-latest-call";
import { prospectRow } from "../prospect-brief-model";

/** What the bar at the top says here. */
const HEAD = {
  up: "/prospects",
  from: "Prospects",
  feature: "prospects_prospect_detail_back_to_prospects",
};

export function ProspectDetailView({ prospectId }: { prospectId: string }) {
  const access = useWorkspaceAccess();
  const authenticated =
    access?.authenticated === true &&
    access.status === "ready" &&
    !!access.context;
  const contextKey = `${access?.context?.personId}:${access?.context?.tenantId}:${access?.context?.sessionId}:${prospectId}`;

  const [detail, setDetail] = useState<ProspectDetail | null>(null);
  const [loadedContext, setLoadedContext] = useState<string | null>(null);
  const [calls, setCalls] = useState<ProspectCall[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorContext, setErrorContext] = useState<string | null>(null);
  const pagination = useRef<AbortController | null>(null);

  const [attempt, setAttempt] = useState(0);
  // Call facts (blocker, commitments, next event) come from the latest Report.
  const latestCall = useLatestCallReport(
    calls,
    authenticated && loadedContext === contextKey,
  );

  useEffect(() => {
    if (!authenticated) return;
    const controller = new AbortController();

    void fetchProspectDetail({
      prospectId,
      offset: 0,
      signal: controller.signal,
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        setDetail(data);
        setLoadedContext(contextKey);
        setCalls(data.calls);
        setNextOffset(data.next_offset);
        setError(null);
        setLoading(false);
        setLoadingMore(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const msg =
          // A contract mismatch is our fault: never show its technical text.
          err instanceof Error && !(err instanceof ProspectsContractError)
            ? err.message
            : "This prospect didn't load. Try again.";
        setError(msg);
        setErrorContext(contextKey);
        setLoadedContext(null);
        setLoading(false);
      });

    return () => {
      controller.abort();
      pagination.current?.abort();
    };
  }, [authenticated, prospectId, attempt, contextKey]);

  const handleRetry = () => {
    setLoading(true);
    setError(null);
    setAttempt((a) => a + 1);
  };

  const handleLoadMoreCalls = () => {
    if (
      !authenticated ||
      loadedContext !== contextKey ||
      nextOffset === null ||
      loadingMore
    )
      return;
    setLoadingMore(true);
    setError(null);
    const controller = new AbortController();
    pagination.current = controller;
    void fetchProspectDetail({
      prospectId,
      offset: nextOffset,
      signal: controller.signal,
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        setCalls((prev) => [...prev, ...data.calls]);
        setNextOffset(data.next_offset);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const msg =
          // A contract mismatch is our fault: never show its technical text.
          err instanceof Error && !(err instanceof ProspectsContractError)
            ? err.message
            : "This prospect didn't load. Try again.";
        // The person and the calls already read stay on the page.
        setError(msg);
        setErrorContext(contextKey);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingMore(false);
      });
  };

  // Back stands in the top bar, on a phone and on a computer.
  usePhoneHead(HEAD);

  const prospect =
    authenticated && loadedContext === contextKey
      ? detail?.prospect
      : undefined;
  const visibleError = errorContext === contextKey ? error : null;
  const showLoading =
    authenticated &&
    (loading || (loadedContext !== contextKey && !visibleError));

  if (!authenticated)
    return (
      <AcquisitionShell
        authenticated={access?.authenticated === true}
        loading={
          !access ||
          access.authenticated === null ||
          access.status === "loading"
        }
        active="prospects"
      >
        <div className={styles.page}>
          <ProspectsAccessState access={access} />
        </div>
      </AcquisitionShell>
    );

  const about = prospect
    ? [prospectRow(prospect).subtitle, prospect.stage].filter(Boolean)
    : [];

  return (
    <AcquisitionShell
      authenticated={authenticated}
      loading={!access}
      active="prospects"
    >
      <div className={styles.page}>
        {visibleError && prospect ? (
          <div className={informationStyles.cornerError} role="alert">
            <span>{visibleError}</span>
            <button
              data-sx-feature="prospects_prospect_detail_try_again"
              type="button"
              className={styles.button}
              onClick={handleLoadMoreCalls}
            >
              <RefreshCw size={14} aria-hidden="true" />
              Try again
            </button>
          </div>
        ) : null}

        {showLoading ? (
          <ProspectsGhost label="Loading prospect information" />
        ) : !prospect ? (
          // One message, the server's own: not here, or not read just now.
          <div className={`${styles.list} ${styles.empty}`} role="alert">
            <p className={styles.emptyTitle}>{visibleError}</p>
            <button
              data-sx-feature="prospects_prospect_detail_try_again"
              type="button"
              className={styles.button}
              onClick={handleRetry}
            >
              <RefreshCw size={14} aria-hidden="true" />
              Try again
            </button>
            <Link className={styles.button} href="/prospects">
              See all prospects
            </Link>
          </div>
        ) : (
          <>
            <header className={`${styles.card} ${styles.who}`}>
              <Avatar name={prospect.name} size={48} />
              <div className={styles.whoText}>
                <h1 className={styles.whoName}>{prospect.name}</h1>
                {about.length ? (
                  <span className={styles.role}>{about.join(" · ")}</span>
                ) : null}
              </div>
            </header>

            <div className={styles.columns}>
              <div className={styles.known}>
                <ProspectInformation
                  key={contextKey}
                  prospect={prospect}
                  calls={calls}
                  latest={latestCall.latest}
                  latestState={latestCall.state}
                  onSaved={() => setAttempt((a) => a + 1)}
                />
              </div>

              {/* Only the calls this person may open. */}
              <section className={styles.card} aria-labelledby="prospect-calls">
                <h2 id="prospect-calls" className={styles.callsHead}>
                  Calls
                  <small>{prospect.call_count}</small>
                </h2>
                {calls.map((call) => (
                  <div
                    key={call.submission_id}
                    className={styles.call}
                    data-testid={`prospect-call-${call.submission_id}`}
                  >
                    <span className={styles.callText}>
                      <span className={styles.callName}>
                        {call.display_name || "Call"}
                      </span>
                      <span className={styles.callWhen}>
                        {[
                          call.created_at ? whenWords(call.created_at) : null,
                          talkWords(call.duration_seconds),
                          call.has_report ? null : "No report yet",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                    <span className={styles.callActions}>
                      <Link
                        data-sx-feature="prospects_prospect_detail_view_call"
                        href={call.call_url}
                        className={styles.callLink}
                        aria-label={`View call ${call.submission_id}`}
                        title="Open the call"
                      >
                        <Phone size={16} aria-hidden="true" />
                      </Link>
                      {call.has_report && call.report_url ? (
                        <Link
                          data-sx-feature="prospects_prospect_detail_open_report"
                          href={call.report_url}
                          className={styles.callLink}
                          data-main=""
                          aria-label={`Open report for call ${call.submission_id}`}
                          title="Open the report"
                        >
                          <FileText size={16} aria-hidden="true" />
                        </Link>
                      ) : null}
                    </span>
                  </div>
                ))}
                {nextOffset !== null ? (
                  <div className={styles.callsMore}>
                    <button
                      data-sx-feature="prospects_prospect_detail_handle_load_more_calls"
                      data-sx-kind="more"
                      type="button"
                      className={styles.button}
                      onClick={handleLoadMoreCalls}
                      disabled={loadingMore}
                    >
                      {loadingMore
                        ? "Loading more calls..."
                        : "Load more calls"}
                    </button>
                  </div>
                ) : null}
              </section>
            </div>
          </>
        )}
      </div>
    </AcquisitionShell>
  );
}
