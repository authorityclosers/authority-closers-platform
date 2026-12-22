// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { useTabName } from "./use-tab-name";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
beforeEach(() => {
  document.head.innerHTML = "<title>Sales XRay · Authority Closers</title>";
  root = createRoot(document.createElement("div"));
});
afterEach(() => act(() => root.unmount()));

function Page({ name }: { name: string | null }) {
  useTabName(name);
  return null;
}

it("names the browser's tab after the page, and gives the words back", () => {
  act(() => root.render(<Page name="Leads" />));
  expect(document.title).toBe("Leads · Sales XRay");
  act(() => root.render(<Page name="Growth" />));
  expect(document.title).toBe("Growth · Sales XRay");
  act(() => root.render(<Page name={null} />));
  expect(document.title).toBe("Sales XRay · Authority Closers");
});

it("keeps the name when the page's own head arrives after it", async () => {
  act(() => root.render(<Page name="Calls" />));
  document.head.innerHTML = "<title>Sales XRay · Authority Closers</title>";
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(document.title).toBe("Calls · Sales XRay");
});
