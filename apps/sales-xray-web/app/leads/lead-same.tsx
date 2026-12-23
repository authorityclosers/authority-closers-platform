"use client";

/**
 * Two lines on a lead's page about another lead (duplicates.md): the lead this
 * one may be the same person as, for whoever runs the leads (it opens the two
 * side by side in Settings > Duplicates), and the lead this one was merged
 * into, for everyone who reads it.
 */
import { ChevronRight, Copy, Merge } from "lucide-react";
import Link from "next/link";
import type { MouseEvent, ReactNode } from "react";

import { SlideText } from "../report-library/call-parts";
import { useWorkspaceAccess } from "../workspace-access";
import { handOverLead } from "./lead-handoff";
import type { LeadDetail } from "./leads-client";
import styles from "./lead-same.module.css";

const LEADS = "/leads";

/** The likeliest one; the next follows once that one is decided. */
export function MaybeSame({ detail }: { detail: LeadDetail }) {
  const access = useWorkspaceAccess();
  const [first, ...others] = detail.duplicates ?? [];
  // A Personal workspace has no Duplicates page to check them on.
  const personal =
    access?.workspaces?.find(
      (item) => item.tenant_id === access.context?.tenantId,
    )?.kind === "personal";
  if (!first || personal) return null;
  return (
    <Link
      data-sx-feature="lead_maybe_same_open"
      className={styles.same}
      href={`/settings/duplicates?pair=${encodeURIComponent(first.pair_id)}`}
    >
      <Copy size={15} aria-hidden="true" />
      <SlideText>
        May be the same as <b>{first.other_name}</b>
      </SlideText>
      {others.length ? (
        <span className={styles.more}>
          <span aria-hidden="true">+{others.length}</span>
          <span className={styles.aloud}>and {others.length} more</span>
        </span>
      ) : null}
      <ChevronRight size={15} aria-hidden="true" />
    </Link>
  );
}

/** This lead lives on in another: its name, and the way there. */
export function MergedInto({ detail }: { detail: LeadDetail }) {
  const into = detail.merged_into;
  if (!into) return null;
  const words: ReactNode = (
    <>
      <span className={styles.mark} aria-hidden="true">
        <Merge size={18} />
      </span>
      <span className={styles.words}>
        <SlideText>
          Merged into <b>{into.name}</b>
        </SlideText>
        <small>Its calls and notes are there.</small>
      </span>
    </>
  );
  if (!into.can_open) return <p className={styles.into}>{words}</p>;
  const open = (event: MouseEvent) => {
    // In a new tab the address alone says which lead.
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    handOverLead(into.lead_id);
    // Leads opens it in this one's place; any other page goes there. The phone
    // apps' addresses end in a slash.
    if (window.location.pathname.replace(/\/$/, "") === LEADS)
      event.preventDefault();
  };
  return (
    <Link
      data-sx-feature="lead_merged_into_open"
      className={styles.into}
      href={`${LEADS}?lead=${encodeURIComponent(into.lead_id)}`}
      onClick={open}
    >
      {words}
      <ChevronRight size={18} aria-hidden="true" />
    </Link>
  );
}
