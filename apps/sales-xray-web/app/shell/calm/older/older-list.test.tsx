// @vitest-environment happy-dom
import { act, type ContextType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { WorkspaceAccessContext } from "../../../workspace-access";
import { OlderRoute } from "./older-list";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/leads/older",
}));
vi.mock("../../../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: ReactNode }) => (
    <main>{children}</main>
  ),
}));

type Access = ContextType<typeof WorkspaceAccessContext>;

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const rest = () =>
  act(async () => {
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
  });

async function show(access: unknown) {
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider value={access as Access}>
        <OlderRoute />
      </WorkspaceAccessContext.Provider>,
    ),
  );
  await rest();
}

const MANAGER = {
  authenticated: true,
  status: "ready",
  context: { personId: "p1", tenantId: "t1", sessionId: "s1" },
  workspaces: [
    { tenant_id: "t1", name: "Example", kind: "organisation", role: "manager" },
  ],
};
const page = () => host.querySelector("main")!;
const again = () =>
  page().querySelector<HTMLButtonElement>(
    '[data-sx-feature="shell_calm_older_try_again"]',
  );

it("asks somebody signed out to sign in", async () => {
  await show({
    authenticated: false,
    status: "unauthenticated",
    context: null,
  });
  expect(page().textContent).toContain("Sign in to see your older leads");
});

it("says it didn't load, and reads again on Try again", async () => {
  let answers = false;
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      asked.push(url);
      if (!answers) return Response.json({ detail: "Busy" }, { status: 503 });
      if (url.includes("/lead-desk/me"))
        return Response.json({
          person_id: "p1",
          role: "manager",
          can_manage: true,
        });
      return new Promise<Response>(() => undefined);
    }),
  );
  await show(MANAGER);
  await vi.waitFor(async () => {
    await rest();
    expect(page().textContent).toContain("Older leads could not load.");
  });
  answers = true;
  const before = asked.length;
  await act(async () => again()!.click());
  await rest();
  expect(asked.length).toBeGreaterThan(before);
  expect(again()).toBeNull();
  expect(page().querySelector("h1")?.textContent).toBe("Older");
});
