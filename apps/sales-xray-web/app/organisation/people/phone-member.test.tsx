// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { PhoneMember } from "./phone-member";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => vi.restoreAllMocks());

it("says a person's whole name in a narrow row of Team, never its letters", async () => {
  // Every letter 8 px wide in a row with room for eight of them.
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return (this.textContent ?? "").length * 8;
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(64);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <PhoneMember
        face={null}
        name="venkatesh fictional sampleworth"
        href="/organisation/people/p-1"
        you
        sub="Owner · 7 open leads"
      />,
    ),
  );
  expect(host.querySelector("a")?.textContent).toBe(
    "Venkatesh Fictional Sampleworth(you)",
  );
  await act(async () => root.unmount());
  host.remove();
});
