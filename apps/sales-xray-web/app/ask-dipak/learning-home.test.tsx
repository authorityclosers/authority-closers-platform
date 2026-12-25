/** The Lessons home's phone form (25 Dec 2026): with nothing pinned, one row
 *  opens the topics instead of a card that explains itself. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { LearningHome } from "./learning-home";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function show(phone: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: phone && query.includes("max-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const nothing = () => {};
  await act(async () =>
    root.render(
      <LearningHome
        busy={false}
        pinned={[]}
        maxPinned={5}
        report={null}
        onResume={nothing}
        onAsk={nothing}
        challenge={null}
        onDismissChallenge={nothing}
        onSaved={nothing}
        onAbout={nothing}
      />,
    ),
  );
  return host.querySelector('[data-sx-feature$="learning_home_pin_first"]');
}

it("says on one phone row where a skill is pinned", async () => {
  expect((await show(true))?.textContent).toBe("Pin a skill from any lesson");
  expect(host.querySelector('[aria-label="Pinned skills"]')).not.toBeNull();
});

it("keeps a computer's own card", async () => {
  expect(await show(false)).toBeNull();
  expect(host.querySelector('[aria-label="Pinned skills"]')).not.toBeNull();
});
