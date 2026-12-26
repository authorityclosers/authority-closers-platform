// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { COMPANY_MS, useSettled } from "./hero-data";

it("does not let the company's own numbers hold the page", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  let settled = false;
  function Probe({ others, company }: { others: boolean; company: boolean }) {
    settled = useSettled(others, company);
    return null;
  }
  const draw = (others: boolean, company: boolean) =>
    act(async () => root.render(<Probe others={others} company={company} />));
  // The figures themselves are always waited for.
  await draw(false, true);
  await act(async () => vi.advanceTimersByTime(COMPANY_MS * 4));
  expect(settled).toBe(false);
  await draw(true, true);
  expect(settled).toBe(true);
  await draw(true, false);
  await act(async () => vi.advanceTimersByTime(COMPANY_MS - 1));
  expect(settled).toBe(false);
  await act(async () => vi.advanceTimersByTime(1));
  expect(settled).toBe(true);
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
