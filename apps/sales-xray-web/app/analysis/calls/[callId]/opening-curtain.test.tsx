import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { OpeningCurtain } from "./opening-curtain";
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let main: HTMLElement;
let studio: HTMLElement;
let root: Root;

const box = (left: number, top: number, width: number, height: number) => () =>
  new DOMRect(left, top, width, height);

/** Where a fixed box counts from: the window, or a page area on the move. */
let origin = { left: 0, top: 0 };

beforeEach(() => {
  origin = { left: 0, top: 0 };
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      if (!this.matches("[data-opening-curtain]")) return new DOMRect();
      const at = (this as HTMLElement).style;
      return new DOMRect(
        origin.left + (parseFloat(at.left) || 0),
        origin.top + (parseFloat(at.top) || 0),
        parseFloat(at.width) || 0,
        parseFloat(at.height) || 0,
      );
    },
  );
  main = document.createElement("main");
  main.getBoundingClientRect = box(0, 56, 360, 660);
  studio = document.createElement("div");
  studio.setAttribute("data-stage", "opening");
  const outline = document.createElement("div");
  outline.setAttribute("data-report-ghost", "");
  outline.getBoundingClientRect = box(24, 80, 312, 600);
  studio.append(outline);
  const slot = document.createElement("div");
  main.append(studio, slot);
  document.body.append(main);
  root = createRoot(slot);
});
afterEach(async () => {
  await act(async () => root.unmount());
  main.remove();
  vi.restoreAllMocks();
});

const curtain = () => main.querySelector<HTMLElement>("[data-opening-curtain]");
const state = () => curtain()?.getAttribute("data-opening-curtain") ?? "gone";
const wait = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

/** The report as it stands in the page: 328 px of room, `content` px used. */
function report(content: number, cards = true) {
  const page = document.createElement("section");
  page.className = "studio-report";
  const part = cards ? document.createElement("section") : page;
  if (cards) {
    part.setAttribute("data-xray-part", "overview");
    page.append(part);
  } else Object.defineProperty(page, "offsetHeight", { value: 900 });
  part.getBoundingClientRect = box(16, 241, 328, 320);
  Object.defineProperty(part, "clientWidth", { value: 328 });
  const fill = (width: number) =>
    Object.defineProperty(part, "scrollWidth", {
      value: width,
      configurable: true,
    });
  fill(content);
  studio.replaceChildren(page);
  studio.setAttribute("data-stage", "report");
  return fill;
}

it("lies over the page exactly where the page's own outline is, and answers to nothing", async () => {
  await act(async () => root.render(<OpeningCurtain />));
  const over = curtain()!;
  expect(over.style.top).toBe("56px");
  expect(over.style.width).toBe("360px");
  expect(over.style.height).toBe("660px");
  expect(over.style.padding).toBe("24px 24px 0px");
  expect(over.getAttribute("aria-hidden")).toBe("true");
  expect(over.hasAttribute("inert")).toBe(true);
});

it("keeps its place while the page area slides in under it, and after", async () => {
  origin = { left: 0, top: 56 };
  await act(async () => root.render(<OpeningCurtain />));
  expect(curtain()!.getBoundingClientRect().top).toBe(56);
  origin = { left: 0, top: 0 };
  await wait(60);
  expect(state()).toBe("over");
  expect(curtain()!.getBoundingClientRect().top).toBe(56);
});

it("waits while the call opens, and dissolves once the report stands still inside the page", async () => {
  await act(async () => root.render(<OpeningCurtain />));
  await wait(120);
  expect(state()).toBe("over");
  // The report is there but its cards still run past the page: not yet.
  const fill = report(402);
  await wait(120);
  expect(state()).toBe("over");
  fill(328);
  await wait(120);
  expect(state()).toBe("lifting");
  await wait(420);
  expect(state()).toBe("gone");
});

it("does not keep a report waiting that has no cards of its own", async () => {
  Object.defineProperty(main, "clientHeight", { value: 660 });
  await act(async () => root.render(<OpeningCurtain />));
  report(328, false);
  await wait(120);
  expect(state()).toBe("lifting");
});

it("gives way at once to anything that is not a report", async () => {
  await act(async () => root.render(<OpeningCurtain />));
  await wait(40);
  expect(state()).toBe("over");
  studio.setAttribute("data-stage", "recovery");
  await wait(60);
  expect(state()).toBe("gone");
});
