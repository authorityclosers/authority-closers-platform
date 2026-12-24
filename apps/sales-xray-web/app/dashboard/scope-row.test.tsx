// @vitest-environment happy-dom
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import { DisplayDatesProvider } from "../display-clock";
import { serverDisplayDates } from "../display-dates";
import { ScopeRow } from "./scope-row";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => vi.useRealTimers());

it("starts from the day the server drew, then says the reader's own", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // A minute before midnight in India.
  vi.setSystemTime("2026-12-24T18:29:00Z");
  const page = (
    <DisplayDatesProvider value={serverDisplayDates("en-IN")}>
      <ScopeRow value="team" onChange={() => {}} />
    </DisplayDatesProvider>
  );
  const host = document.createElement("div");
  document.body.append(host);
  host.innerHTML = renderToString(page);
  const day = () =>
    host
      .querySelector('[data-sx-feature="home_scope_row_picking"]')
      ?.getAttribute("aria-label");
  expect(day()).toBe("Today, Thursday, 24 December 2026. Pick a day");

  // The app starts two minutes later.
  vi.setSystemTime("2026-12-24T18:31:00Z");
  const recoverable = vi.fn();
  const complaints = vi.spyOn(console, "error").mockImplementation(() => {});
  let root: ReturnType<typeof hydrateRoot> | undefined;
  await act(async () => {
    root = hydrateRoot(host, page, { onRecoverableError: recoverable });
  });
  expect(recoverable).not.toHaveBeenCalled();
  expect(complaints).not.toHaveBeenCalled();
  expect(day()).toBe("Today, Friday, 25 December 2026. Pick a day");
  await act(async () => root?.unmount());
  complaints.mockRestore();
  host.remove();
});
