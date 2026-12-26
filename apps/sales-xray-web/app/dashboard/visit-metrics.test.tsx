// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const desk = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../leads/leads-client", async (real) => ({
  ...(await real<typeof import("../leads/leads-client")>()),
  deskRequest: desk.request,
}));

import { VisitMetricsCard } from "./visit-metrics";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("says its numbers didn't load, and Try again brings them", async () => {
  desk.request.mockRejectedValueOnce(new Error("no answer"));
  desk.request.mockResolvedValue({
    period: "this_month",
    new_leads: 7,
    visits_done: 3,
    bookings: 1,
  });
  await act(async () => root.render(<VisitMetricsCard scope="team" />));
  await act(async () => Promise.resolve());
  expect(host.textContent).toContain("These numbers didn't load.");
  expect(host.querySelector('[aria-busy="true"]')).toBeNull();

  await act(async () =>
    host.querySelector<HTMLButtonElement>("[role=alert] button")!.click(),
  );
  await act(async () => Promise.resolve());
  expect(host.textContent).not.toContain("didn't load");
  expect([...host.querySelectorAll("dd")].map((dd) => dd.textContent)).toEqual([
    "7",
    "3",
    "1",
  ]);
});

it("shows that Try again was pressed until the answer comes", async () => {
  desk.request.mockRejectedValueOnce(new Error("no answer"));
  desk.request.mockReturnValue(new Promise(() => {}));
  await act(async () => root.render(<VisitMetricsCard scope="mine" />));
  await act(async () => Promise.resolve());
  const again = host.querySelector<HTMLButtonElement>("[role=alert] button")!;
  expect(again.textContent).toBe("Try again");
  await act(async () => again.click());
  expect(again.textContent).toBe("Trying…");
  expect(again.disabled).toBe(true);
});
