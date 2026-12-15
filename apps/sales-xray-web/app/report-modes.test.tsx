import { act } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReportModes } from "./report-modes";
import {
  WorkspaceAccessContext,
  type WorkspaceAccessValue,
} from "./workspace-access";
import {
  DOCUMENT_CHAPTERS,
  type DocumentReportData,
} from "./report-document-data";
import { syntheticReport } from "./review-fixture/report/synthetic-report";

// Exercise the mode controls; Blob generation and rendering have their own contract tests.
vi.mock("./report-document", () => ({
  ReportDocument: ({ data, id }: { data?: DocumentReportData; id: string }) => (
    <div
      data-document-export
      data-title={data?.title}
      data-revision={data?.analysisBasis?.transcriptRevision}
    >
      <a download href="blob:test">
        Download .docx
      </a>
      {DOCUMENT_CHAPTERS.map((chapter) => (
        <section key={chapter.id} data-report-mode-section={chapter.id}>
          <h2 id={`${id}-heading-${chapter.id}`} tabIndex={-1}>
            {chapter.label}
          </h2>
        </section>
      ))}
    </div>
  ),
}));
import { useReportNavigation } from "./report-reading-context";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  localStorage.removeItem("ac:report-text-size");
  window.history.replaceState(null, "", "/");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const call = "c2793fdf-4948-47e4-a4bc-973f2b7720bc";
// A guest preview has no six-pillar Report, so the classic Reading, Tabbed
// and Document views (and their navigation) stay the whole toolbar.
const legacyReport = {
  ...syntheticReport,
  preview: { version: "guest-findings-v1", sections: {} },
} as unknown as typeof syntheticReport;
function JumpToPoint() {
  const navigate = useReportNavigation();
  return (
    <button type="button" onClick={() => navigate?.("overview", "14")}>
      Focus point 14
    </button>
  );
}
function panels() {
  return [
    {
      id: "overview",
      label: "Overview",
      content: (
        <div data-review-point="14" tabIndex={-1}>
          Summary point
        </div>
      ),
    },
    { id: "prospect", label: "Prospect", content: <p>Prospect</p> },
    {
      id: "moments",
      label: "Moments",
      content: (
        <>
          <input aria-label="Moment note" />
          <JumpToPoint />
        </>
      ),
    },
    { id: "skills", label: "Sales skills", content: <p>Skills</p> },
    {
      id: "next-call-plan",
      label: "Next-call plan",
      content: <p>Plan</p>,
    },
    { id: "transcript", label: "Transcript", content: <p>Conversation</p> },
  ];
}
async function render(boundCallId?: string) {
  await act(async () =>
    root.render(
      <ReportModes
        panels={panels()}
        boundCallId={boundCallId}
        documentData={{ report: legacyReport }}
      />,
    ),
  );
}
const sections = () =>
  [
    ...container.querySelectorAll<HTMLElement>("[data-report-mode-section]"),
  ].filter((section) => !section.closest("[data-reading-panels][hidden]"));
const mode = () => container.querySelector<HTMLElement>("[data-report-modes]")!;

it("opens call Coaching from the retained report without loading another route", async () => {
  const onSelect = vi.fn();
  await act(async () =>
    root.render(
      <ReportModes
        panels={panels()}
        boundCallId={call}
        documentData={{ report: syntheticReport }}
        onSelectEvidence={onSelect}
      />,
    ),
  );
  // The six-part Report is the default; Coaching sits beside it.
  expect(mode().dataset.view).toBe("story");
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[title="Coaching view"]')!
      .click(),
  );
  await act(async () => {
    await import("./report-call-coaching");
  });
  expect(mode().dataset.view).toBe("coaching");
  expect(window.location.search).toContain("view=coaching");
  expect(window.location.search).toContain("section=call-coaching");
  expect(sections()).toHaveLength(1);
  expect(container.textContent).toContain("Coaching for this call");
  expect(container.textContent).toContain(
    syntheticReport.overview!.next_call_focus!.behavior,
  );
  const source = container.querySelector<HTMLButtonElement>(
    "[data-call-coaching] button",
  )!;
  await act(async () => source.click());
  expect(onSelect).toHaveBeenCalledWith(
    syntheticReport.improvements[0].evidence[0],
    "Coaching for this call",
  );
  // 16 Oct owner: the old Details view is gone; Report is the way back.
  expect(container.querySelector('button[title="Details view"]')).toBeNull();
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[title="Report view"]')!
      .click(),
  );
  expect(mode().dataset.view).toBe("story");
});

it("renders an initially chosen Coaching view without a processing screen", () => {
  window.history.replaceState(
    null,
    "",
    `/analysis?call=${call}&view=coaching&section=call-coaching`,
  );
  // The URL is a browser snapshot: server output stays at the existing default.
  const html = renderToString(
    <ReportModes
      panels={panels()}
      boundCallId={call}
      documentData={{ report: syntheticReport }}
      initialView="coaching"
    />,
  );
  expect(html).toContain('data-view="coaching"');
  expect(html).toContain("Coaching for this call");
  expect(html).not.toContain("Working on your call");
});

it("opens Prospect as its own view between Report and Coaching (owner, 19 Oct)", () => {
  window.history.replaceState(null, "", `/analysis?call=${call}&view=prospect`);
  const html = renderToString(
    <ReportModes
      panels={panels()}
      boundCallId={call}
      structure="pillars"
      documentData={{ report: syntheticReport }}
      initialView="prospect"
    />,
  );
  expect(html).toContain('data-view="prospect"');
  expect(html).toContain("Prospect’s Information");
  // The view switch reads Report | Prospect | Coaching.
  const order = [
    "Report view",
    "Prospect&#x27;s Information view",
    "Coaching view",
  ].map((label) => html.indexOf(`aria-label="${label}"`));
  expect(order.every((at) => at > 0)).toBe(true);
  expect([...order].sort((x, y) => x - y)).toEqual(order);
  // The Report keeps its three parts; Prospect is not one of them.
  expect(html).not.toContain('data-report-mode-section="prospect"');
});

it("tells the page which view shows, so the header can follow the tab", async () => {
  window.history.replaceState(null, "", `/analysis?call=${call}&view=prospect`);
  const seen = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ReportModes
        panels={panels()}
        boundCallId={call}
        structure="pillars"
        documentData={{ report: syntheticReport }}
        onViewChange={seen}
      />,
    ),
  );
  expect(seen).toHaveBeenLastCalledWith("prospect");
  await act(async () => root.unmount());
  host.remove();
});

it("shows report sections in one continuous reading layout without transcript section", async () => {
  await render();
  expect(mode().dataset.view).toBe("reading");
  // The tab strip, section list and sections share one light report surface,
  // in light; in dark it follows the app (tokens.css [data-lx-surface="light"]).
  expect(mode().getAttribute("data-lx-surface")).toBe("light");
  expect(sections()).toHaveLength(5);
  expect(sections().every((section) => !section.hidden)).toBe(true);
  expect(
    container.querySelector("[data-report-mode-section='transcript']"),
  ).toBeNull();
  expect(
    container.querySelectorAll("nav[aria-label='Report sections'] a"),
  ).toHaveLength(5);
  expect(
    container.querySelector('[aria-pressed="true"]')?.textContent,
  ).toContain("Reading");
});

it("lists the document sections in page order without a transcript appendix", async () => {
  await render(call);
  const viewButtons = container.querySelectorAll<HTMLButtonElement>(
    '[role="group"] button',
  );
  await act(async () => viewButtons[2].click());
  expect(mode().dataset.view).toBe("document");
  // The compact DOCX (AUT-983 redo) leaves the transcript in the app.
  const exported = [
    ...container.querySelectorAll(
      "[data-document-export] [data-report-mode-section]",
    ),
  ].map((section) => section.getAttribute("data-report-mode-section"));
  expect(exported).not.toContain("transcript");
  expect(exported).toEqual(DOCUMENT_CHAPTERS.map((chapter) => chapter.id));
});

it("bookmarks a selected section without hiding other report content", async () => {
  await render(call);
  await act(async () =>
    container
      .querySelector<HTMLAnchorElement>('a[aria-label="Moments"]')!
      .click(),
  );
  expect(mode().dataset.reportSection).toBe("moments");
  expect(window.location.search).toContain(`call=${call}`);
  expect(window.location.search).toContain("view=reading");
  expect(window.location.search).toContain("section=moments");
  expect(sections().every((section) => !section.hidden)).toBe(true);
});

it("keeps all six accessible tabs available without horizontal overflow", async () => {
  await render(call);
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-pressed="false"]')!
      .click(),
  );
  expect(mode().dataset.view).toBe("tabs");
  expect(window.location.search).toContain("view=tabs");
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(6);
  expect(sections().filter((section) => !section.hidden)).toHaveLength(1);

  const moments = container.querySelector<HTMLButtonElement>(
    '[role="tab"][aria-label="Moments"]',
  );
  expect(moments).not.toBeNull();
  await act(async () => moments!.click());
  expect(mode().dataset.reportSection).toBe("moments");
  expect(
    sections()
      .filter((section) => !section.hidden)
      .map((section) => section.id),
  ).toEqual([expect.stringContaining("section-moments")]);
  expect(window.location.search).toContain("view=tabs");

  const viewButtons = container.querySelectorAll<HTMLButtonElement>(
    '[role="group"] button',
  );
  await act(async () => viewButtons[0].click());
  expect(mode().dataset.view).toBe("reading");
  expect(sections().every((section) => !section.hidden)).toBe(true);
  await act(async () => viewButtons[1].click());
  expect(mode().dataset.view).toBe("tabs");
  const momentsTab = container.querySelector<HTMLButtonElement>(
    '[role="tab"][aria-label="Moments"]',
  );
  await act(async () => momentsTab!.click());

  const scroll = vi.fn();
  const previous = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollIntoView",
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: scroll,
  });
  try {
    const jump = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].find((button) => button.textContent?.trim() === "Focus point 14")!;
    await act(async () => jump.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(mode().dataset.view).toBe("tabs");
    expect(mode().dataset.reportSection).toBe("overview");
    expect(sections().filter((section) => !section.hidden)).toHaveLength(1);
    expect(
      sections().find((section) => !section.hidden)?.dataset.reportModeSection,
    ).toBe("overview");
    expect(container.querySelector('[data-review-point="14"]')).toBe(
      document.activeElement,
    );
    expect(scroll).toHaveBeenCalledOnce();
  } finally {
    if (previous)
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", previous);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

const settle = () =>
  act(async () => new Promise((resolve) => setTimeout(resolve, 90)));
const buttonNamed = (text: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === text,
  );
async function jumpFromMoments() {
  const jump = buttonNamed("Focus point 14")!;
  jump.focus();
  await act(async () => jump.click());
  await settle();
  return jump;
}

it("returns from a jump to the original URL without a section and its exact control", async () => {
  window.history.replaceState(null, "", `/?call=${call}`);
  await render(call);
  const push = vi.spyOn(window.history, "pushState");
  const jump = await jumpFromMoments();
  // The destination is a real history entry, focused and briefly marked.
  expect(push).toHaveBeenCalledOnce();
  expect(window.location.search).toContain("section=overview");
  const point = container.querySelector<HTMLElement>(
    '[data-review-point="14"]',
  );
  expect(document.activeElement).toBe(point);
  expect(point?.getAttribute("data-arrived")).toBe("true");

  await act(async () => buttonNamed("Back to Moments")!.click());
  await settle();
  // The jump entry is undone rather than stacked, so the URL is the original.
  expect(window.location.search).toBe(`?call=${call}`);
  expect(document.activeElement).toBe(jump);
  expect(container.querySelector("[data-report-return]")).toBeNull();
});

it("restores the jump origin on browser Back as well", async () => {
  window.history.replaceState(null, "", `/?call=${call}`);
  await render(call);
  const jump = await jumpFromMoments();
  expect(container.querySelector("[data-report-return]")).not.toBeNull();
  await act(async () => window.history.back());
  await settle();
  expect(window.location.search).toBe(`?call=${call}`);
  expect(document.activeElement).toBe(jump);
  expect(container.querySelector("[data-report-return]")).toBeNull();
});

it("returns to the originating tab in the tabbed view", async () => {
  const origin = `?call=${call}&view=tabs&section=moments`;
  window.history.replaceState(null, "", `/${origin}`);
  await render(call);
  const jump = await jumpFromMoments();
  expect(mode().dataset.view).toBe("tabs");
  expect(
    sections().find((section) => !section.hidden)?.dataset.reportModeSection,
  ).toBe("overview");

  await act(async () => buttonNamed("Back to Moments")!.click());
  await settle();
  expect(window.location.search).toBe(origin);
  expect(
    sections().find((section) => !section.hidden)?.dataset.reportModeSection,
  ).toBe("moments");
  expect(document.activeElement).toBe(jump);
});

it("moves instantly under reduced motion and smoothly otherwise", async () => {
  const scroll = vi.fn();
  const previous = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollIntoView",
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: scroll,
  });
  const media = (reduce: boolean) =>
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: reduce && query.includes("reduce"),
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
  if (!window.matchMedia)
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: () => ({ matches: false }),
    });
  try {
    window.history.replaceState(null, "", `/?call=${call}`);
    await render(call);
    media(true);
    await jumpFromMoments();
    expect(scroll).toHaveBeenLastCalledWith(
      expect.objectContaining({ behavior: "auto" }),
    );
    await act(async () => buttonNamed("Back to Moments")!.click());
    await settle();
    vi.restoreAllMocks();
    media(false);
    await jumpFromMoments();
    expect(scroll).toHaveBeenLastCalledWith(
      expect.objectContaining({ behavior: "smooth" }),
    );
  } finally {
    if (previous)
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", previous);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

it("focuses a jump target even when it is a plain container", async () => {
  await act(async () =>
    root.render(
      <ReportModes
        boundCallId={call}
        panels={[
          {
            id: "overview",
            label: "Overview",
            content: <div data-review-point="14">Verdict</div>,
          },
          { id: "moments", label: "Moments", content: <JumpToPoint /> },
        ]}
      />,
    ),
  );
  await jumpFromMoments();
  const point = container.querySelector<HTMLElement>(
    '[data-review-point="14"]',
  );
  expect(point?.getAttribute("tabindex")).toBe("-1");
  expect(document.activeElement).toBe(point);
});

function desktopViewport(matches: boolean) {
  const previous = Object.getOwnPropertyDescriptor(window, "matchMedia");
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) =>
      ({
        matches: matches && query.includes("min-width"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  });
  return () => {
    if (previous) Object.defineProperty(window, "matchMedia", previous);
    else Reflect.deleteProperty(window, "matchMedia");
  };
}

it("opens desktop reports in Tabbed view unless the URL or reader chose", async () => {
  const restore = desktopViewport(true);
  try {
    window.history.replaceState(null, "", `/?call=${call}`);
    await render(call);
    expect(mode().dataset.view).toBe("tabs");
    // One navigation row: the section tabs and the view choice together.
    const row = container.querySelector('[role="tablist"]')!.parentElement!;
    expect(row.querySelector('[role="group"]')).not.toBeNull();
    // The selected tab names the section; its heading is kept, visually hidden.
    const heading = sections()
      .find((section) => !section.hidden)!
      .querySelector("h2")!;
    expect(heading.className).not.toBe("");

    // A reader's explicit choice wins over the viewport default.
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[role="group"] button')!
        .click(),
    );
    expect(mode().dataset.view).toBe("reading");
    expect(window.location.search).toContain("view=reading");
    expect(
      container.querySelectorAll("nav[aria-label='Report sections'] a"),
    ).toHaveLength(5);
  } finally {
    restore();
  }
});

it("keeps an explicit reading bookmark on a desktop viewport", async () => {
  const restore = desktopViewport(true);
  try {
    window.history.replaceState(null, "", `/?call=${call}&view=reading`);
    await render(call);
    expect(mode().dataset.view).toBe("reading");
    // Reading view has no second sidebar: section links share the one row.
    const links = container.querySelector("nav[aria-label='Report sections']")!;
    expect(links.parentElement?.querySelector('[role="group"]')).not.toBeNull();
    expect(sections().every((section) => !section.hidden)).toBe(true);
  } finally {
    restore();
  }
});

it("keeps view and section choices on a path-addressed report after remount", async () => {
  const restore = desktopViewport(true);
  try {
    const path = `/analysis/calls/${call}`;
    window.history.replaceState(null, "", path);
    await render(call);
    expect(mode().dataset.view).toBe("tabs");
    await act(async () => buttonNamed("Reading view")!.click());
    expect(mode().dataset.view).toBe("reading");
    expect(sections().every((section) => !section.hidden)).toBe(true);
    await act(async () => buttonNamed("Tabbed view")!.click());
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[role="tab"][aria-label="Moments"]')!
        .click(),
    );
    expect(window.location.pathname).toBe(path);
    expect(new URLSearchParams(window.location.search).has("call")).toBe(false);
    expect(mode().dataset.reportSection).toBe("moments");
    await act(async () => root.render(null));
    await render(call);
    expect(mode().dataset.view).toBe("tabs");
    expect(mode().dataset.reportSection).toBe("moments");
  } finally {
    restore();
  }
});

it("does not apply a query bookmark to a different path-addressed call", async () => {
  window.history.replaceState(
    null,
    "",
    `/analysis/calls/7b6443d3-9b2d-4f97-9e70-5e82e54f8738?call=${call}&view=tabs&section=skills`,
  );
  await render(call);
  expect(mode().dataset.reportSection).toBe("overview");
  expect(mode().dataset.view).toBe("reading");
});

it("stays in Reading view on a narrow viewport without a choice", async () => {
  const restore = desktopViewport(false);
  try {
    await render(call);
    expect(mode().dataset.view).toBe("reading");
  } finally {
    restore();
  }
});

it("measures overlapping shell chrome for sticky rows, jumps, and the Return pill", async () => {
  const previousWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
  const previousHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: 720,
  });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    value: 640,
  });
  const rect = (top: number, height: number) =>
    ({
      x: 0,
      y: top,
      top,
      right: 0,
      bottom: top + height,
      left: 0,
      width: 0,
      height,
      toJSON: () => ({}),
    }) as DOMRect;
  const previousRect = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "getBoundingClientRect",
  );
  Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true,
    value(this: HTMLElement) {
      if (this.hasAttribute("data-fixture-mobile-bar")) return rect(0, 56);
      if (this.hasAttribute("data-report-nav")) return rect(0, 115.4);
      if (this.getAttribute("aria-label") === "Call audio player")
        return rect(492, 64);
      return rect(0, 0);
    },
  });

  try {
    await act(async () =>
      root.render(
        <div data-lightbox-shell>
          <header data-fixture-mobile-bar style={{ position: "sticky" }} />
          <ReportModes panels={panels()} boundCallId={call} />
          <section
            aria-label="Call audio player"
            data-embedded="false"
            style={{ position: "fixed" }}
          />
        </div>,
      ),
    );

    expect(mode().style.getPropertyValue("--report-nav-sticky-top")).toBe(
      "56px",
    );
    expect(
      Number.parseFloat(
        mode().style.getPropertyValue("--report-scroll-target-offset"),
      ),
    ).toBeCloseTo(179.4);
    expect(mode().style.getPropertyValue("--report-return-bottom")).toBe(
      "160px",
    );
  } finally {
    if (previousWidth)
      Object.defineProperty(window, "innerWidth", previousWidth);
    else Reflect.deleteProperty(window, "innerWidth");
    if (previousHeight)
      Object.defineProperty(window, "innerHeight", previousHeight);
    else Reflect.deleteProperty(window, "innerHeight");
    if (previousRect)
      Object.defineProperty(
        HTMLElement.prototype,
        "getBoundingClientRect",
        previousRect,
      );
    else Reflect.deleteProperty(HTMLElement.prototype, "getBoundingClientRect");
  }
});

it("does not double-count the mobile bar when an inner scrollport begins below it", async () => {
  const previousWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
  const previousHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: 720,
  });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    value: 640,
  });
  const rect = (top: number, height: number) =>
    ({
      x: 0,
      y: top,
      top,
      right: 0,
      bottom: top + height,
      left: 0,
      width: 0,
      height,
      toJSON: () => ({}),
    }) as DOMRect;
  const previousRect = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "getBoundingClientRect",
  );
  Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true,
    value(this: HTMLElement) {
      if (this.hasAttribute("data-fixture-mobile-bar")) return rect(0, 56);
      if (this.hasAttribute("data-fixture-scrollport")) return rect(56, 500);
      if (this.hasAttribute("data-report-nav")) return rect(56, 90);
      if (this.getAttribute("aria-label") === "Call audio player")
        return rect(500, 64);
      return rect(0, 0);
    },
  });

  try {
    await act(async () =>
      root.render(
        <div data-lightbox-shell>
          <header data-fixture-mobile-bar style={{ position: "sticky" }} />
          <div
            data-fixture-scrollport
            style={{ height: 500, overflowY: "auto" }}
          >
            <ReportModes panels={panels()} boundCallId={call} />
          </div>
          <section
            aria-label="Call audio player"
            data-embedded="false"
            style={{ position: "fixed" }}
          />
        </div>,
      ),
    );

    expect(mode().style.getPropertyValue("--report-nav-sticky-top")).toBe(
      "0px",
    );
    expect(
      Number.parseFloat(
        mode().style.getPropertyValue("--report-scroll-target-offset"),
      ),
    ).toBe(98);
    expect(mode().style.getPropertyValue("--report-return-bottom")).toBe(
      "152px",
    );
  } finally {
    if (previousWidth)
      Object.defineProperty(window, "innerWidth", previousWidth);
    else Reflect.deleteProperty(window, "innerWidth");
    if (previousHeight)
      Object.defineProperty(window, "innerHeight", previousHeight);
    else Reflect.deleteProperty(window, "innerHeight");
    if (previousRect)
      Object.defineProperty(
        HTMLElement.prototype,
        "getBoundingClientRect",
        previousRect,
      );
    else Reflect.deleteProperty(HTMLElement.prototype, "getBoundingClientRect");
  }
});

it("preserves mounted section state while tabs show only one report section", async () => {
  await render(call);
  const note = container.querySelector<HTMLInputElement>(
    'input[aria-label="Moment note"]',
  )!;
  note.value = "keep this";

  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[aria-pressed="false"]')!
      .click(),
  );
  expect(sections().filter((section) => !section.hidden)).toHaveLength(1);
  expect(note.isConnected).toBe(true);
  expect(note.value).toBe("keep this");
});

it("keeps a bookmarked tab when its already-selected view is clicked again", async () => {
  const query = `?call=${call}&view=tabs&section=transcript`;
  window.history.replaceState(null, "", `/${query}`);
  await render(call);
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[aria-pressed="true"]')!
      .click(),
  );
  expect(mode().dataset.reportSection).toBe("transcript");
  expect(window.location.search).toBe(query);
});

it("supports arrow, Home and End navigation across all six report tabs", async () => {
  await render(call);
  const viewButtons = container.querySelectorAll<HTMLButtonElement>(
    '[role="group"] button',
  );
  await act(async () => viewButtons[1].click());
  const tabs = [
    ...container.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
  ];
  tabs[0].focus();
  await act(async () =>
    tabs[0].dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "End",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(mode().dataset.reportSection).toBe("transcript");
  expect(document.activeElement).toBe(tabs[5]);
  await act(async () =>
    tabs[5].dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(mode().dataset.reportSection).toBe("next-call-plan");
  expect(document.activeElement).toBe(tabs[4]);
  await act(async () =>
    tabs[4].dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Home",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(mode().dataset.reportSection).toBe("overview");
  expect(document.activeElement).toBe(tabs[0]);
});

it("tracks the section in view and marks its navigation link", async () => {
  await render();
  const positions = [-500, -300, 90, 600, 900, 1100];
  sections().forEach((section, index) => {
    vi.spyOn(
      section.querySelector("h2")!,
      "getBoundingClientRect",
    ).mockReturnValue({ top: positions[index], height: 24 } as DOMRect);
  });
  await act(async () => document.dispatchEvent(new Event("scroll")));
  expect(mode().dataset.reportSection).toBe("moments");
  expect(
    container
      .querySelector('a[aria-label="Moments"]')
      ?.getAttribute("aria-current"),
  ).toBe("location");
});

it("preserves the section in view when switching from Reading to Tabs", async () => {
  await render(call);
  const positions = [-500, -300, -100, -80, 90, 900];
  sections().forEach((section, index) => {
    vi.spyOn(
      section.querySelector("h2")!,
      "getBoundingClientRect",
    ).mockReturnValue({ top: positions[index], height: 24 } as DOMRect);
  });
  await act(async () => document.dispatchEvent(new Event("scroll")));
  expect(mode().dataset.reportSection).toBe("next-call-plan");

  const tabsButton = container.querySelector<HTMLButtonElement>(
    '[role="group"] button[aria-pressed="false"]',
  )!;
  await act(async () => tabsButton.click());

  expect(mode().dataset.view).toBe("tabs");
  expect(mode().dataset.reportSection).toBe("next-call-plan");
  expect(window.location.search).toContain("section=next-call-plan");
  expect(
    sections()
      .filter((section) => !section.hidden)
      .map((section) => section.id),
  ).toEqual([expect.stringContaining("section-next-call-plan")]);
});

it("reads a tab bookmark only for its bound call", async () => {
  window.history.replaceState(
    null,
    "",
    `/?call=${call}&view=tabs&section=skills`,
  );
  await render(call);
  expect(mode().dataset.view).toBe("tabs");
  expect(mode().dataset.reportSection).toBe("skills");
  expect(sections().filter((section) => !section.hidden)).toHaveLength(1);
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        '[role="tab"][aria-label="Transcript"]',
      )!
      .click(),
  );
  expect(window.location.search).toContain("section=transcript");
  expect(window.location.search).toContain("view=tabs");
});

it("ignores a bookmark URL bound to another call", async () => {
  window.history.replaceState(
    null,
    "",
    "/?call=7b6443d3-9b2d-4f97-9e70-5e82e54f8738&section=moments",
  );
  await render(call);
  expect(mode().dataset.reportSection).toBe("overview");
  expect(sections().every((section) => !section.hidden)).toBe(true);
});

it("opens a direct section bookmark at its section", async () => {
  const scroll = vi.fn();
  const previous = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollIntoView",
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: scroll,
  });
  try {
    window.history.replaceState(null, "", `/?call=${call}&section=skills`);
    await render(call);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(mode().dataset.reportSection).toBe("skills");
    expect(scroll).toHaveBeenCalledOnce();
  } finally {
    if (previous)
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", previous);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

/** Replaces one prototype method for a test and returns its restore. */
function replacePrototype(
  key: "scrollIntoView" | "getBoundingClientRect",
  value: unknown,
) {
  const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, key);
  Object.defineProperty(HTMLElement.prototype, key, {
    configurable: true,
    value,
  });
  return () => {
    if (previous) Object.defineProperty(HTMLElement.prototype, key, previous);
    else Reflect.deleteProperty(HTMLElement.prototype, key);
  };
}

it("settles a stale first jump after a view change below the sticky navigation", async () => {
  // Production geometry at 720x640: the report scroller starts below the
  // 56px mobile bar with 12px top padding; the wrapped nav row is 93.8px.
  const verdictContentTop = 5000;
  let scrollTop = 0;
  const rect = (top: number, height: number) =>
    ({
      x: 0,
      y: top,
      top,
      right: 320,
      bottom: top + height,
      left: 0,
      width: 320,
      height,
      toJSON: () => ({}),
    }) as DOMRect;
  const scroll = vi.fn(function (this: HTMLElement) {
    // The browser's scroll resolves its end point once; content first laid
    // out during the motion leaves the verdict under the sticky navigation.
    if (this.dataset.reviewPoint === "14")
      scrollTop = verdictContentTop - (56 + 57.075);
  });
  const restoreScroll = replacePrototype("scrollIntoView", scroll);
  const restoreRect = replacePrototype(
    "getBoundingClientRect",
    function (this: HTMLElement) {
      if (this.hasAttribute("data-fixture-scrollport")) return rect(56, 508);
      if (this.hasAttribute("data-report-nav")) return rect(68, 93.8);
      if (this.dataset.reviewPoint === "14")
        return rect(verdictContentTop - scrollTop, 200);
      return rect(0, 0);
    },
  );
  try {
    window.history.replaceState(null, "", `/?call=${call}`);
    await act(async () =>
      root.render(
        <div
          data-fixture-scrollport
          style={{ height: 508, overflowY: "auto", paddingTop: "12px" }}
        >
          <ReportModes panels={panels()} boundCallId={call} />
        </div>,
      ),
    );
    const scroller = container.querySelector<HTMLElement>(
      "[data-fixture-scrollport]",
    )!;
    Object.defineProperties(scroller, {
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = value;
        },
      },
      scrollHeight: { configurable: true, value: 20_000 },
      clientHeight: { configurable: true, value: 508 },
      scrollTo: {
        configurable: true,
        value: ({ top }: ScrollToOptions) => {
          scrollTop = top ?? scrollTop;
        },
      },
    });

    buttonNamed("Focus point 14")!.focus();
    await act(async () => buttonNamed("Focus point 14")!.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 250)));

    const point = container.querySelector<HTMLElement>(
      '[data-review-point="14"]',
    )!;
    const navBottom = 68 + 93.8;
    // Offset = scroller padding + nav height + 8px, from the scrollport edge.
    expect(
      Number.parseFloat(
        mode().style.getPropertyValue("--report-scroll-target-offset"),
      ),
    ).toBeCloseTo(113.8);
    expect(point.getBoundingClientRect().top).toBeGreaterThan(navBottom);
    expect(point.getBoundingClientRect().top).toBeCloseTo(56 + 113.8);
    // One motion plus one instant correction of the real scroller only.
    expect(scroll).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(point);
  } finally {
    restoreScroll();
    restoreRect();
  }
});

it("restores a Back origin with a section without a competing section scroll", async () => {
  const scroll = vi.fn();
  const restoreScroll = replacePrototype("scrollIntoView", scroll);
  try {
    const origin = `?call=${call}&view=reading&section=moments`;
    window.history.replaceState(null, "", `/${origin}`);
    await render(call);
    await settle();
    const jump = await jumpFromMoments();
    scroll.mockClear();

    await act(async () => window.history.back());
    await settle();
    expect(window.location.search).toBe(origin);
    // Only the originating control is brought back; the restored URL's own
    // section bookmark does not start a second, competing scroll.
    expect(scroll.mock.contexts).toEqual([jump]);
    expect(document.activeElement).toBe(jump);
  } finally {
    restoreScroll();
  }
});

it("browser Back cancels an unfinished reading-section jump without a return point", async () => {
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation(
    (callback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    },
  );
  vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation((frame) => {
    frames.delete(frame);
  });
  const tick = async () => {
    const pending = [...frames.values()];
    frames.clear();
    await act(async () => pending.forEach((callback) => callback(0)));
  };
  let scrollTop = 0;
  const restoreScroll = replacePrototype(
    "scrollIntoView",
    function (this: HTMLElement) {
      scrollTop = this.id.endsWith("heading-moments") ? 500 : 0;
    },
  );
  const restoreRect = replacePrototype(
    "getBoundingClientRect",
    function (this: HTMLElement) {
      const top = this.id.endsWith("heading-moments") ? 2000 - scrollTop : 0;
      return { top, bottom: top + 100, width: 320, height: 100 } as DOMRect;
    },
  );
  try {
    const origin = `?call=${call}&view=reading&section=overview`;
    window.history.replaceState(null, "", `/${origin}`);
    await act(async () =>
      root.render(
        <div data-fixture-scrollport style={{ overflowY: "auto" }}>
          <ReportModes panels={panels()} boundCallId={call} />
        </div>,
      ),
    );
    const scroller = container.querySelector<HTMLElement>(
      "[data-fixture-scrollport]",
    )!;
    const correction = vi.fn(({ top }: ScrollToOptions) => {
      scrollTop = top ?? scrollTop;
    });
    Object.defineProperties(scroller, {
      scrollTop: { configurable: true, get: () => scrollTop },
      scrollHeight: { configurable: true, value: 4000 },
      clientHeight: { configurable: true, value: 500 },
      scrollTo: { configurable: true, value: correction },
    });
    await tick();
    const link = container.querySelector<HTMLAnchorElement>(
      'nav a[aria-label="Moments"]',
    )!;
    await act(async () => link.click());
    await tick();
    expect(scrollTop).toBe(500);
    expect(container.querySelector("[data-report-return]")).toBeNull();
    // Browser chrome does not send pointer/key events to cancel the page's motion.
    await act(async () => window.history.back());
    await settle();
    for (let index = 0; index < 12; index += 1) await tick();
    expect(window.location.search).toBe(origin);
    expect(scrollTop).toBe(0);
    expect(correction).not.toHaveBeenCalled();
  } finally {
    restoreScroll();
    restoreRect();
  }
});

it("switches to Document view and preserves the reader's place", async () => {
  window.history.replaceState(null, "", `/?call=${call}&section=moments`);
  await render(call);

  // Initial state in Reading view
  expect(mode().dataset.view).toBe("reading");
  expect(mode().dataset.reportSection).toBe("moments");

  // Click Document view button
  const docButton = container.querySelector<HTMLButtonElement>(
    'button[title="Document view"]',
  )!;
  expect(docButton).not.toBeNull();
  await act(async () => docButton.click());

  // Mode and URL updated to Document view
  expect(mode().dataset.view).toBe("document");
  expect(window.location.search).toContain("view=document");
  expect(window.location.search).toContain("section=moments");
  expect(mode().dataset.reportSection).toBe("moments");

  // Document mode delegates to the generated-file preview, without Reading content.
  expect(container.querySelector("[data-document-export]")).not.toBeNull();
  expect(
    sections().map((section) => section.dataset.reportModeSection),
  ).toEqual(DOCUMENT_CHAPTERS.map((chapter) => chapter.id));
  expect(container.textContent).toContain("Download .docx");
  expect(
    container.querySelector("[data-document-export]")?.textContent,
  ).not.toContain("Summary point");
  expect(container.querySelector("[data-document-page]")).toBeNull();

  // Switch back to Tabbed view preserves place
  const tabButton = container.querySelector<HTMLButtonElement>(
    'button[title="Tabbed view"]',
  )!;
  await act(async () => tabButton.click());
  expect(mode().dataset.view).toBe("tabs");
  expect(mode().dataset.reportSection).toBe("moments");
  expect(window.location.search).toContain("view=tabs");
});

it("keeps an earlier saved text size without showing a size control", async () => {
  localStorage.setItem("ac:report-text-size", "112.5");
  await render(call);
  expect(mode().dataset.textSize).toBe("112.5");
  expect(container.querySelector('[aria-label^="Text size"]')).toBeNull();
  localStorage.removeItem("ac:report-text-size");
});

it("opens every top-level section as a chapter in Reading mode", async () => {
  await render();
  expect(mode().dataset.view).toBe("reading");

  const openers = container.querySelectorAll("[class*='chapterOpener']");
  expect(openers).toHaveLength(5);

  const numbers = container.querySelectorAll("[class*='chapterNumber']");
  expect(numbers[0].textContent).toBe("1.");
  expect(numbers[1].textContent).toBe("2.");
  expect(numbers[4].textContent).toBe("5.");

  const titles = container.querySelectorAll("[class*='chapterTitle']");
  expect(titles[0].textContent).toBe("Overview");
  expect(titles[1].textContent).toBe("Prospect");

  const rules = container.querySelectorAll("[class*='chapterRule']");
  expect(rules).toHaveLength(5);

  const summaries = container.querySelectorAll("[class*='chapterSummary']");
  expect(summaries).toHaveLength(5);
  expect(summaries[0].textContent).not.toBe("");
  expect(summaries[1].textContent).toBe("Prospect report section.");
  expect(container.textContent).not.toMatch(
    /buyer readiness|stakeholder dynamics/,
  );
});

it("hydrates a returning viewer's saved text size without retaining default attributes", async () => {
  localStorage.setItem("ac:report-text-size", "125");
  const element = <ReportModes panels={panels()} />;
  const html = renderToString(element);
  expect(html).toContain('data-text-size="100"');
  await act(async () => root.unmount());
  container.innerHTML = html;
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  await act(async () => {
    root = hydrateRoot(container, element);
  });
  expect(mode().dataset.textSize).toBe("125");
  expect(consoleError.mock.calls.flat().join(" ")).not.toMatch(
    /hydrat|didn't match/i,
  );
});

it("preserves the current Reading section when moving through Document and Sections", async () => {
  await render(call);
  const moments = container.querySelector<HTMLElement>(
    '[data-report-mode-section="moments"] h2',
  )!;
  vi.spyOn(moments, "getBoundingClientRect").mockReturnValue({
    top: 100,
    height: 30,
  } as DOMRect);
  await act(async () => document.dispatchEvent(new Event("scroll")));
  expect(mode().dataset.reportSection).toBe("moments");
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[title="Document view"]')!
      .click(),
  );
  expect(window.location.search).toContain("section=moments");
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[title="Reading view"]')!
      .click(),
  );
  expect(mode().dataset.reportSection).toBe("moments");
});

// A section shared by Sections and Document keeps its place across the switch.
it.each(["document"])(
  "positions the selected Moments heading after rendering %s from Sections",
  async (nextView) => {
    window.history.replaceState(
      null,
      "",
      `/?call=${call}&view=tabs&section=moments`,
    );
    const destinations: HTMLElement[] = [];
    const restore = replacePrototype(
      "scrollIntoView",
      function (this: HTMLElement) {
        destinations.push(this);
      },
    );
    try {
      await render(call);
      await settle();
      destinations.length = 0;
      await act(async () =>
        container
          .querySelector<HTMLButtonElement>(
            `[title="${nextView === "document" ? "Document" : "Reading"} view"]`,
          )!
          .click(),
      );
      await settle();
      const heading = container.querySelector<HTMLElement>(
        '[data-document-export] [data-report-mode-section="moments"] h2',
      )!;
      expect(mode().dataset.view).toBe(nextView);
      expect(destinations).toEqual([heading]);
      expect(heading.isConnected).toBe(true);
      expect(document.activeElement).toBe(heading);
    } finally {
      restore();
    }
  },
);

it("tracks the chapter positioned below tall sticky chrome", async () => {
  await render(call);
  mode().style.setProperty("--report-scroll-target-offset", "220px");
  const heading = container.querySelector<HTMLElement>(
    '[data-report-mode-section="moments"] h2',
  )!;
  vi.spyOn(heading, "getBoundingClientRect").mockReturnValue({
    top: 220,
    height: 30,
  } as DOMRect);
  await act(async () => document.dispatchEvent(new Event("scroll")));
  expect(mode().dataset.reportSection).toBe("moments");
});

it("replaces the bookmark when toggling views from a scrolled chapter", async () => {
  window.history.replaceState(
    null,
    "",
    `/?call=${call}&view=reading&section=overview`,
  );
  await render(call);
  await settle();
  const heading = container.querySelector<HTMLElement>(
    '[data-report-mode-section="moments"] h2',
  )!;
  vi.spyOn(heading, "getBoundingClientRect").mockReturnValue({
    top: 100,
    height: 30,
  } as DOMRect);
  await act(async () => document.dispatchEvent(new Event("scroll")));
  const push = vi.spyOn(window.history, "pushState");
  const replace = vi.spyOn(window.history, "replaceState");
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[title="Document view"]')!
      .click(),
  );
  await settle();
  expect(mode().dataset.reportSection).toBe("moments");
  expect(window.location.search).toContain("view=document&section=moments");
  expect(push).not.toHaveBeenCalled();
  expect(replace).toHaveBeenCalledOnce();
});

it("passes supplied report metadata to the generated-file preview", async () => {
  window.history.replaceState(null, "", `/?call=${call}&view=document&print=1`);
  await act(async () =>
    root.render(
      <ReportModes
        panels={panels()}
        boundCallId={call}
        documentData={{
          report: legacyReport,
          title: "Bound call",
          analysisBasis: { transcriptRevision: "fixture-r2" },
        }}
      />,
    ),
  );
  expect(mode().dataset.view).toBe("document");
  expect(mode().dataset.reportPrint).toBe("true");
  const documentView = container.querySelector<HTMLElement>(
    "[data-document-export]",
  )!;
  expect(documentView.dataset.title).toBe("Bound call");
  expect(documentView.dataset.revision).toBe("fixture-r2");
  expect(container.querySelector("[class*='docTitle']")).toBeNull();
});

it("does not inject document metadata into HTML or CSS", async () => {
  window.history.replaceState(null, "", `/?call=${call}&view=document`);
  await act(async () =>
    root.render(
      <ReportModes
        panels={panels()}
        boundCallId={call}
        documentData={{
          report: legacyReport,
          title: 'Seller "</style><script>example</script>',
        }}
      />,
    ),
  );
  expect(container.querySelector("script")).toBeNull();
  expect(container.querySelector("style")).toBeNull();
});

it("marks the portaled shell toolbar hidden for the print renderer", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  const shell = document.createElement("div");
  shell.setAttribute("data-lightbox-shell", "");
  const slot = document.createElement("div");
  slot.setAttribute("data-shell-toolbar", "");
  document.body.append(shell);
  shell.append(slot, container);
  try {
    window.history.replaceState(
      null,
      "",
      `/?call=${call}&view=document&print=1`,
    );
    await render(call);
    expect(
      slot.querySelector(
        '[data-placement="toolbar"][data-report-print="true"]',
      ),
    ).not.toBeNull();
    expect(container.querySelector('[data-placement="toolbar"]')).toBeNull();
  } finally {
    document.body.append(container);
    shell.remove();
  }
});

it("keeps the same mounted panel state across all three report views", async () => {
  await render(call);
  const note = container.querySelector<HTMLInputElement>(
    'input[aria-label="Moment note"]',
  )!;
  note.value = "unsaved fictional note";
  const point = container.querySelector('[data-review-point="14"]');
  for (const title of [
    "Document view",
    "Tabbed view",
    "Reading view",
    "Document view",
    "Reading view",
  ]) {
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(`button[title="${title}"]`)!
        .click(),
    );
    expect(container.querySelector('input[aria-label="Moment note"]')).toBe(
      note,
    );
    expect(note.value).toBe("unsaved fictional note");
    expect(container.querySelector('[data-review-point="14"]')).toBe(point);
  }
});

it("opens on the three-part Report with only Report and Coaching (the old views are gone)", async () => {
  window.history.replaceState(null, "", `/?call=${call}`);
  await act(async () =>
    root.render(
      <ReportModes
        panels={panels()}
        boundCallId={call}
        documentData={{ report: syntheticReport }}
      />,
    ),
  );
  expect(mode().dataset.view).toBe("story");
  expect(
    [...container.querySelectorAll("[data-report-mode-section]")].map((e) =>
      e.getAttribute("data-report-mode-section"),
    ),
  ).toEqual(["overview", "analysis", "outcome"]);
  expect(
    [...container.querySelectorAll("h2")].map((h) => h.textContent),
  ).toEqual([
    "1. Overview & Score",
    "2. AI Coaching Score",
    "3. Final Call Outcome",
  ]);
  // No score is made up in the browser, and the old 27 pointers never stand in
  // for the 18 skills (owner, 14 Dec 2026): the top and the part wait for the
  // Brain 4.0 read, with no "–/100" ring and no "Scoring…".
  expect(container.textContent).not.toContain("Not scored yet");
  expect(container.textContent).not.toContain("/100");
  expect(container.textContent).not.toContain("Scoring");
  expect(
    container.querySelector('[data-xray-coach-score="pending"]')?.textContent,
  ).toContain("Rating…");
  expect(container.querySelectorAll("[data-pointer]")).toHaveLength(0);
  expect(container.textContent).toContain("Rating this call’s 18 sales skills");
  expect(container.textContent).not.toContain("Summary point");
  expect(
    [
      ...container.querySelectorAll("[data-report-nav] [role=group] button"),
    ].map((b) => b.textContent),
  ).toEqual(["Report", "Coaching"]);
  // No text-size control: browser zoom does that job.
  expect(container.querySelector('[aria-label^="Text size"]')).toBeNull();
  // 16 Oct owner: the old Details (tabs) and Document views are not offered.
  expect(container.querySelector('button[title="Details view"]')).toBeNull();
  expect(container.querySelector('[role="tab"]')).toBeNull();
  expect(container.textContent).not.toContain("All analysis details");
});

it("opens the new Report for old saved or linked views and remembers Coaching per person", async () => {
  const person = (id: string): WorkspaceAccessValue => ({
    status: "ready",
    authenticated: true,
    context: { personId: id, tenantId: "tenant-one", sessionId: "session" },
    retry: () => {},
  });
  const show = async (id: string, key: string) =>
    act(async () =>
      root.render(
        <WorkspaceAccessContext.Provider value={person(id)}>
          <ReportModes
            key={key}
            panels={panels()}
            boundCallId={call}
            documentData={{ report: syntheticReport }}
          />
        </WorkspaceAccessContext.Provider>,
      ),
    );
  // A view saved before 16 Oct (Details) opens the new Report now.
  localStorage.setItem("ac:report-view2:tenant-one:first", "tabs");
  window.history.replaceState(null, "", `/?call=${call}`);
  await show("first", "first");
  expect(mode().dataset.view).toBe("story");
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[title="Coaching view"]')!
      .click(),
  );
  expect(localStorage.getItem("ac:report-view2:tenant-one:first")).toBe(
    "coaching",
  );
  window.history.replaceState(null, "", `/?call=${call}`);
  await show("first", "reopened");
  expect(mode().dataset.view).toBe("coaching");
  await show("second", "second");
  expect(mode().dataset.view).toBe("story");
  // Only an explicit link (print and Word use one) still opens the document.
  window.history.replaceState(null, "", `/?call=${call}&view=document&print=1`);
  await show("second", "print");
  expect(mode().dataset.view).toBe("document");
  localStorage.removeItem("ac:report-view2:tenant-one:first");
});
