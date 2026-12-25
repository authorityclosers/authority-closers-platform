// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { LeadMeta, pageWords } from "./lead-meta";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  // A letter is 7 px wide, a chip's words have 210 px.
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return (this.textContent ?? "").length * 7;
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(210);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("slides a list's long name to its end on a phone, and leaves the short ones still", () => {
  act(() =>
    root.render(
      <LeadMeta
        source="File: Fictional _ Consolidated Partner Leads _ 4 Categories.xlsx"
        why="Try again · did not pick"
      />,
    ),
  );
  const chips = [...host.querySelectorAll("li")];
  expect(chips.map((chip) => chip.textContent)).toEqual([
    "Fictional _ Consolidated Partner Leads _ 4 Categories",
    "Try again",
    "Did not pick",
  ]);
  const [long, ...short] = chips.map((chip) => chip.querySelector("span")!);
  expect(long.hasAttribute("data-sliding")).toBe(true);
  // 53 letters: 371 px in 210, and 4 px past the end.
  expect(long.style.getPropertyValue("--slide-by")).toBe("-165px");
  for (const words of short)
    expect(words.hasAttribute("data-sliding")).toBe(false);

  const css = readFileSync("app/dashboard/lead-meta.module.css", "utf8");
  const phone = css.slice(css.indexOf("@media (max-width: 899.98px)"));
  expect(phone).toMatch(/\.words \{\s*text-overflow: clip;/);
});

// 25 Dec 2026: "/free-masterclass" on a seller's Home read as an address.
it("says a page's address in words, and leaves every other source alone", () => {
  expect(pageWords("/free-masterclass")).toBe("Free masterclass");
  expect(pageWords("/offers/new_year.html?utm=1")).toBe("Offers new year");
  expect(pageWords("/")).toBe("Website");
  expect(pageWords("Sales coaching lead form")).toBe(
    "Sales coaching lead form",
  );
});
