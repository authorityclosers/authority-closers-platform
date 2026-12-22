// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { CALLS_PAGE_NAME } from "../calls-page-name";
import { LeadPageFrame } from "./lead-page-frame";
import { openerAt, setLeadOpener } from "./lead-opener";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setLeadOpener(null);
});

// Redmi QA batch 6 (13 Nov 2026): a call opened from Calls, and the lead's
// Back read "Back to Leads". It names the page it goes back to.
it("names the calls page as the lead's Back while it opened it", async () => {
  expect(openerAt("/analysis/calls")).toEqual({
    path: "/analysis/calls",
    name: CALLS_PAGE_NAME,
  });
  expect(openerAt("/outreach")).toEqual({
    path: "/outreach",
    name: "Outreach",
  });
  expect(openerAt("/leads")).toBeNull();
  expect(openerAt(null)).toBeNull();
  await act(async () =>
    root.render(
      <LeadPageFrame open label="Fictional Asha" onClose={() => undefined}>
        <p>Lead</p>
      </LeadPageFrame>,
    ),
  );
  const back = () =>
    document
      .querySelector("[data-lead-page] button")
      ?.getAttribute("aria-label");
  expect(back()).toBe("Back to Leads");
  await act(async () => setLeadOpener(openerAt("/analysis/calls")));
  expect(back()).toBe(`Back to ${CALLS_PAGE_NAME}`);
  await act(async () => setLeadOpener(null));
  expect(back()).toBe("Back to Leads");
});

it("names Notes, Alerts and a chat as the lead's Back, and not Leads itself", () => {
  const name = (path: string) => openerAt(path)?.name;
  expect(name("/leads/notes")).toBe("Notes");
  expect(name("/leads/alerts")).toBe("Alerts");
  expect(name("/chats")).toBe("Chats");
  expect(name("/chats/thread-1")).toBe("Chats");
  expect(name("/reports/leakage")).toBe("Revenue leakage");
  expect(name("/leads")).toBeUndefined();
  expect(name("/leads/summary")).toBeUndefined();
});
