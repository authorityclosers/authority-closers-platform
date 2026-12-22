// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { NewAnalysisFooter, NewAnalysisHero } from "./new-analysis-hero";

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

it("keeps the first-call guide's place over the page, and says nothing of its own", async () => {
  await act(async () => root.render(<NewAnalysisHero />));
  expect(host.querySelectorAll("[data-guide-slot]")).toHaveLength(1);
  expect(host.textContent).toBe("");
});

it("says what is left only when there is something to say", async () => {
  await act(async () =>
    root.render(<NewAnalysisFooter allowanceLabel={null} />),
  );
  // No numbered list of steps under the button, and no empty line either.
  expect(host.innerHTML).toBe("");
  await act(async () =>
    root.render(
      <NewAnalysisFooter allowanceLabel="Remaining analysis time · 0m 45s" />,
    ),
  );
  expect(host.textContent).toBe("Remaining analysis time · 0m 45s");
  expect(host.querySelector("a")).toBeNull();
});

it("offers more minutes beside an exhausted balance only when asked", async () => {
  await act(async () =>
    root.render(
      <NewAnalysisFooter
        allowanceLabel="Remaining analysis time · 0m 00s · exhausted"
        moreMinutesHref="/plans"
      />,
    ),
  );
  const link = host.querySelector('a[href="/plans"]');
  expect(link?.textContent).toBe("Get more minutes");
  expect(host.textContent).not.toMatch(/₹|price|cost/i);
});
