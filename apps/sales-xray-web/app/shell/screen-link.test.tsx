import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { act, useRef, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// As the app's own Link: a click asks onNavigate first.
vi.mock("next/link", () => ({
  default: ({
    href,
    onNavigate,
    onPointerDown,
    id,
    children,
  }: ComponentProps<"a"> & {
    href: string;
    replace?: boolean;
    scroll?: boolean;
    onNavigate?: (event: { preventDefault: () => void }) => void;
  }) => (
    <a
      id={id}
      href={href}
      onPointerDown={onPointerDown}
      onClick={(event) => {
        event.preventDefault();
        onNavigate?.({ preventDefault: () => undefined });
      }}
    >
      {children}
    </a>
  ),
}));

import { ScreenLink } from "./screen-link";
import { releasePress, useScreenMotion } from "./screen-transition";
import { forgetPlacesForTests } from "./tab-places";

const router = {
  push: vi.fn(),
  replace: vi.fn(),
  prefetch: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
};
let host: HTMLDivElement, root: Root;

/** The frame as the app draws it: a stand-in takes the page's place, and the
 *  bottom bar stays. */
function Frame() {
  const page = useRef<HTMLElement | null>(null);
  const standing = useScreenMotion(page, "/dashboard");
  return (
    <>
      <div data-shell-content="">
        <main id="main-content" ref={page}>
          {standing ? (
            <p>Outline of {standing}</p>
          ) : (
            <ScreenLink href="/calls" id="row">
              This week’s calls
            </ScreenLink>
          )}
        </main>
      </div>
      <nav>
        <ScreenLink href="/leads" id="tab">
          Leads
        </ScreenLink>
      </nav>
    </>
  );
}

const find = (id: string) => host.querySelector<HTMLElement>(`#${id}`);
const press = (target: HTMLElement) =>
  act(() => {
    target.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        pointerType: "touch",
      }),
    );
  });
const lift = (target: HTMLElement) =>
  act(() => {
    target.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
    );
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.history.replaceState(null, "", "/dashboard");
  forgetPlacesForTests();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <AppRouterContext.Provider
        value={
          router as unknown as ComponentProps<
            typeof AppRouterContext.Provider
          >["value"]
        }
      >
        <Frame />
      </AppRouterContext.Provider>,
    ),
  );
});
afterEach(() => {
  act(() => releasePress());
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("keeps a row under the finger until it is lifted, so one tap opens it", () => {
  const row = find("row")!;
  press(row);
  // Still there: a row that leaves the page takes the coming click with it.
  expect(row.isConnected).toBe(true);
  lift(row);
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(router.push.mock.calls[0][0]).toBe("/calls");
  // The next page's outline answers the tap itself.
  expect(host.textContent).toContain("Outline of /calls");
});

it("answers a press on the bottom bar at once, as before", () => {
  const tab = find("tab")!;
  press(tab);
  expect(host.textContent).toContain("Outline of /leads");
  lift(tab);
  expect(router.push).toHaveBeenCalledTimes(1);
});
