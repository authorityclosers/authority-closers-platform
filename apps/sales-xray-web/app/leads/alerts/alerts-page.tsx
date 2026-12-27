"use client";

/**
 * /leads/alerts?kind=…: what an owner alert is about, now (competitor teardown
 * 19, 1 Nov 2026: each alert opens its exact list). Enquiries not called in
 * time, missed calls not returned, Interested leads with no follow-up, sellers
 * with no call for 45 minutes; the longest waiting first. A lead opens on
 * Leads, a seller on their People page. Owners and admins only.
 */

import { Check, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { AcquisitionShell } from "../../acquisition-shell";
import {
  ALERT_KINDS,
  OwnerAlertsError,
  readAlertList,
  type AlertKind,
  type AlertList,
} from "../../dashboard/owner-alerts-client";
import { displayName } from "../../display-name";
import { SlideText } from "../../report-library/call-parts";
import { useLastAnswer } from "../../shell/last-answer";
import { SignedOutWelcome } from "../../shell/signed-out-welcome";
import { STEP_KEY } from "../../shell/step-back";
import {
  Avatar,
  PageHeader,
  Segmented,
  Skeleton,
  SkeletonRow,
} from "../../ui/kit";
import { DidntLoad } from "../../ui/didnt-load";
import { beforeNote } from "../../ui/from-before";
import { useWorkspaceAccess } from "../../workspace-access";
import { handOverLead } from "../lead-handoff";
import { leaveAtRow, useBackAtRow } from "../notes/left-at";
import styles from "./alerts.module.css";

// One word each, so four fit one line at 360 px; the heading below says it in full.
const TABS: Record<AlertKind, string> = {
  first_call: "Waiting",
  missed_call: "Missed",
  no_follow_up: "Quiet",
  seller_idle: "Idle",
};

const kindFrom = (value: string | null): AlertKind =>
  ALERT_KINDS.find((kind) => kind === value) ?? "missed_call";

const CLOCK = new Intl.DateTimeFormat("en-IN", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "Asia/Kolkata",
});
const DAY = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  timeZone: "Asia/Kolkata",
});

/** "4:30 pm" today, "28 Oct" before. */
function sinceWords(iso: string, now = Date.now()): string {
  const at = new Date(iso);
  const day = (time: number) =>
    new Date(time).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  return day(at.getTime()) === day(now) ? CLOCK.format(at) : DAY.format(at);
}

// An empty list says the job is done, in the kind's own words (v1.98: it said
// "Nothing here right now." on every tab, which reads like a failed load).
const ALL_CLEAR: Record<AlertKind, string> = {
  first_call: "Every new enquiry has had its first call",
  missed_call: "Every missed call has been returned",
  no_follow_up: "Every Interested lead has a next step",
  seller_idle: "No seller has gone 45 minutes without a call",
};

const LINE: Record<AlertKind, string> = {
  first_call: "Came in",
  missed_call: "Called",
  no_follow_up: "Last spoken to",
  seller_idle: "Last call",
};

const BACK = { href: "/leads", label: "Leads" };

/** The list's own shape while it is read: nothing moves when it arrives. */
function AlertsLoading() {
  return (
    <>
      <span className={styles.title} aria-hidden="true">
        <Skeleton width="60%" height={14} />
      </span>
      <div className={styles.list} aria-busy="true">
        {Array.from({ length: 5 }, (_, index) => (
          <SkeletonRow key={index} avatar={36} end={false} />
        ))}
      </div>
    </>
  );
}

export function AlertsSkeleton() {
  return (
    <AcquisitionShell authenticated={false} loading active="leads">
      <PageHeader title="Alerts" titleInBar back={BACK} />
      <div className={styles.page}>
        <span className={styles.tabsGhost} aria-hidden="true" />
        <AlertsLoading />
      </div>
    </AcquisitionShell>
  );
}

type Read =
  | { state: "loading" }
  | { state: "ready"; list: AlertList }
  | { state: "denied" }
  | { state: "failed" };

export function AlertsView({ initialKind }: { initialKind: AlertKind }) {
  const router = useRouter();
  const [kind, setKind] = useState<AlertKind>(initialKind);
  // Another alert opened while this page shows: its own list, not the last one.
  const [asking, setAsking] = useState(initialKind);
  if (asking !== initialKind) {
    setAsking(initialKind);
    setKind(initialKind);
  }
  const [round, setRound] = useState(0);
  // An answer belongs to the kind and try it was read for; any other shows
  // as loading, so a switch never shows the last kind's rows.
  const asked = `${kind}:${round}`;
  const [answer, setAnswer] = useState<{
    asked: string;
    kind: AlertKind;
    read: Read;
  } | null>(null);
  // This kind's rows as they stood last, until they are read again.
  const { last, at, keep, refused } = useLastAnswer<AlertList>(
    `alerts:${kind}`,
    (value) => Array.isArray((value as AlertList).items),
  );
  const own: Read | null = answer?.asked === asked ? answer.read : null;
  const read: Read =
    last && (own === null || own.state === "failed")
      ? { state: "ready", list: last }
      : (own ?? { state: "loading" });
  // They stay when reading them again failed, and say from when they are.
  const before =
    last && answer?.kind === kind && answer.read.state === "failed" ? at : null;
  useEffect(() => {
    const controller = new AbortController();
    readAlertList(kind, controller.signal).then(
      (list) => {
        keep(list);
        setAnswer({ asked, kind, read: { state: "ready", list } });
      },
      (error) => {
        if (controller.signal.aborted) return;
        refused(error);
        setAnswer({
          asked,
          kind,
          read:
            error instanceof OwnerAlertsError && error.status === 403
              ? { state: "denied" }
              : { state: "failed" },
        });
      },
    );
    return () => controller.abort();
  }, [asked, kind, keep, refused]);
  const list = useRef<HTMLUListElement>(null);
  useBackAtRow(list, read.state === "ready" && read.list.items.length > 0);
  const choose = (next: AlertKind) => {
    setKind(next);
    // This page's place in the app's Back stays on its entry.
    window.history.replaceState(
      { [STEP_KEY]: window.history.state?.[STEP_KEY] },
      "",
      `/leads/alerts?kind=${next}`,
    );
  };
  return (
    <div className={styles.page}>
      <Segmented<AlertKind>
        label="Alert"
        items={ALERT_KINDS.map((key) => ({ key, label: TABS[key] }))}
        value={kind}
        onChange={choose}
      />
      {read.state === "loading" ? (
        <AlertsLoading />
      ) : read.state === "denied" ? (
        <p className={styles.empty}>Alerts are for whoever leads the team.</p>
      ) : read.state === "failed" ? (
        <div className={styles.empty}>
          <p>The list didn’t load.</p>
          <button
            type="button"
            className={styles.retry}
            onClick={() => setRound((value) => value + 1)}
          >
            Try again
          </button>
        </div>
      ) : (
        <>
          {before !== null ? (
            <DidntLoad
              what="The new list"
              note={beforeNote(before)}
              busy={own === null}
              onRetry={() => setRound((value) => value + 1)}
            />
          ) : null}
          <h2 className={styles.title}>{read.list.title}</h2>
          {read.list.items.length ? (
            <ul className={styles.list} ref={list}>
              {read.list.items.map((item) => {
                const name = displayName(item.name);
                const key = item.lead_id ?? item.person_id ?? name;
                const line = [
                  item.seller ? displayName(item.seller) : null,
                  `${LINE[kind]} ${sinceWords(item.since)}`,
                ]
                  .filter(Boolean)
                  .join(" · ");
                const body = (
                  <>
                    <Avatar
                      name={name}
                      photoUrl={
                        item.person_id && !item.lead_id
                          ? `/v1/people/${encodeURIComponent(item.person_id)}/photo`
                          : undefined
                      }
                      size={36}
                    />
                    <span className={styles.text}>
                      <strong>
                        <SlideText>{name}</SlideText>
                      </strong>
                      <small>{line}</small>
                    </span>
                    <ChevronRight size={16} aria-hidden="true" />
                  </>
                );
                return (
                  <li key={key} data-left-row={key}>
                    {item.lead_id ? (
                      <button
                        type="button"
                        onClick={() => {
                          // Its Back comes back here, to the next one.
                          leaveAtRow(key);
                          handOverLead(item.lead_id!, false, null, true);
                          router.push("/leads");
                        }}
                      >
                        {body}
                      </button>
                    ) : (
                      <Link
                        href={`/organisation/people/${encodeURIComponent(item.person_id ?? "")}`}
                        onClick={() => leaveAtRow(key)}
                      >
                        {body}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className={styles.empty} data-clear="">
              <span className={styles.mark} aria-hidden="true">
                <Check size={26} strokeWidth={2.4} />
              </span>
              <p>{ALL_CLEAR[kind]}</p>
              <Link className={styles.retry} href="/leads">
                Open Leads
              </Link>
            </div>
          )}
          {read.list.more ? (
            <p className={styles.more}>And {read.list.more} more.</p>
          ) : null}
        </>
      )}
    </div>
  );
}

export function AlertsRoute() {
  const access = useWorkspaceAccess();
  const kind = kindFrom(useSearchParams().get("kind"));
  const authenticated =
    access?.authenticated === true &&
    access.status === "ready" &&
    !!access.context;
  if (!authenticated) {
    const loading =
      !access || access.authenticated === null || access.status === "loading";
    return loading ? (
      <AlertsSkeleton />
    ) : (
      <AcquisitionShell
        authenticated={access?.authenticated === true}
        active="leads"
      >
        <SignedOutWelcome
          title="Sign in to see your alerts"
          text="What needs your eye on the team's leads, as it happens."
        />
      </AcquisitionShell>
    );
  }
  return (
    <AcquisitionShell authenticated active="leads">
      <PageHeader title="Alerts" titleInBar back={BACK} />
      <AlertsView
        key={`${access.context?.personId}:${access.context?.tenantId}`}
        initialKind={kind}
      />
    </AcquisitionShell>
  );
}
