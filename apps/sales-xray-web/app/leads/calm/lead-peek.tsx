"use client";

import {
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileText,
  LockKeyhole,
  MessageCircle,
  Phone,
  X,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";

import { callHref } from "../../acquisition-client";
import { displayName } from "../../display-name";
import { notify } from "../../notice-center";
import { arrivedAt, hasClockTime } from "../arrival";
import { ago, when, type LeadDetail } from "../leads-client";
import { LANGUAGES, languageKey } from "../team-choices-client";
import { stageTone } from "../journey/stage-look";
import { OwnerMark } from "./leads-grid";
import styles from "./lead-peek.module.css";

export type PeekNavigation = {
  close: () => void;
  previous?: () => void;
  next?: () => void;
  place?: string;
  href: string;
};

export function LeadPeek({
  detail,
  navigation,
  phone,
  admin,
  changeStage,
  changeOwner,
  call,
  answers,
  onWhatsApp,
  onMore,
}: {
  detail: LeadDetail;
  navigation: PeekNavigation;
  phone: string | null;
  admin: boolean;
  changeStage?: () => void;
  changeOwner?: () => void;
  call: ReactNode;
  answers: readonly { label: string; value: string }[];
  onWhatsApp?: () => void;
  onMore: () => void;
}) {
  const { lead } = detail;
  const keys = useRef(navigation);
  const name = displayName(lead.name);
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
  const spoken = lead.language
    ? LANGUAGES.find((item) => item.code === languageKey(lead.language ?? ""))
    : undefined;
  const arrived = arrivedAt(lead);
  const budget =
    lead.budget_label ??
    answers.find((answer) => answer.label.toLowerCase() === "budget")?.value;
  const form = lead.form_name ?? detail.attribution?.form;
  const assigned = detail.events.find(
    (event) => event.kind === "assigned" || event.kind === "reassigned",
  );
  const byForm = assigned?.allocation_reason?.toLowerCase().includes("form");
  const report = detail.events.find(
    (event) => event.report?.state === "ready" && event.report.id,
  );
  const reportId = report?.report?.id;
  const score = report?.report_summary?.score;
  const duration = report?.duration_seconds;
  const stage = (
    <>
      <i
        aria-hidden="true"
        style={{ background: stageTone({ kind: lead.stage }) }}
      />
      {lead.stage_label}
    </>
  );
  const owner = lead.owner_name ? (
    <>
      <OwnerMark name={lead.owner_name} photo={lead.owner_photo_url} />
      {displayName(lead.owner_name)}
    </>
  ) : (
    "No person"
  );
  useEffect(() => {
    keys.current = navigation;
  }, [navigation]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      if (
        document.querySelector("dialog[open], [role=dialog][aria-modal=true]")
      )
        return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("input, textarea, select, [contenteditable=true]")
      )
        return;
      const action =
        event.key === "Escape"
          ? keys.current.close
          : event.key.toLowerCase() === "j"
            ? keys.current.next
            : event.key.toLowerCase() === "k"
              ? keys.current.previous
              : undefined;
      if (action) {
        event.preventDefault();
        action();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  const copy = async () => {
    if (!admin || !detail.phone) return;
    try {
      await navigator.clipboard.writeText(detail.phone);
      notify({
        id: "peek-copy",
        tone: "success",
        title: "Phone number copied",
      });
    } catch {
      notify({
        id: "peek-copy",
        tone: "error",
        title: "Couldn't copy the number",
      });
    }
  };

  return (
    <aside className={styles.peek} aria-label={`Lead preview: ${name}`}>
      <div className={styles.controls}>
        <button
          type="button"
          onClick={navigation.close}
          aria-label="Close preview"
          title="Close (Esc)"
        >
          <X size={16} />
        </button>
        <div className={styles.step}>
          <button
            type="button"
            disabled={!navigation.previous}
            onClick={navigation.previous}
            aria-label="Previous lead"
            title="Previous (K)"
          >
            <ChevronLeft size={15} />
          </button>
          <button
            type="button"
            disabled={!navigation.next}
            onClick={navigation.next}
            aria-label="Next lead"
            title="Next (J)"
          >
            <ChevronRight size={15} />
          </button>
          {navigation.place ? <small>{navigation.place}</small> : null}
        </div>
        <Link href={navigation.href} className={styles.open}>
          Open lead page <kbd aria-hidden="true">↵</kbd>
        </Link>
      </div>
      <div className={styles.body}>
        <div className={styles.person}>
          <span className={styles.avatar} aria-hidden="true">
            {initials}
          </span>
          <div>
            <h2>{name}</h2>
            <p>
              {lead.city}
              {lead.city && lead.language ? " · " : null}
              {lead.language ? (
                <>
                  Speaks{" "}
                  <span lang={spoken?.code}>
                    {spoken?.native ?? lead.language}
                  </span>
                </>
              ) : null}
            </p>
          </div>
        </div>
        {phone ? (
          <div className={styles.phone}>
            <span>{phone}</span>
            {admin ? (
              <>
                <button type="button" onClick={() => void copy()}>
                  <Copy size={13} aria-hidden="true" /> Copy
                </button>
                <span className={styles.admin}>
                  <LockKeyhole size={12} aria-hidden="true" /> Admin
                </span>
              </>
            ) : null}
          </div>
        ) : null}
        <section className={styles.arrival} aria-label="Came in">
          <small>Came in</small>
          <time dateTime={arrived}>
            {new Date(arrived)
              .toLocaleString("en-IN", {
                weekday: "short",
                day: "numeric",
                month: "short",
                year: "numeric",
                ...(hasClockTime(lead)
                  ? {
                      hour: "numeric",
                      minute: "2-digit",
                      second: "2-digit",
                      hour12: true,
                    }
                  : {}),
              })
              .replace(/^(\w+), /, "$1 ")
              .replace(/\b(am|pm)$/i, (period) => period.toUpperCase())}
          </time>
          <small>
            {form && !/^\d+$/.test(form) ? (
              <>
                from <b>{form}</b> ({lead.source_label})
              </>
            ) : (
              lead.source_label
            )}
          </small>
          <small>
            {ago(arrived)}
            {lead.owner_name ? (
              <>
                {" "}
                · {byForm ? "Form → Person gave it to" : "Given to"}{" "}
                <b>{displayName(lead.owner_name)}</b>
              </>
            ) : null}
          </small>
        </section>
        <dl className={styles.facts}>
          <div>
            <dt>Stage</dt>
            <dd>
              {changeStage ? (
                <button
                  type="button"
                  onClick={changeStage}
                  aria-label={`Change stage: ${lead.stage_label}`}
                >
                  {stage}
                  <ChevronDown size={13} aria-hidden="true" />
                </button>
              ) : (
                stage
              )}
            </dd>
          </div>
          <div>
            <dt>Owner</dt>
            <dd>
              {changeOwner ? (
                <button
                  type="button"
                  onClick={changeOwner}
                  aria-label="Change owner"
                >
                  {owner}
                  <ChevronDown size={13} aria-hidden="true" />
                </button>
              ) : (
                owner
              )}
            </dd>
          </div>
          {budget ? (
            <div>
              <dt>Budget</dt>
              <dd>{budget}</dd>
            </div>
          ) : null}
          {detail.first_call_minutes != null ? (
            <div>
              <dt>First call</dt>
              <dd>{detail.first_call_minutes} min after it came in</dd>
            </div>
          ) : null}
          {detail.next_action_note ||
          lead.next_action_note ||
          lead.next_action_at ? (
            <div>
              <dt>Next task</dt>
              <dd className={styles.nextTask}>
                {detail.next_action_note ?? lead.next_action_note}
                {lead.next_action_at ? (
                  <small>
                    Due{" "}
                    {when(lead.next_action_at)
                      .replace(/\b(am|pm)$/i, (period) => period.toUpperCase())
                      .replace(/^(today|tomorrow|yesterday) /, "$1, ")}
                  </small>
                ) : null}
              </dd>
            </div>
          ) : null}
        </dl>
        {report && reportId ? (
          <section className={styles.report} aria-label="Last report">
            {score != null ? (
              <span
                className={styles.score}
                style={{ "--score": `${score}%` } as CSSProperties}
                aria-label={`Score ${score} out of 100`}
              >
                {score}
              </span>
            ) : (
              <FileText size={20} aria-hidden="true" />
            )}
            <div>
              <p>Report ready</p>
              <time dateTime={report.at}>
                Call{" "}
                {when(report.at).replace(/\b(am|pm)$/i, (period) =>
                  period.toUpperCase(),
                )}
                {duration == null
                  ? ""
                  : ` · ${Math.floor(duration / 60)}:${String(duration % 60).padStart(2, "0")}`}
                {report.actor_name
                  ? ` · ${displayName(report.actor_name)}`
                  : ""}
              </time>
            </div>
            <Link href={callHref(reportId)} aria-label="Open call report">
              Open <ArrowUpRight size={12} aria-hidden="true" />
            </Link>
            {report.report_summary?.assessment ? (
              <blockquote>
                <q>{report.report_summary.assessment}</q>
              </blockquote>
            ) : null}
          </section>
        ) : null}
        {answers.length ? (
          <section className={styles.answers}>
            <h3>From the form</h3>
            <dl>
              {answers.slice(0, 5).map((answer, i) => (
                <div key={`${answer.label}:${i}`}>
                  <dt>{answer.label}</dt>
                  <dd>{answer.value}</dd>
                </div>
              ))}
            </dl>
          </section>
        ) : null}
      </div>
      <footer className={styles.actions}>
        {call}
        {onWhatsApp ? (
          <button type="button" onClick={onWhatsApp}>
            <MessageCircle size={16} aria-hidden="true" /> WhatsApp
          </button>
        ) : null}
        <button type="button" onClick={onMore}>
          More
        </button>
      </footer>
    </aside>
  );
}

export function PeekCall({ children }: { children: ReactNode }) {
  return (
    <span className={styles.call}>
      <Phone size={16} aria-hidden="true" />
      {children}
    </span>
  );
}
