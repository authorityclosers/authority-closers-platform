import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { PageHeader } from "../ui/kit";
import { DeskBack, DeskName, PhoneLead } from "./phone-lead";
import { usePhoneHead } from "./phone-head";
import { resetStepsForTests } from "./step-back";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const router = { replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() };
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  resetStepsForTests();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

const lead = (
  path: string,
  page: ReactNode = null,
  more: Partial<ComponentProps<typeof PhoneLead>> = {},
) => (
  <AppRouterContext value={router as never}>
    <PathnameContext value={path}>
      <PhoneLead path={path} settled title="From the shell" {...more}>
        <b>Workspace</b>
      </PhoneLead>
      {page}
    </PathnameContext>
  </AppRouterContext>
);
const show = (node: ReactNode) => act(async () => root.render(node));
const name = () => host.querySelector("[data-phone-title]")?.textContent;
const back = () =>
  host.querySelector<HTMLAnchorElement>("[data-phone-head] a[data-phone-back]");
const tap = () =>
  act(async () => {
    back()?.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
    );
  });

it("keeps the workspace on a tab", async () => {
  await show(lead("/leads"));
  expect(host.textContent).toBe("Workspace");
  expect(back()).toBeNull();
});

it("shows Back and the name on every other page, from the server's first paint", () => {
  host.innerHTML = renderToStaticMarkup(lead("/leads/notes"));
  expect(name()).toBe("Notes");
  expect(back()?.getAttribute("href")).toBe("/leads");
  expect(host.textContent).not.toContain("Workspace");
  // A page whose name the shell knows better (an upload's step).
  host.innerHTML = renderToStaticMarkup(lead("/analysis/new"));
  expect(name()).toBe("From the shell");
});

it("slides a name that is longer than the bar's room, and leaves one that fits alone", async () => {
  const wide = vi
    .spyOn(HTMLElement.prototype, "scrollWidth", "get")
    .mockReturnValue(260);
  const room = vi
    .spyOn(HTMLElement.prototype, "clientWidth", "get")
    .mockReturnValue(172);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const bar = () => host.querySelector<HTMLElement>("[data-phone-title]")!;
  try {
    await show(
      lead("/leads/shelf", <PageHeader title="Venkatasubramanian Fictional" />),
    );
    expect(name()).toBe("Venkatasubramanian Fictional");
    expect(bar().dataset.sliding).toBe("");
    expect(bar().style.getPropertyValue("--slide-by")).toBe("-92px");
    wide.mockReturnValue(120);
    await show(lead("/leads/shelf", <PageHeader title="Bin" />));
    expect(name()).toBe("Bin");
    expect(bar().dataset.sliding).toBeUndefined();
  } finally {
    wide.mockRestore();
    room.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("keeps a name only 5 px too long sliding when its room is measured again", async () => {
  const wide = vi
    .spyOn(HTMLElement.prototype, "scrollWidth", "get")
    .mockReturnValue(177);
  // The sliding mark pads the bar by 4 px, which clientWidth counts.
  const room = vi
    .spyOn(HTMLElement.prototype, "clientWidth", "get")
    .mockImplementation(function (this: HTMLElement) {
      return this.dataset.sliding === undefined ? 172 : 176;
    });
  const sheet = document.createElement("style");
  sheet.textContent = "[data-sliding] { padding-left: 4px; }";
  document.head.append(sheet);
  let again = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(measure: () => void) {
        again = measure;
      }
      observe() {}
      disconnect() {}
    },
  );
  const bar = () => host.querySelector<HTMLElement>("[data-phone-title]")!;
  try {
    await show(lead("/leads/shelf", <PageHeader title="Asha Fictional" />));
    for (let round = 0; round < 3; round += 1) {
      expect(bar().dataset.sliding).toBe("");
      expect(bar().style.getPropertyValue("--slide-by")).toBe("-9px");
      again();
    }
    // One that fits loses the mark and stays without it.
    wide.mockReturnValue(172);
    again();
    expect(bar().dataset.sliding).toBeUndefined();
    again();
    expect(bar().dataset.sliding).toBeUndefined();
  } finally {
    wide.mockRestore();
    room.mockRestore();
    sheet.remove();
    vi.unstubAllGlobals();
  }
});

it("takes the page's own closer name and lets it go with the page", async () => {
  await show(
    lead(
      "/leads/shelf",
      <PageHeader title="Bin" back={{ href: "/leads", label: "Leads" }} />,
    ),
  );
  expect(name()).toBe("Bin");
  // While a tapped place's outline stands in, the page before it is silent.
  await show(
    lead("/leads/notes", <PageHeader title="Bin" />, { settled: false }),
  );
  expect(name()).toBe("Notes");
  await show(lead("/leads/shelf"));
  expect(name()).toBe("Archived");
});

it("goes up from a page opened by itself, once and in its place", async () => {
  await show(lead("/organisation/insights"));
  await tap();
  expect(router.replace.mock.calls).toEqual([["/reports"]]);
  expect(router.push).not.toHaveBeenCalled();
});

function View({ onBack }: { onBack: () => void }) {
  usePhoneHead({ title: "Tasks", onBack });
  return null;
}

it("gives a view inside a tab the bar, with the view's own Back", async () => {
  const onBack = vi.fn();
  await show(lead("/leads", <View onBack={onBack} />));
  expect(name()).toBe("Tasks");
  await tap();
  expect(onBack).toHaveBeenCalledOnce();
  expect(router.replace).not.toHaveBeenCalled();
  await show(lead("/leads"));
  expect(host.textContent).toBe("Workspace");
});

const desk = (path: string, page: ReactNode = null, settled = true) => (
  <AppRouterContext value={router as never}>
    <PathnameContext value={path}>
      <header>
        <DeskBack path={path} settled={settled} />
        <b>
          <DeskName path={path} settled={settled} title="Leads" />
        </b>
      </header>
      {page}
    </PathnameContext>
  </AppRouterContext>
);
const deskName = () => host.querySelector("header b")?.textContent;
const deskBack = () => host.querySelector<HTMLAnchorElement>("header a");

// 22 Dec 2026: on a computer the bar said Leads over "‹ Leads" over Notes.
it("names the page once in a computer's bar, with Back before it one step down", async () => {
  const notes = (
    <PageHeader title="Notes" back={{ href: "/leads", label: "Leads" }} />
  );
  await show(desk("/leads/notes", notes));
  expect(deskName()).toBe("Notes");
  expect(deskBack()?.getAttribute("href")).toBe("/leads");
  expect(deskBack()?.textContent).toBe("Back to Leads");
  // The page keeps its one heading, and draws neither again.
  expect(host.querySelectorAll("h1")).toHaveLength(1);
  expect(host.querySelectorAll("a")).toHaveLength(1);
  // From the tap on, before the page has arrived.
  await show(desk("/leads/notes", null, false));
  expect(deskName()).toBe("Notes");
  expect(deskBack()?.getAttribute("href")).toBe("/leads");
});

it("shows no Back on a computer for a place its side list has", async () => {
  await show(desk("/reports", <PageHeader title="Results" />));
  expect(deskName()).toBe("Results");
  expect(deskBack()).toBeNull();
  await show(desk("/leads"));
  expect(deskName()).toBe("Leads");
  expect(deskBack()).toBeNull();
});

it("leaves a view inside a tab to its page on a computer", async () => {
  await show(desk("/leads", <View onBack={() => undefined} />));
  expect(deskName()).toBe("Leads");
  expect(deskBack()).toBeNull();
});

// Tasks opened with the workspace in a phone's bar and "Leads" in a computer's,
// and both changed when it came (23 Dec 2026).
it("gives a view inside a tab its name and Back while it is on its way", () => {
  host.innerHTML = renderToStaticMarkup(
    lead("/leads", null, { title: "Tasks", up: "/leads", settled: false }),
  );
  expect(name()).toBe("Tasks");
  expect(back()?.getAttribute("href")).toBe("/leads");
  expect(host.textContent).not.toContain("Workspace");
  host.innerHTML = renderToStaticMarkup(
    <AppRouterContext value={router as never}>
      <PathnameContext value="/leads">
        <DeskBack path="/leads" settled={false} up="/leads" />
        <DeskName path="/leads" settled={false} title="Tasks" />
      </PathnameContext>
    </AppRouterContext>,
  );
  expect(host.querySelector("a[data-phone-back]")?.getAttribute("href")).toBe(
    "/leads",
  );
  expect(host.textContent).toContain("Tasks");
});
