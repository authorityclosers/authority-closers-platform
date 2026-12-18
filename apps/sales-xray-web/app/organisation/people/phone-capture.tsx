"use client";

/**
 * A seller's phone in Settings › Phones on a phone (owner, 18 Dec 2026: "same
 * rows, same columns, edit in place"): who, and whether it records. The
 * numbers, the fix and their page open under the row. It was a paragraph and a
 * button a person, up to 240 px; now 60.
 */
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import type { CaptureCoverage } from "../../capture-guard/capture-coverage";
import { PhoneFold } from "../../settings/phone-rows";
import styles from "./phone-capture.module.css";

export function PhoneCapture({
  face,
  name,
  href,
  status,
  tone,
  coverage,
  facts,
  children,
}: {
  face: ReactNode;
  name: string;
  href: string;
  status: string;
  tone?: string;
  coverage?: CaptureCoverage | null;
  /** What else is known, a few words each. */
  facts?: ReactNode;
  /** The fix, and each phone's own line. */
  children?: ReactNode;
}) {
  const periods = coverage?.periods.filter((period) => period.rate !== null);
  return (
    <PhoneFold
      face={face}
      title={name}
      sub={
        <span className={styles.status} data-tone={tone}>
          {status}
        </span>
      }
    >
      <div className={styles.body}>
        {periods?.length ? (
          <dl className={styles.periods} aria-label="Calls recorded">
            {periods.map((period) => (
              <div key={period.days}>
                <dt>{period.days} days</dt>
                <dd>
                  {period.rate}%
                  <small>
                    {period.found} of {period.answered}
                  </small>
                </dd>
                <i
                  aria-hidden="true"
                  style={{ inlineSize: `${Math.max(3, period.rate ?? 0)}%` }}
                />
              </div>
            ))}
          </dl>
        ) : null}
        {facts ? <p className={styles.facts}>{facts}</p> : null}
        {children}
        <Link
          data-sx-feature="org_people_capture_open_person"
          href={href}
          prefetch={false}
          className={styles.open}
        >
          Open {name}
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      </div>
    </PhoneFold>
  );
}
