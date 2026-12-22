"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { ReportGhost } from "../../../shell/report-ghost";
import styles from "./saved-report.module.css";

/** The dissolve, as in saved-report.module.css. */
const LIFT_MS = 360;
/** The longest the outline waits for a report that is there to settle. */
const SETTLE_MS = 1500;

/**
 * The report's outline stays over the page while the report is put together
 * under it, and dissolves once the report stands still: no blank moment and
 * no half-laid-out page between the outline and the report. It lies exactly
 * where the page's own outline is, so nobody sees it arrive.
 */
export function OpeningCurtain() {
  const ref = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<"over" | "lifting" | "gone">("over");

  useLayoutEffect(() => {
    const curtain = ref.current;
    const area = curtain?.closest("main");
    if (!curtain || !area) return;
    const cover = () => {
      const page = area.getBoundingClientRect();
      const under = [
        ...area.querySelectorAll<HTMLElement>("[data-report-ghost]"),
      ].find((outline) => !curtain.contains(outline));
      const outline = under?.getBoundingClientRect();
      Object.assign(curtain.style, {
        top: `${page.top}px`,
        left: `${page.left}px`,
        width: `${page.width}px`,
        height: `${page.height}px`,
      });
      if (outline?.width)
        curtain.style.padding = `${outline.top - page.top}px ${
          page.right - outline.right
        }px 0 ${outline.left - page.left}px`;
    };
    cover();
    if (typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(cover);
    watch.observe(area);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (phase === "gone") return;
    if (phase === "lifting") {
      const timer = window.setTimeout(() => setPhase("gone"), LIFT_MS);
      return () => window.clearTimeout(timer);
    }
    const area = ref.current?.closest("main");
    let frame = 0;
    let since = 0;
    let last = "";
    const look = (now: number) => {
      const stage = area
        ?.querySelector("[data-stage]")
        ?.getAttribute("data-stage");
      if (stage === "opening") {
        frame = requestAnimationFrame(look);
        return;
      }
      // Anything but a report (a notice, a call still in work) shows at once.
      if (!area || stage !== "report") {
        setPhase("gone");
        return;
      }
      since ||= now;
      const part = area.querySelector<HTMLElement>("[data-xray-part]");
      const box = part?.getBoundingClientRect();
      const at = box?.height ? `${box.left} ${box.top} ${box.width}` : "";
      // Still, and with everything in it inside the page's width.
      const still =
        at !== "" && at === last && part!.scrollWidth <= part!.clientWidth + 1;
      last = at;
      if (still || now - since >= SETTLE_MS) setPhase("lifting");
      else frame = requestAnimationFrame(look);
    };
    frame = requestAnimationFrame(look);
    return () => cancelAnimationFrame(frame);
  }, [phase]);

  if (phase === "gone") return null;
  return (
    <div
      ref={ref}
      className={styles.curtain}
      data-opening-curtain={phase}
      aria-hidden="true"
      inert
    >
      <ReportGhost />
    </div>
  );
}
