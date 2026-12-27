import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { CampaignStatuses } from "./campaigns";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => vi.unstubAllGlobals());

it("says that the campaigns didn't load, never that there are none", async () => {
  let up = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      up
        ? Response.json({ campaigns: [], revision: 1 })
        : new Response("{}", { status: 500 }),
    ),
  );
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(<CampaignStatuses />));
  expect(host.textContent).toContain("This does not stop the ad.");
  expect(host.textContent).toContain("Your campaigns didn't load");
  expect(host.textContent).not.toContain("No campaigns yet");
  up = true;
  await act(async () => host.querySelector("button")!.click());
  expect(host.textContent).toContain("No campaigns yet");
  await act(async () => root.unmount());
  host.remove();
});
