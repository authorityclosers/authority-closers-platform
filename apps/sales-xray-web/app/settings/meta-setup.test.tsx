// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { AppHealth, MetaPage } from "./connected-apps-client";

const reads = vi.hoisted(() => ({
  pages: [] as MetaPage[],
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));
vi.mock("../notice-center", () => ({ notify: () => undefined }));
vi.mock("./connected-apps-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./connected-apps-client")>()),
  readMetaPages: async () => reads.pages,
}));

import { MetaSetup, runWords } from "./meta-setup";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  reads.pages = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

// Owner's dev reports #2 and #3 (26 Oct 2026): older leads come in from the
// Connections sheet, never held up by the test lead, and say what was found.
it("says what a run of older leads found, not only what was new", () => {
  expect(runWords(null)).toBeNull();
  expect(runWords({ state: "running", seen: 40, created: 2, here: 38 })).toBe(
    "Bringing in older leads… 40 leads read: 2 new, 38 already in your leads so far",
  );
  expect(runWords({ state: "done", seen: 102, created: 2, here: 100 })).toBe(
    "Older leads, last 90 days: 102 leads read: 2 new, 100 already in your leads",
  );
  expect(runWords({ state: "done", seen: 0, created: 0, here: 0 })).toBe(
    "Older leads: Meta has none from the last 90 days",
  );
  expect(runWords({ state: "blocked", seen: 0, created: 0, here: 0 })).toBe(
    "Older leads stopped: see the Page's problem",
  );
});

const APP: AppHealth = {
  app: "meta_leads",
  name: "Facebook & Instagram lead ads",
  state: "ready",
  words: "1 Page connected.",
  configured: true,
  connect: { method: "GET", path: "/v1/lead-desk/meta/connect" },
  connections: [
    {
      id: "101",
      label: "Fictional Homes",
      detail: null,
      state: "ready",
      words: null,
      disconnect: null,
      fix: null,
    },
  ],
  lastEvent: null,
  lastError: null,
  nextPullAt: null,
  lastDeliveryAt: null,
  page: null,
  tests: [],
  blockers: [],
};

const page = (
  pageId: string,
  name: string,
  more: Partial<MetaPage> = {},
): MetaPage => ({
  pageId,
  name,
  active: true,
  received: 0,
  lastPulledAt: null,
  forms: "all",
  formsCovered: [],
  problem: null,
  ...more,
});

async function draw(app: AppHealth = APP) {
  await act(async () =>
    root.render(
      <MetaSetup
        app={app}
        passed={false}
        test={<p data-testid="test-lead" />}
        onConnect={() => undefined}
        onChanged={() => undefined}
      />,
    ),
  );
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}

// Owner bug #254 (10 Dec 2026): "Remove this no need now", and only this
// workspace's Pages that are on, not 6 Pages from other businesses.
it("has no Meta approval box, even if an older server still sends one", async () => {
  reads.pages = [page("101", "Fictional Homes")];
  await draw({
    ...APP,
    review: { state: "approved", since: "2026-11-02", worksNow: "Approved." },
  } as AppHealth);
  expect(host.querySelector('[aria-label="Meta approval"]')).toBeNull();
  expect(host.textContent).not.toContain("Approved by Meta");
  expect(host.textContent).not.toContain("Waiting for Meta");
});

it("counts only the Pages that are on here in step 1 and step 2", async () => {
  reads.pages = [
    page("101", "Fictional Homes"),
    page("102", "Other Business Page", { active: false }),
    page("103", "Another Business Page", { active: false }),
    page("104", "Removed Page", { active: false, removed: true }),
    page("105", "Fictional Homes Pune", { removed: true }),
  ];
  await draw();
  const steps = [...host.querySelectorAll("ol > li")];
  expect(steps[0].textContent).toContain(
    "1 Page on in this workspace. Add more the same way.",
  );
  expect(steps[0].getAttribute("data-state")).toBe("done");
  expect(steps[1].textContent).toContain("1 Page bringing leads");
  expect(host.querySelector('[data-testid="test-lead"]')).not.toBeNull();
});

it("says Facebook is connected when no Page is on yet", async () => {
  reads.pages = [page("102", "Other Business Page", { active: false })];
  await draw({ ...APP, connections: [] });
  const steps = [...host.querySelectorAll("ol > li")];
  expect(steps[0].getAttribute("data-state")).toBe("done");
  expect(steps[0].textContent).toContain("Facebook is connected");
  expect(steps[1].getAttribute("data-state")).toBe("now");
  expect(host.querySelector('[data-testid="test-lead"]')).toBeNull();
});
