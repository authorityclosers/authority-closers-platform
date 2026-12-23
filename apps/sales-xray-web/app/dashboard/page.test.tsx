import { isValidElement, type ReactElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";

vi.mock("./dashboard-server", () => ({ serverDashboard: async () => null }));
vi.mock("./home-pick", () => ({ HomePick: () => null }));

import { FirstRunGate } from "../welcome/first-run-gate";
import DashboardPage from "./page";

/** Every element in a tree a page returned, without drawing it. */
function elements(node: ReactNode): ReactElement[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  return [node, ...elements(node.props.children)];
}

it("asks a first sign-in who and where on Home, the page it lands on", async () => {
  const gate = elements(await DashboardPage()).find(
    (element) => element.type === FirstRunGate,
  );
  expect(gate?.props).toEqual({ website: true });
});
