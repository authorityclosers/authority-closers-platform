"use client";

import { Clock3 } from "lucide-react";
import Link from "next/link";
import { OLDER_PATH } from "./older-client";
import styles from "./older.module.css";

export function OlderNotice({ count }: { count?: number }) {
  if (!count) return null;
  return (
    <p className={styles.notice}>
      <Clock3 size={15} aria-hidden="true" />
      <span>
        {count.toLocaleString("en-IN")} older{" "}
        {count === 1 ? "lead is" : "leads are"} out of the way
      </span>
      <span aria-hidden="true">·</span>
      <Link href={OLDER_PATH}>See them</Link>
    </p>
  );
}
