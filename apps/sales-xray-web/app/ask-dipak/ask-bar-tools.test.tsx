// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

/** The styles asked for with the bar's search. */
const asked = vi.hoisted(() => [] as string[]);
vi.mock("./ask-dipak.module.css", () => {
  asked.push("the Ask Dipak page's styles");
  return { default: {} };
});

import { AskBarTools } from "./ask-bar-tools";
import { COPY } from "./copy";
import { viewHref } from "./nav";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/** The app's frame draws it, so what it brings is brought to every page. */
it("wears the bar's look alone, opens his Search, and brings no page's styles", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<AskBarTools className="bar" />));
  expect(asked).toEqual([]);
  const button = host.querySelector("button")!;
  expect(button.getAttribute("aria-label")).toBe(COPY.searchTool);
  expect(button.className).toBe("bar");
  act(() => button.click());
  expect(window.location.pathname + window.location.search).toBe(
    viewHref({ kind: "search" }),
  );
  act(() => root.unmount());
});
