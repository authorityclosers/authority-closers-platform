"use client";

import {
  ArrowUpRight,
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
import { useEffect, useRef, type ReactNode } from "react";

import { callHref } from "../../acquisition-client";
import { displayName } from "../../display-name";
import { notify } from "../../notice-center";
import { Avatar } from "../../ui/kit";
import { arrivedAt } from "../arrival";
import { ago, when, type LeadDetail } from "../leads-client";
import { OwnerMark } from "./leads-grid";
import styles from "./lead-peek.module.css";

export type PeekNavigation = {
  close: () => void;
  previous?: () => void;
  next?: () => void;
  place?: string;
  href: string;
  onOpen?: () => void;
};

export function LeadPeek({
  detail,
  navigation,
  phone,
  admin,
  stage,
  call,
  answers,
  onWhatsApp,
  onMore,
}: {
  detail: LeadDetail;
  navigation: PeekNavigation;
  phone: string | null;
  admin: boolean;
  stage: ReactNode;
  call: ReactNode;
  answers: readonly { label: string; value: string }[];
  onWhatsApp?: () => void;
  onMore: () => void;
}) {
  const { lead } = detail;
  const keys = useRef(navigation);
  const name = displayName(lead.name);
  const arrived = arrivedAt(lead);
  const budget =
    lead.budget_label ??
    answers.find((answer) => answer.label.toLowerCase() === "budget")?.value;
  const form = lead.form_name ?? detail.attribution?.form;
  const report = detail.events.find(
    (event) => event.kind === "call" && event.submission_id,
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
        <Link
          href={navigation.href}
          scroll={false}
          onClick={navigation.onOpen}
          className={styles.open}
        >
          View full lead <ArrowUpRight size={14} aria-hidden="true" />
        </Link>
      </div>
      <div className={styles.body}>
        <div className={styles.person}>
          <Avatar name={name} size={36} />
          <div>
            <h2>{name}</h2>
            <p>{[lead.city, lead.language].filter(Boolean).join(" · ")}</p>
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
                  <LockKeyhole size={12} aria-hidden="true" /> Admin view
                </span>
              </>
            ) : null}
          </div>
        ) : null}
        <section className={styles.arrival} aria-label="Came in">
          <small>Came in</small>
          <time dateTime={arrived}>
            {new Date(arrived).toLocaleString("en-IN", {
              day: "numeric",
              month: "short",
              year: "numeric",
              hour: "numeric",
              minute: "2-digit",
              second: "2-digit",
            })}
          </time>
          <small>
            {form && !/^\d+$/.test(form) ? form : lead.source_label} ·{" "}
            {ago(arrived)}
          </small>
        </section>
        <dl className={styles.facts}>
          <div>
            <dt>Stage</dt>
            <dd>{stage}</dd>
          </div>
          <div>
            <dt>Owner</dt>
            <dd>
              {lead.owner_name ? (
                <>
                  <OwnerMark
                    name={lead.owner_name}
                    photo={lead.owner_photo_url}
                  />{" "}
                  {displayName(lead.owner_name)}
                </>
              ) : (
                "No person"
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
              <dd>{detail.first_call_minutes} min after arrival</dd>
            </div>
          ) : null}
          {detail.next_action_note ? (
            <div>
              <dt>Next task</dt>
              <dd className={styles.nextTask}>
                {detail.next_action_note}
                {lead.next_action_at ? (
                  <small>{when(lead.next_action_at)}</small>
                ) : null}
              </dd>
            </div>
          ) : null}
        </dl>
        {report?.submission_id ? (
          <section className={styles.report} aria-label="Last report">
            <p>
              <FileText size={15} aria-hidden="true" /> Last call report
            </p>
            <time dateTime={report.at}>
              {when(report.at)}
              {report.actor_name ? ` · ${displayName(report.actor_name)}` : ""}
            </time>
            <Link href={callHref(report.submission_id)}>
              Open call report <ArrowUpRight size={12} aria-hidden="true" />
            </Link>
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
