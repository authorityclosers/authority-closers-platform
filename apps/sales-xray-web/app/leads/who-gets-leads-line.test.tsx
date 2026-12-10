// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { readLeads } from "./leads-client";
import { ListView, type Scope } from "./list-view";

// IA-fix R4 (11 Dec 2026): people who wanted new leads to go to someone by
// themselves opened Home's "Assign leads" (Leads › All, nobody assigned)
// first. On a computer that list now says where the rules are.
vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));
vi.mock("../notice-center", () => ({
  notify: vi.fn(),
  dismissNotice: () => undefined,
}));
vi.mock("./leads-client", async (original) => ({
  ...(await original<typeof import("./leads-client")>()),
  readLeads: vi.fn(),
}));
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const width = (desk: boolean) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: desk && query === "(min-width: 900px)",
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({})),
  );
  vi.mocked(readLeads).mockResolvedValue({
    leads: [],
    total: 0,
    next_offset: null,
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const show = async (scope: Scope, canManage: boolean) => {
  await act(async () =>
    root.render(
      <ListView
        canManage={canManage}
        stage="open"
        stageLabel="All leads"
        scope={scope}
        query=""
        version={0}
        onOpen={() => {}}
        layoutOwner="sample-workspace"
        actions={{ onTap: vi.fn() }}
      />,
    ),
  );
  return host.querySelector<HTMLElement>("[data-who-gets-leads]");
};

it("links a computer's Assign leads list to who gets new leads", async () => {
  width(true);
  const line = await show("unassigned", true);
  expect(line?.textContent).toBe(
    "Want new leads to go to someone automatically? Who gets new leads ›",
  );
  expect(line?.querySelector("a")?.getAttribute("href")).toBe(
    "/settings/lead-rules",
  );
});

it("says nothing on a phone, to whoever can't set the rules, or on other lists", async () => {
  width(false);
  expect(await show("unassigned", true)).toBeNull();
  width(true);
  expect(await show("unassigned", false)).toBeNull();
  expect(await show("team", true)).toBeNull();
  expect(await show("mine", true)).toBeNull();
});
