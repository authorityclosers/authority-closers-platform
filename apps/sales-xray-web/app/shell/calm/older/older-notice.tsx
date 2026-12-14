"use client";

import { Clock3 } from "lucide-react";
import Link from "next/link";
import { OLDER_PATH } from "./older-client";
import styles from "./older.module.css";

export function OlderNotice({
  count,
  leads = false,
}: {
  count?: number;
  leads?: boolean;
}) {
  if (!count) return null;
  return (
    <p className={styles.notice} data-leads={leads || undefined}>
      <Clock3 size={15} aria-hidden="true" />
      <span>
        {count.toLocaleString("en-IN")} older {count === 1 ? "lead" : "leads"}
        {leads
          ? " moved to Older. The leads stay as they are."
          : count === 1
            ? " is out of the way"
            : " are out of the way"}
      </span>
      {!leads ? <span aria-hidden="true">·</span> : null}
      <Link data-sx-feature="shell_calm_older_see_them" href={OLDER_PATH}>
        {leads ? "See Older" : "See them"}
      </Link>
    </p>
  );
}
