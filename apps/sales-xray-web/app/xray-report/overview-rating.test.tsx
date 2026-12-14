import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { ReportLookContext, VERSION_1_LOOK } from "../report-settings";
import { exampleView } from "./example";
import type { XrayView } from "./model";
import { OverviewScore } from "./overview";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

/** A real call (not the example) whose score has not landed, 15 min after its report. */
function unscored(): XrayView {
  const view = exampleView();
  const created = new Date(Date.now() - 15 * 60_000).toISOString();
  return {
    ...view,
    illustrative: false,
    brain4: null,
    scoring: { status: "scoring", reportCreatedAt: created },
    overview: { ...view.overview, score: null },
  };
}

async function show(scoring: "classic" | "brain4_beta") {
  await act(async () =>
    root.render(
      <ReportLookContext.Provider value={{ ...VERSION_1_LOOK, scoring }}>
        <OverviewScore view={unscored()} />
      </ReportLookContext.Provider>,
    ),
  );
}

it("rates the 18 skills at a Brain 4.0 organisation's top: no –/100, no 'taking longer' (owner, 14 Dec 2026)", async () => {
  await show("brain4_beta");
  const top = host.querySelector('[data-xray-coach-score="pending"]');
  expect(top?.textContent).toContain("AI Coaching Score");
  expect(top?.textContent).toContain("Still rating…");
  expect(host.textContent).not.toContain("/100");
  expect(host.textContent).not.toContain("taking longer");
  expect(host.textContent).not.toContain("27");
});

it("keeps a classic organisation's top, with plain words while it scores", async () => {
  await show("classic");
  expect(host.querySelector('[data-xray-coach-score="pending"]')).toBeNull();
  expect(host.textContent).toContain("/100");
  expect(host.textContent).toContain("Still scoring…");
  expect(host.textContent).not.toContain("taking longer");
});
