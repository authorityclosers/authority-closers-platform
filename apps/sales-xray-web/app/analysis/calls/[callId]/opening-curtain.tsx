"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { ReportGhost } from "../../../shell/report-ghost";
import styles from "./saved-report.module.css";

/** The dissolve, as in saved-report.module.css. */
const LIFT_MS = 360;
/** The longest the outline waits for a report that is there to settle. */
const SETTLE_MS = 1500;

/**
 * Puts the outline exactly over the page's area. What its place counts from
 * is read each time: the window, or the page area itself while that slides in.
 */
function cover(curtain: HTMLElement, area: HTMLElement) {
  const page = area.getBoundingClientRect();
  const own = curtain.getBoundingClientRect();
  const style = curtain.style;
  const put = (name: "top" | "left" | "width" | "height", value: number) => {
    const next = `${Math.round(value * 100) / 100}px`;
    if (style[name] !== next) style[name] = next;
  };
  put("top", page.top - own.top + (parseFloat(style.top) || 0));
  put("left", page.left - own.left + (parseFloat(style.left) || 0));
  put("width", page.width);
  put("height", page.height);
}

/** The page's own outline, under this one: where the shapes have to be. */
function underneath(curtain: HTMLElement, area: HTMLElement) {
  const outline = [
    ...area.querySelectorAll<HTMLElement>("[data-report-ghost]"),
  ].find((one) => !curtain.contains(one));
  const at = outline?.getBoundingClientRect();
  if (!at?.width) return;
  const page = area.getBoundingClientRect();
  curtain.style.padding = `${at.top - page.top}px ${
    page.right - at.right
  }px 0 ${at.left - page.left}px`;
}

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
    cover(curtain, area);
    underneath(curtain, area);
    if (typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(() => {
      cover(curtain, area);
      underneath(curtain, area);
    });
    watch.observe(area);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (phase === "gone") return;
    if (phase === "lifting") {
      const timer = window.setTimeout(() => setPhase("gone"), LIFT_MS);
      return () => window.clearTimeout(timer);
    }
    const curtain = ref.current;
    const area = curtain?.closest("main");
    let frame = 0;
    let since = 0;
    let last = "";
    const look = (now: number) => {
      if (curtain && area) cover(curtain, area);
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
      const report = area.querySelector<HTMLElement>(".studio-report");
      // The cards on show (the report, Prospect or Coaching); a report without
      // them counts once it fills half the page.
      const part =
        [
          ...(report?.querySelectorAll<HTMLElement>("[data-xray-part]") ?? []),
        ].find((cards) => cards.getBoundingClientRect().height) ??
        (report && report.offsetHeight > area.clientHeight / 2 ? report : null);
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
