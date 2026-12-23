import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    prefetch?: boolean;
    children: React.ReactNode;
  }) => {
    // Next's own prop, not an attribute.
    delete props.prefetch;
    return (
      <a {...props} href={href}>
        {children}
      </a>
    );
  },
}));

import { pressScreen, takePress } from "../screen-transition";
import { CalmSidebar } from "./calm-sidebar";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", (query: string) => ({
    // A computer with a mouse.
    matches: !query.includes("reduced-motion"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const draw = (shown: string) =>
  act(() =>
    root.render(
      <CalmSidebar
        viewer={{ kind: "organisation", role: "owner" }}
        pathname={shown}
        onScreen="/dashboard"
        homeHref="/dashboard"
        uploadHref="/analysis/new"
        toggle={() => {}}
        collapsed={false}
        leadsLive={false}
        reviewLive={false}
      />,
    ),
  );
const sections = () =>
  Array.from(host.querySelectorAll("[data-calm-section]"), (section) =>
    section.getAttribute("data-calm-section"),
  );

// The pages of an area you only rest on: pressing one lights its area, and
// the list used to be drawn anew on the press, under the pointer.
it("keeps a row of the panel the pointer opened until its click", () => {
  draw("/dashboard");
  const leads = host.querySelector<HTMLElement>('a[data-calm-area="leads"]')!;
  act(() => {
    leads.dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }),
    );
    vi.advanceTimersByTime(1_000);
  });
  expect(sections()).toContain("leads");
  const notes = host.querySelector<HTMLElement>(
    'a[data-calm-row="leads:notes"]',
  )!;
  act(() => {
    pressScreen("/dashboard", "/leads/notes");
  });
  draw("/leads/notes");
  expect(notes.isConnected).toBe(true);
  act(() => {
    takePress("/leads/notes");
  });
  expect(sections()).toContain("leads");
  expect(host.querySelector("[data-calm-panel][data-peek]")).toBeNull();
});
