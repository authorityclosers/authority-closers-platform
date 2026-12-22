"use client";

/**
 * The head of a page, one for the whole app: Back, the page's name, a line of
 * facts and its actions. On a phone Back and the name are in the top bar
 * (shell/phone-lead.tsx), so the page starts with its own content; on a
 * computer they share one line, as in Settings.
 */
import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { useAppRouter } from "../shell/app-router";
import { pagePlaceOf } from "../shell/page-place";
import { usePhoneHead } from "../shell/phone-head";
import { plainTap, stepBack } from "../shell/step-back";
import { tick } from "./haptics";
import styles from "./page-header.module.css";

/** What a screen reader hears for the arrow: where it leads. */
function backName(label: string | undefined): string {
  if (!label) return "Back";
  return /^back\b/i.test(label) ? label : `Back to ${label}`;
}

export function PageHeader({
  "data-sx-feature": feature,
  title,
  context,
  actions,
  back,
  titleInBar = false,
}: {
  "data-sx-feature"?: string;
  title: string;
  context?: ReactNode[];
  actions?: ReactNode;
  /** One step up. Back itself returns to the page you came from. */
  back?: { href: string; label: string };
  /** The bar's own name for this address says it: a phone keeps that one
   *  ("Coaching"), else it shows `title` (a person's name). */
  titleInBar?: boolean;
}) {
  const router = useAppRouter();
  const place = pagePlaceOf(usePathname());
  // An outline draws its page's head before the page can say where Back
  // leads: the address knows, so nothing moves when the page arrives.
  const up = back?.href ?? (place?.back ? place.up : undefined);
  usePhoneHead({ title: titleInBar ? undefined : title, up });
  const items = (context ?? []).filter(Boolean);
  return (
    <header
      className={styles.head}
      data-page-header=""
      data-bare={items.length || actions ? undefined : ""}
    >
      <div className={styles.words}>
        <div className={styles.line}>
          {up ? (
            <Link
              data-sx-feature={feature ?? "page_header_back"}
              className={styles.back}
              href={up}
              onClick={(event) => {
                if (!plainTap(event)) return;
                event.preventDefault();
                tick();
                stepBack(up, router);
              }}
            >
              <ChevronLeft size={24} aria-hidden="true" />
              <span className={styles.hear}>{backName(back?.label)}</span>
            </Link>
          ) : null}
          <h1 className={styles.title} title={title}>
            {title}
          </h1>
        </div>
        {items.length ? (
          <p className={styles.context}>
            {items.map((item, index) => (
              <span key={index}>{item}</span>
            ))}
          </p>
        ) : null}
      </div>
      {actions ? <div className={styles.actions}>{actions}</div> : null}
    </header>
  );
}
