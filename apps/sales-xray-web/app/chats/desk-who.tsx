"use client";

/**
 * Who this is, beside the chat on a computer (26 Dec 2026): what they want,
 * the price, what stops them, who decides, whose lead it is and how the last
 * call went, in letters read at a glance. All of it is what the lead, its form
 * and its calls say; a line nobody said is not there. A phone keeps its own
 * sheet (lead-panel.tsx).
 */

import { ArrowUpRight, FileText, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";

import { callHref } from "../acquisition-client";
import { readLeadFacts, type Fact } from "../call-engine/call-data-client";
import { sourceText } from "../leads/desk-view";
import { lastCallOf, wantsOf } from "../leads/lead-now";
import {
  dialPhone,
  displayPhone,
  when,
  type LeadDetail,
  noCallsTo,
} from "../leads/leads-client";
import { rupees } from "../leads/money/money-words";
import { priceLine } from "../leads/price-talk";
import { wantWords } from "../leads/products/products-words";
import { useLeadLink } from "../leads/use-lead-link";
import styles from "./desk-who.module.css";
import { Notes, Owner, PanelSkeleton, useLead } from "./lead-panel";
import shared from "./chats.module.css";

/** What the calls told, in the words a person at a desk would ask it. */
const HEARD: readonly (readonly [string, string])[] = [
  ["friction.blocker", "What stops them"],
  ["friction.objection", "What worries them"],
  ["decision.maker", "Who decides"],
  ["decision.timeline", "When"],
];
/** The longest answer that is still read at a glance. */
const SHORT = 90;

export type Line = Readonly<{
  label: string;
  value: string;
  more?: string | null;
  tone?: "late";
}>;

/** "yesterday 10:41 am" stands alone here, so it starts like a line does. */
const upper = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** The large lines, in the order a seller asks them. */
export function whoLines(
  detail: LeadDetail,
  facts: readonly Fact[],
  now: Date = new Date(),
): Line[] {
  const { lead } = detail;
  const kept = facts.filter(
    (fact) => fact.status !== "rejected" && fact.display?.trim(),
  );
  const said = (type: string) =>
    kept
      .find((fact) => fact.type === type && fact.display.length <= SHORT)
      ?.display.trim() ?? null;
  const lines: Line[] = [];
  const wants = wantsOf(lead.interest, detail.source_fields ?? []);
  const goal = said("need.goal");
  const { said: goods, more } = wantWords(detail.sales?.wants ?? []);
  if (goods)
    lines.push({
      label: "Wants",
      value: goods,
      more:
        [more, detail.sales?.total ? rupees(detail.sales.total) : null]
          .filter(Boolean)
          .join(" · ") || null,
    });
  else if (wants)
    lines.push({ label: "Wants", value: wants.main, more: wants.more });
  else if (goal) lines.push({ label: "Wants", value: goal });
  const price = lead.stage === "won" ? null : priceLine(detail.price);
  if (price) lines.push({ label: "Price", value: price });
  let worry = false;
  for (const [type, label] of HEARD) {
    const value = said(type);
    if (!value) continue;
    // What stops them and what worries them are one thing here.
    if (type.startsWith("friction.")) {
      if (worry) continue;
      worry = true;
    }
    lines.push({ label, value });
  }
  if (lead.next_action_at)
    lines.push({
      label: "Next call",
      value: upper(when(lead.next_action_at)),
      more: detail.next_action_note,
      tone:
        Date.parse(lead.next_action_at) < now.getTime() ? "late" : undefined,
    });
  return lines;
}

/** The lead's own fields (city, budget, ...) that no large line says already. */
export function moreFields(
  { fields = [] }: Pick<LeadDetail, "fields">,
  lines: readonly Line[],
): LeadDetail["fields"] {
  const said = lines
    .map((line) => `${line.value} ${line.more ?? ""}`)
    .join(" ")
    .toLowerCase();
  return fields
    .filter(
      ({ label, value }) =>
        !["phone", "email", "name"].includes(label.toLowerCase()) &&
        !said.includes(value.trim().toLowerCase()),
    )
    .slice(0, 6);
}

/** What the lead's calls told; empty until there is something. */
function useHeard(leadId: string, calls: number): readonly Fact[] {
  const [read, setRead] = useState<{ leadId: string; facts: Fact[] } | null>(
    null,
  );
  useEffect(() => {
    if (!calls) return;
    const controller = new AbortController();
    readLeadFacts(leadId, controller.signal).then(
      (found) => {
        if (!controller.signal.aborted && Array.isArray(found?.facts))
          setRead({ leadId, facts: found.facts });
      },
      // Not this person's to see, or no line: the panel does without.
      () => undefined,
    );
    return () => controller.abort();
  }, [leadId, calls]);
  return read?.leadId === leadId ? read.facts : [];
}

function Big({
  label,
  tone,
  more,
  children,
}: {
  label: string;
  tone?: "late";
  more?: string | null;
  children: ReactNode;
}) {
  return (
    <div data-tone={tone}>
      <dt>{label}</dt>
      <dd>
        {children}
        {more ? <small>{more}</small> : null}
      </dd>
    </div>
  );
}

function LastCall({ detail }: { detail: LeadDetail }) {
  const last = lastCallOf(detail.events);
  if (!last) return null;
  const calls = detail.events.filter(
    (event) => event.kind === "call" && !event.mistake && !event.private,
  );
  const call = calls[0];
  const report = call?.submission_id;
  return (
    <section className={styles.call} aria-label="Last call">
      <h3>Last call{call ? `, ${when(call.at)}` : ""}</h3>
      <p>{last.said ? `“${last.said}”` : last.title}</p>
      {report ? (
        <Link
          data-sx-feature="chats_who_report_open"
          className={styles.report}
          href={callHref(report)}
        >
          <FileText size={16} aria-hidden="true" />
          Open its report
        </Link>
      ) : null}
    </section>
  );
}

export function DeskWho({
  leadId,
  onClose,
}: {
  leadId: string;
  onClose: () => void;
}) {
  const leadLink = useLeadLink();
  const { detail, setDetail, failed, again } = useLead(leadId);
  const facts = useHeard(leadId, detail?.lead.calls ?? 0);
  const close = (
    <button
      data-sx-feature="chats_lead_close_the_lead"
      type="button"
      className={styles.close}
      aria-label="Close the lead"
      title="Close"
      onClick={onClose}
    >
      <X size={18} aria-hidden="true" />
    </button>
  );
  if (!detail)
    return (
      <div className={styles.who}>
        {close}
        {failed ? (
          <div className={shared.listEmpty}>
            <p className={shared.emptyTitle}>{failed}</p>
            <button
              data-sx-feature="chats_lead_try_again"
              type="button"
              className={shared.linkButton}
              onClick={again}
            >
              Try again
            </button>
          </div>
        ) : (
          <PanelSkeleton />
        )}
      </div>
    );
  const { lead } = detail;
  const lines = whoLines(detail, facts);
  return (
    <div className={styles.who}>
      {close}
      <p
        className={styles.stage}
        data-stage={["won", "lost"].includes(lead.stage) ? lead.stage : "open"}
      >
        {lead.stage_label}
        {lead.test_data ? " · Test lead" : ""}
      </p>
      <dl className={styles.lines}>
        {lines.map((line) => (
          <Big
            key={line.label}
            label={line.label}
            more={line.more}
            tone={line.tone}
          >
            {line.value}
          </Big>
        ))}
        <Big label="Seller">
          <Owner detail={detail} onChanged={setDetail} />
        </Big>
      </dl>
      <dl className={styles.small}>
        {detail.phone ? (
          <div>
            <dt>Phone</dt>
            <dd>
              {noCallsTo(detail.permit?.call.state) ? (
                displayPhone(detail.phone)
              ) : (
                <a
                  data-sx-feature="chats_lead_phone_call"
                  href={`tel:${dialPhone(detail.phone)}`}
                >
                  {displayPhone(detail.phone)}
                </a>
              )}
            </dd>
          </div>
        ) : null}
        {detail.email ? (
          <div>
            <dt>Email</dt>
            <dd>
              <a
                data-sx-feature="chats_lead_email_open"
                href={`mailto:${detail.email}`}
              >
                {detail.email}
              </a>
            </dd>
          </div>
        ) : null}
        <div>
          <dt>Came from</dt>
          <dd>{sourceText(lead)}</dd>
        </div>
        {moreFields(detail, lines).map((field) => (
          <div key={field.label}>
            <dt>{field.label}</dt>
            <dd>{field.value}</dd>
          </div>
        ))}
      </dl>
      <LastCall detail={detail} />
      <div className={styles.notes}>
        <Notes detail={detail} onChanged={setDetail} />
      </div>
      <Link
        data-sx-feature="chats_lead_open_the_full_lead"
        className={styles.full}
        {...leadLink(lead.lead_id)}
        prefetch={false}
      >
        Open the full lead
        <ArrowUpRight size={18} aria-hidden="true" />
      </Link>
    </div>
  );
}
