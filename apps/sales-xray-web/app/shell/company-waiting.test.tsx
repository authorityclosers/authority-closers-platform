// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CompanyRedirect } from "../company-access";
import { CompanyArea } from "../company-areas";
import { WorkspaceAccessContext } from "../workspace-access";
import { CompanyWork } from "./company-work";
import { PersistentShell } from "./lightbox-shell";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

/** The waiting page: a list in the page's place, over the bar, and no line of
 *  words alone in the corner. */
function expectWaitingPage() {
  expect(host.querySelector("p[role=status]")).toBeNull();
  const page = host.querySelector("[data-company-waiting]");
  expect(page?.querySelector("main ol[aria-busy=true]")).toBeTruthy();
  expect(host.querySelectorAll("main")).toHaveLength(1);
}
const show = (children: ReactNode) => act(() => root.render(children));

it("keeps the page's shape while Home is being opened", () => {
  vi.spyOn(window.location, "replace").mockImplementation(() => {});
  show(<CompanyRedirect />);
  expectWaitingPage();
  expect(window.location.replace).toHaveBeenCalledTimes(1);
});
it("keeps the page's shape while the company pages are being loaded", () => {
  show(
    <CompanyArea.Provider value="today">
      <PersistentShell>{null}</PersistentShell>
    </CompanyArea.Provider>,
  );
  expectWaitingPage();
});
it("keeps the page's shape until the company is confirmed", () => {
  show(
    <WorkspaceAccessContext.Provider
      value={{
        status: "loading",
        authenticated: null,
        context: null,
        retry: vi.fn(),
      }}
    >
      <CompanyArea.Provider value="today">
        <CompanyWork />
      </CompanyArea.Provider>
    </WorkspaceAccessContext.Provider>,
  );
  expectWaitingPage();
});
