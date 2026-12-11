"use client";

import { ChevronRight, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type CSSProperties } from "react";

import {
  metaRequest,
  type MetaCatalogue,
} from "../../organisation/setup/meta-client";
import styles from "./lead-setup.module.css";

const SOURCES = "/settings/sources";
const CONNECTED = "/settings/apps";

export function useLeadSources(identity: string | null) {
  const [read, setRead] = useState<{
    identity: string;
    data: MetaCatalogue;
  } | null>(null);
  useEffect(() => {
    if (!identity) return;
    const control = new AbortController();
    void metaRequest<MetaCatalogue>(
      "/status",
      undefined,
      AbortSignal.any([control.signal, AbortSignal.timeout(12000)]),
    ).then(
      (data) => {
        if (!control.signal.aborted && Array.isArray(data.pages))
          setRead({ identity, data });
      },
      () => undefined,
    );
    return () => control.abort();
  }, [identity]);
  return read?.identity === identity && read.data.configured
    ? read.data.pages.filter((page) => !page.removed)
    : undefined;
}

export function LeadSetup() {
  const pages = useLeadSources("setup");
  if (!pages) return null;
  const on = pages.filter((page) => page.active);
  const selected = on.filter(
    (page) => page.forms === "all" || !!page.forms?.length,
  );
  const routing =
    selected.length > 0 && selected.every((page) => page.assign != null);
  if (routing && selected.some((page) => page.received > 0)) return null;
  const [step, label, href] = !pages.length
    ? [1, "Connect Facebook Pages", CONNECTED]
    : !selected.length
      ? [2, "Choose forms", SOURCES]
      : !routing
        ? [3, "Who gets which leads", SOURCES]
        : [4, "Send a test lead", CONNECTED];
  return (
    <div className={styles.foot}>
      <Link href={href} className={styles.card}>
        <span
          className={styles.ring}
          style={{ "--progress": `${step * 20}%` } as CSSProperties}
          aria-hidden="true"
        />
        <span>
          <small>Setup {step}/5</small>
          <strong>{label}</strong>
        </span>
        <ChevronRight size={14} aria-hidden="true" />
      </Link>
    </div>
  );
}

export function FormsWithoutPerson({ identity }: { identity: string }) {
  const pages = useLeadSources(identity);
  const forms = new Set(
    pages?.flatMap((page) =>
      page.active && page.assign?.mode === "none"
        ? (page.formsCovered ?? [])
            .filter((form) => form.status === "ACTIVE")
            .map((form) => form.id)
        : [],
    ),
  );
  if (!forms.size) return null;
  return (
    <Link className={styles.assign} href={SOURCES}>
      <TriangleAlert size={13} aria-hidden="true" />
      No person: {forms.size.toLocaleString("en-IN")}{" "}
      {forms.size === 1 ? "form" : "forms"} <span>Assign</span>
    </Link>
  );
}
