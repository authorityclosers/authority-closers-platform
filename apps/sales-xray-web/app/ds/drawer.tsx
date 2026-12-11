// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
"use client";

import { CircleHelp } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { useDesktopUi } from "../shell/calm/desktop-ui";
import { Sheet } from "../ui/sheet";
import styles from "./drawer.module.css";

export function Drawer({
  open,
  title,
  icon,
  context,
  help,
  children,
  footer,
  onClose,
}: {
  open: boolean;
  title: string;
  icon?: ReactNode;
  context?: ReactNode;
  help?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
}) {
  const desktopNew = useDesktopUi();
  if (!desktopNew) return null;
  return (
    <Sheet
      title={title}
      lead={icon}
      open={open}
      onClose={onClose}
      wide="right"
      className={styles.drawer}
      footer={footer}
    >
      {context || help ? (
        <div className={styles.context}>
          {context}
          {help ? (
            <details className={styles.help}>
              <summary>
                <CircleHelp size={16} aria-hidden="true" /> About this form
              </summary>
              {help}
            </details>
          ) : null}
        </div>
      ) : null}
      {children}
    </Sheet>
  );
}

export function DrawerSection({
  title,
  help,
  aside,
  children,
  id,
}: {
  title?: ReactNode;
  help?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section
      className={styles.section}
      id={id}
      aria-label={typeof title === "string" ? title : undefined}
    >
      {title || aside ? (
        <div className={styles.sectionHead}>
          {title ? <h3>{title}</h3> : null}
          {aside ? <span>{aside}</span> : null}
        </div>
      ) : null}
      {help ? <div className={styles.sectionHelp}>{help}</div> : null}
      {children}
    </section>
  );
}

export function DrawerFooter({
  status,
  tone = "info",
  children,
}: {
  status?: ReactNode;
  tone?: "error" | "warning" | "info";
  children: ReactNode;
}) {
  return (
    <div className={styles.foot}>
      {status ? (
        <p
          className={styles.status}
          data-tone={tone}
          role={tone === "error" ? "alert" : "status"}
        >
          {status}
        </p>
      ) : null}
      <div className={styles.actions}>{children}</div>
    </div>
  );
}

export function ContextChip({
  icon,
  children,
  href,
}: {
  icon?: ReactNode;
  children: ReactNode;
  href?: string;
}) {
  const content = (
    <>
      {icon}
      <span>{children}</span>
    </>
  );
  return href ? (
    <Link href={href} className={styles.chip}>
      {content}
    </Link>
  ) : (
    <span className={styles.chip}>{content}</span>
  );
}
