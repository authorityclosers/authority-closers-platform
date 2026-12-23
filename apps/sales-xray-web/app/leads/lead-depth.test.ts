import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { depthFor, useLeadDepth } from "./lead-depth";

const css = readFileSync(
  join(process.cwd(), "app/leads/leads.module.css"),
  "utf8",
);
afterEach(() => vi.unstubAllGlobals());

/** The @media a rule stands in: the last one opened before it. */
const mediaOf = (rule: string) => {
  const at = css.indexOf(rule);
  expect(at).toBeGreaterThan(-1);
  const start = css.lastIndexOf("@media", at);
  return css.slice(start, css.indexOf("{", start));
};

it("keeps the leads in the middle of the screen at full size, the edges a little smaller", () => {
  expect(depthFor(0).scale).toBe(1);
  expect(depthFor(0.4).scale).toBe(1);
  expect(depthFor(1).scale).toBeCloseTo(0.94);
  expect(depthFor(-1).scale).toBeCloseTo(0.94);
});

// 900 px, 22 Dec 2026: the last rows of a computer's list stood 6 and 12 px to
// the right of the others. Its rows share one card; a phone's are cards.
it("gives that depth to a phone's cards only, and to nobody who turned motion off", () => {
  const media = mediaOf("scale: var(--lead-scale, 1)");
  expect(media).toContain("(max-width: 899.98px)");
  expect(media).toContain("(prefers-reduced-motion: no-preference)");
});

// A scroll on a small phone (24 Dec 2026): a row read after another one was
// changed makes the browser lay out the list again for every row.
it("reads every row before it changes one, and leaves a row that keeps its size", () => {
  document.body.innerHTML = `<ul class="leadList">${"<li class='leadLine'><div class='leadFace'><b></b></div></li>".repeat(4)}</ul>`;
  const rows = [...document.querySelectorAll<HTMLElement>("li")];
  const did: string[] = [];
  rows.forEach((row, index) => {
    row.getBoundingClientRect = () => {
      did.push("read");
      return new DOMRect(0, index * 220, 300, 80);
    };
    const face = row.firstElementChild as HTMLElement;
    const set = face.style.setProperty.bind(face.style);
    face.style.setProperty = (name: string, value: string | null) => {
      did.push("change");
      set(name, value);
    };
  });
  let frame: FrameRequestCallback = () => undefined;
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
    frame = run;
    return 1;
  });
  const Depth = () => (useLeadDepth(), null);
  const root = createRoot(document.createElement("div"));
  act(() => root.render(createElement(Depth)));
  frame(0);
  expect(did.lastIndexOf("read")).toBeLessThan(did.indexOf("change"));
  const [face] = document.querySelectorAll<HTMLElement>(".leadFace");
  expect(face.style.getPropertyValue("--lead-scale")).not.toBe("");
  did.length = 0;
  window.dispatchEvent(new Event("scroll"));
  frame(0);
  expect(did).toEqual(["read", "read", "read", "read"]);
  act(() => root.unmount());
});

it("tells its size to the card alone: what is inside it is not styled again", () => {
  const sheet = readFileSync(join(process.cwd(), "app/styles.css"), "utf8");
  for (const name of ["--lead-scale", "--head-tilt"])
    expect(sheet).toMatch(
      new RegExp(`@property ${name} \\{[^}]*inherits: false;`),
    );
  expect(css).toMatch(
    /\.leadLine > \.leadFace \{\s*scale: var\(--lead-scale, 1\);/,
  );
});
