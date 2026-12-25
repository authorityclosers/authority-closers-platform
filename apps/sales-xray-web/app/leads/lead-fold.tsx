"use client";

/**
 * One folded group on the lead's page (23 Dec 2026): its name, how many things
 * are in it, a word on what they are, and an arrow. What is inside stays
 * mounted while it is shut, so a field being typed in or a recording being
 * read is never lost; it is out of reach and out of sight.
 */

import { ChevronDown } from "lucide-react";
import { useId, type ReactNode, type Ref } from "react";

import { haptic } from "../ui/haptics";
import styles from "./lead-now.module.css";

export function Fold({
  title,
  count,
  hint,
  icon,
  open,
  onToggle,
  feature,
  sectionRef,
  aside,
  children,
}: {
  title: string;
  /** How many are inside; nothing is said of none. */
  count?: number;
  /** A word on what is inside, under its name. */
  hint?: ReactNode;
  icon: ReactNode;
  open: boolean;
  onToggle: (open: boolean) => void;
  feature: string;
  sectionRef?: Ref<HTMLElement>;
  /** One way on, in the head beside the arrow (a phone, ui/one). */
  aside?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      ref={sectionRef}
      className={styles.fold}
      aria-label={title}
      data-open={open ? "" : undefined}
    >
      <h3 className={styles.foldHead}>
        <button
          type="button"
          className={styles.foldButton}
          aria-expanded={open}
          aria-controls={id}
          data-sx-feature={feature}
          onClick={() => {
            haptic("tap");
            onToggle(!open);
          }}
        >
          <span className={styles.foldIcon} aria-hidden="true">
            {icon}
          </span>
          <span className={styles.foldWords}>
            <span className={styles.foldTitle}>
              {title}
              {count ? <span className={styles.foldCount}>{count}</span> : null}
            </span>
            {hint ? <span className={styles.foldHint}>{hint}</span> : null}
          </span>
          <ChevronDown
            size={18}
            className={styles.foldArrow}
            aria-hidden="true"
          />
        </button>
      </h3>
      {aside ? <div className={styles.foldAside}>{aside}</div> : null}
      <div id={id} className={styles.foldBody} hidden={!open}>
        {children}
      </div>
    </section>
  );
}
