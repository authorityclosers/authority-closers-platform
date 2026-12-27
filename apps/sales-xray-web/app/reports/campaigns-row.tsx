"use client";

/** Campaigns on Results, for those who manage leads: what its page says first. */
import { ChevronRight, Megaphone } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import {
  CAMPAIGNS_HREF,
  readBoard,
  sentence,
  useRead,
} from "../campaigns/campaigns-client";
import { Skeleton } from "../ui/kit";
import styles from "./reports.module.css";

const thirty = () => readBoard(30);

export function CampaignsRow({
  onFailed,
}: {
  /** It didn't load: how the page reads it again; null once it has. */
  onFailed?: (failed: { again: () => void; busy: boolean } | null) => void;
}) {
  const { data, failed, load } = useRead(thirty, "results");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!failed || !onFailed) return;
    onFailed({
      busy,
      again: () => {
        setBusy(true);
        void load().finally(() => setBusy(false));
      },
    });
    return () => onFailed(null);
  }, [failed, busy, load, onFailed]);
  return (
    <div className={styles.rows}>
      <Link
        data-sx-feature="reports_hub_link_open"
        className={styles.row}
        href={CAMPAIGNS_HREF}
        data-tone="violet"
      >
        <span className={styles.icon} aria-hidden="true">
          <Megaphone size={20} />
        </span>
        <strong>Campaigns</strong>
        {data ? (
          <span className={styles.figures} data-lines="2">
            <span>
              {sentence(data)
                .title.map((part) => part.text)
                .join(" ")}
            </span>
          </span>
        ) : failed ? (
          <span className={styles.figures} data-lines="2">
            Didn&apos;t load
          </span>
        ) : (
          <span className={styles.figures} data-lines="2">
            <Skeleton width={150} height={16} />
          </span>
        )}
        <ChevronRight size={16} aria-hidden="true" />
      </Link>
    </div>
  );
}
