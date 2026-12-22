"use client";

/**
 * The left side of the phone's top bar. A tab shows the workspace, as the
 * shell draws it (`children`). Every other page shows Back and its own name
 * there, one size and one place for all of them, so where you are and how
 * you leave never move from page to page.
 */
import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { useEffect, type CSSProperties, type ReactNode } from "react";

import { tick } from "../ui/haptics";
import { useAppRouter } from "./app-router";
import { pagePlaceOf } from "./page-place";
import { useSaidHead } from "./phone-head";
import { markStep, plainTap, stepBack } from "./step-back";
import styles from "./phone-lead.module.css";

export function PhoneLead({
  path,
  settled,
  title,
  children,
}: {
  /** The page on screen, or the tapped one while its outline stands in. */
  path: string | null;
  /** False while a tapped place's outline stands in for its page. */
  settled: boolean;
  /** The page's name as the shell knows it. */
  title: string | null;
  children: ReactNode;
}) {
  const router = useAppRouter();
  const said = useSaidHead();
  const words = settled ? said : null;
  const place = pagePlaceOf(path);
  useEffect(() => {
    if (settled) markStep();
  }, [path, settled]);
  // Inside a tab only a view with its own Back takes the bar.
  if (!place && !words?.onBack) return children;
  const name = words?.title ?? place?.title ?? title ?? "";
  const up = words?.up ?? place?.up ?? "/dashboard";
  return (
    <div className={styles.lead} data-phone-head="">
      {/* A plain link, not ScreenLink: that one moves the screen on the
          finger's way down, before Back knows where it goes. */}
      <Link
        data-sx-feature="shell_phone_back"
        data-phone-back=""
        className={styles.back}
        href={up}
        aria-label="Back"
        onClick={(event) => {
          if (!plainTap(event)) return;
          event.preventDefault();
          tick();
          if (words?.onBack) words.onBack();
          else stepBack(up, router);
        }}
      >
        <ChevronLeft size={26} strokeWidth={2.25} aria-hidden="true" />
      </Link>
      <p
        className={styles.name}
        data-phone-title=""
        title={name}
        style={{ "--sx-bar-chars": Math.max(1, name.length) } as CSSProperties}
      >
        {name}
      </p>
      {words?.tools ? (
        <span className={styles.tools}>{words.tools}</span>
      ) : null}
    </div>
  );
}
