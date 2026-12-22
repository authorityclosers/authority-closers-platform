"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { displayName, shortName } from "../../display-name";
import styles from "./person-display-name.module.css";

/** A measured name for person headers and People rows: one line where it fits. */
export function PersonDisplayName({ name }: { name: string }) {
  const full = displayName(name);
  const short = shortName(name);
  const [label, setLabel] = useState(full);
  // No room even so: the whole name on two lines, never dots or bare initials.
  const [wraps, setWraps] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const measure = () => {
      if (!box.current || !probe.current) return;
      const width = box.current.clientWidth;
      if (!width) return;
      // A phone shows the whole name; a table on a computer may shorten it.
      const phone = window.matchMedia?.("(max-width: 899.98px)").matches;
      for (const candidate of phone ? [full] : [full, short]) {
        probe.current.textContent = candidate;
        if (probe.current.offsetWidth <= width) {
          setLabel(candidate);
          setWraps(false);
          return;
        }
      }
      setLabel(full);
      setWraps(true);
    };
    measure();
    if (typeof ResizeObserver === "undefined" || !box.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [full, short]);
  // A screen reader hears the full name: the label as it is, or, when it is
  // shortened to fit, the full name in hidden text. aria-label isn't allowed
  // on a plain span (axe aria-prohibited-attr; the test robot, 31 Oct 2026).
  const shortened = label !== full;
  return (
    <span
      ref={box}
      className={styles.name}
      data-wraps={wraps || undefined}
      title={full}
    >
      <span aria-hidden={shortened || undefined}>{label}</span>
      {shortened ? <span className={styles.spoken}>{full}</span> : null}
      <span ref={probe} className={styles.probe} aria-hidden="true" />
    </span>
  );
}
