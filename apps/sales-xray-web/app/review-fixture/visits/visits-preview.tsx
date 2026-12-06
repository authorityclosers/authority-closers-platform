"use client";

/** Fictional visit review. No live data or provider requests. */
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { MeetingCard } from "../../leads/pipeline/meeting-card";
import { VisitMetricsCard, VisitNumbers } from "../../dashboard/visit-metrics";
import { fixtureDetail } from "../lead-pipeline/lead-pipeline-data";
import styles from "./visits-preview.module.css";

function Preview() {
  const params = useSearchParams();
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setMounted(true), 0);
    return () => window.clearTimeout(timer);
  }, []);
  const [detail, setDetail] = useState(() => {
    const initial = fixtureDetail();
    initial.lead = { ...initial.lead, name: "Priya Fictional" };
    if (initial.meeting) {
      initial.meeting.mode = "in_person";
      initial.meeting.mode_label = "Site visit";
      initial.meeting.location = "Fictional showroom, Baner Road, Pune";
      initial.meeting.link = null;
      initial.meeting.starts_at = new Date(
        Date.now() + (params.get("state") === "late" ? -1 : 1) * 15 * 60_000,
      ).toISOString();
    }
    return initial;
  });
  if (!mounted) return <main className={styles.main}>Loading visit…</main>;
  const empty = params.get("state") === "empty" || !detail.meeting;
  const loading = params.get("state") === "loading";
  return (
    <main className={styles.main} data-visits-fixture="" data-visits-ready="">
      <p className={styles.hint}>Fictional review data</p>
      <h1>Priya Fictional</h1>
      <p>Site visit · buyer follow-up</p>
      {loading ? (
        <div className={styles.loading} role="status">
          Loading visit…
        </div>
      ) : empty ? (
        <section className={styles.empty}>
          <h2>No visit booked</h2>
          <p>Book a meeting from the lead’s stage picker.</p>
        </section>
      ) : (
        <MeetingCard detail={detail} onChanged={setDetail} />
      )}
      <div className={styles.metrics}>
        {loading ? (
          <>
            <h2>Visits and bookings</h2>
            <VisitNumbers value={null} />
          </>
        ) : (
          <VisitMetricsCard scope="team" />
        )}
      </div>
    </main>
  );
}
export function VisitsPreview() {
  return (
    <Suspense fallback={null}>
      <Preview />
    </Suspense>
  );
}
