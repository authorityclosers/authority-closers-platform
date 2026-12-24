// A tap paints first (24 Dec 2026): what opens, draws and closes a lead never
// asks the browser for a measure after it has changed the page. Each such
// question lays the whole page out once more, inside the tap.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { NoticeCenter } from "../notice-center";
import { dayInput } from "./arrived-pick";
import { LeadPageFrame } from "./lead-page-frame";
import { morningIn } from "./reminder-times";
import { StageStepper } from "./stage-stepper";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
/** Observers made, to be told of the first layout by hand. */
let told: (() => void)[];

beforeEach(() => {
  told = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(run: ResizeObserverCallback) {
        told.push(() => run([], this as unknown as ResizeObserver));
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Runs `seen` at every read of one measure, on any element. */
function onRead(proto: object, name: string, seen: (node: Element) => void) {
  vi.spyOn(proto as Record<string, number>, name, "get").mockImplementation(
    function (this: unknown) {
      seen(this as Element);
      return 0;
    },
  );
}

const phone = () =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width: 599.98px"),
    addEventListener() {},
    removeEventListener() {},
  }));

function shell() {
  const page = document.createElement("div");
  page.setAttribute("data-shell-content", "");
  page.append(document.createElement("ul"));
  document.body.append(page);
  return page;
}

const frame = (open: boolean, foot = "Call") => (
  <LeadPageFrame
    open={open}
    label="Asha Example"
    onClose={() => undefined}
    footer={<b>{foot}</b>}
  >
    <p>The lead</p>
  </LeadPageFrame>
);

it("opening a lead reads the list's place before the page changes", async () => {
  phone();
  const page = shell();
  const late: boolean[] = [];
  onRead(Element.prototype, "scrollTop", () =>
    late.push(
      page.style.visibility === "hidden" ||
        document.querySelector("[data-lead-page]") !== null,
    ),
  );
  await act(async () => root.render(frame(true)));
  expect(page.style.visibility).toBe("hidden");
  expect(late.length).toBeGreaterThan(0);
  expect(late).not.toContain(true);
});

it("closing gives the page back whole before the lead leaves it", async () => {
  phone();
  const page = shell();
  await act(async () => root.render(frame(true)));
  expect(page.hasAttribute("inert")).toBe(true);
  const gone = vi.spyOn(page, "removeAttribute");
  let standing: boolean | null = null;
  gone.mockImplementation((name) => {
    if (name === "inert")
      standing = document.querySelector("[data-lead-page]") !== null;
    Element.prototype.removeAttribute.call(page, name);
  });
  // As Leads and Home close it: the lead is taken out of the page.
  await act(async () => root.render(null));
  expect(page.hasAttribute("inert")).toBe(false);
  expect(standing).toBe(true);
});

it("a lead drawn again doesn't measure its foot again", async () => {
  phone();
  shell();
  const boxes = vi.spyOn(Element.prototype, "getBoundingClientRect");
  await act(async () => root.render(frame(true)));
  await act(async () => root.render(frame(true, "Call again")));
  expect(boxes).not.toHaveBeenCalled();
});

const steps = () =>
  ["New lead", "Open", "Interested", "Won"].map((label) => ({
    key: label,
    label,
  }));
const strip = (current = "Open") => (
  <StageStepper
    steps={steps()}
    current={current}
    movable={new Set()}
    onPick={() => undefined}
  />
);

it("the stage strip waits for the layout, reads every mark, then draws its lines", async () => {
  const order: string[] = [];
  onRead(HTMLElement.prototype, "offsetLeft", () => order.push("read"));
  vi.spyOn(window, "requestAnimationFrame").mockReturnValue(0);
  await act(async () => root.render(strip()));
  expect(order).toEqual([]);

  for (const item of host.querySelectorAll("li")) {
    Object.defineProperty(item, "offsetParent", { value: host });
    vi.spyOn(item.style, "setProperty").mockImplementation(() => {
      order.push("draw");
    });
  }
  await act(async () => told.forEach((tell) => tell()));
  expect(order).toContain("draw");
  expect(order.lastIndexOf("read")).toBeLessThan(order.indexOf("draw"));
});

it("the stage strip is measured again only when its steps change", async () => {
  vi.spyOn(window, "requestAnimationFrame").mockReturnValue(0);
  await act(async () => root.render(strip()));
  const first = told.length;
  // The lead's card draws at every letter typed in it, with a new list.
  await act(async () => root.render(strip()));
  await act(async () => root.render(strip()));
  expect(told).toHaveLength(first);
  await act(async () => root.render(strip("Interested")));
  expect(told.length).toBeGreaterThan(first);
});

it("a tap that moves the focus doesn't ask how wide the window is", async () => {
  await act(async () => root.render(<NoticeCenter />));
  const button = document.createElement("button");
  const box = document.createElement("textarea");
  document.body.append(button, box);
  let asked = 0;
  const width = window.innerWidth;
  vi.spyOn(window, "innerWidth", "get").mockImplementation(() => {
    asked += 1;
    return width;
  });
  await act(async () => button.focus());
  await act(async () => button.blur());
  expect(asked).toBe(0);
  // In a box it still does: the keyboard has half of a phone's screen.
  await act(async () => box.focus());
  expect(asked).toBeGreaterThan(0);
});

it("days and team hours don't make a new clock at every draw", () => {
  const hours = { start: "10:00", timezone: "Asia/Kolkata" };
  const now = new Date("2026-12-24T06:00:00Z");
  morningIn(1, now, hours);
  const made = vi.spyOn(Intl, "DateTimeFormat");
  expect(dayInput(1, now)).toBe("2026-12-23");
  expect(morningIn(1, now, hours).toISOString()).toBe(
    "2026-12-25T04:30:00.000Z",
  );
  expect(made).not.toHaveBeenCalled();
});
