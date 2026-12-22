"use client";

/**
 * The head of a page, one for the whole app. The top bar has Back and the
 * page's name (shell/phone-lead.tsx), on a phone and on a computer, so what
 * is left here is a line of facts and the page's actions; with neither, the
 * page starts with its own content. The page's one heading stays, for a
 * screen reader.
 */
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { pagePlaceOf } from "../shell/page-place";
import { usePhoneHead } from "../shell/phone-head";
import styles from "./page-header.module.css";

export function PageHeader({
  "data-sx-feature": feature,
  title,
  context,
  actions,
  back,
}: {
  /** Back's name in the feature list. */
  "data-sx-feature"?: string;
  title: string;
  context?: ReactNode[];
  actions?: ReactNode;
  /** One step up. Back itself returns to the page you came from. */
  back?: { href: string; label: string };
  /** The bar says the name of every page now (kept for its callers). */
  titleInBar?: boolean;
}) {
  const place = pagePlaceOf(usePathname());
  // An outline draws its page's head before the page can say where Back
  // leads: the address knows, so nothing moves when the page arrives.
  const up = back?.href ?? (place?.back ? place.up : undefined);
  usePhoneHead({ title, up, from: back?.label, feature });
  const items = (context ?? []).filter(Boolean);
  return (
    <header
      className={styles.head}
      data-page-header=""
      data-bare={items.length || actions ? undefined : ""}
    >
      <h1 className={styles.title}>{title}</h1>
      {items.length ? (
        <p className={styles.context}>
          {items.map((item, index) => (
            <span key={index}>{item}</span>
          ))}
        </p>
      ) : null}
      {actions ? <div className={styles.actions}>{actions}</div> : null}
    </header>
  );
}
