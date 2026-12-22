// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: React.ReactNode }) => children,
}));

import { LeadsSkeleton } from "./leads-skeleton";

// On a phone Chats takes the bell's place in the top bar on Leads. The outline
// says so too, or the bar changes when the page comes (22 Dec 2026).
it("sets the top bar as the page does while Leads loads", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<LeadsSkeleton />);
  const outline = host.querySelector('[aria-label="Loading leads"]');
  expect(outline?.getAttribute("aria-busy")).toBe("true");
  expect(outline?.hasAttribute("data-leads-chats-here")).toBe(true);
});
