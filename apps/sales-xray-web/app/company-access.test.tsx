// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppSession } from "./app-session";
import { companyRoute } from "./company-access";
import { invitationStore } from "./company-store";
import { APP_STORE_URL } from "./apps/iphone";
import { PLAY_LISTING } from "./app-compatibility-provider";
import { LAST_ACCESS_KEY, startAgainForTests } from "./last-access";
import { dropEarlyReads } from "./early-reads";
import { useWorkspaceAccess } from "./workspace-access";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let path = "/leads";
vi.mock("next/navigation", () => ({
  usePathname: () => path,
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("./shell/lightbox-shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./shell/lightbox-shell")>()),
  PersistentShell: ({ children }: { children: React.ReactNode }) => children,
}));
const person = "00000000-aaaa-4000-b000-000000000000";
const personal = {
  tenant_id: "old",
  kind: "personal",
  role: null,
  name: "Personal",
  sales_xray_enabled: true,
};
const team = {
  tenant_id: "team",
  kind: "organisation",
  role: "member",
  name: "First",
  sales_xray_enabled: true,
};
let host: HTMLDivElement, root: Root;
let choices: unknown[],
  selected: string | null,
  offline: boolean,
  anonymous: boolean;
const calls: string[] = [];
function Screen() {
  const access = useWorkspaceAccess();
  return <span data-content="">{access?.context?.tenantId}</span>;
}
beforeEach(() => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Android SalesXrayApp/2 SalesXrayCompany/1",
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  path = "/leads";
  choices = [personal];
  selected = "old";
  offline = false;
  anonymous = false;
  calls.length = 0;
  startAgainForTests();
  dropEarlyReads();
  localStorage.setItem(
    LAST_ACCESS_KEY,
    JSON.stringify({
      at: Date.now(),
      choices: {
        selected_tenant_id: "old",
        session_id: "old",
        person_id: person,
        workspaces: [personal],
        salesXrayWorkspaces: [personal],
      },
    }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (offline) throw new Error("Offline");
      if (url === "/v1/me/workspaces")
        return anonymous
          ? new Response(null, { status: 401 })
          : Response.json({
              person_id: person,
              session_id: "new",
              selected_tenant_id: selected,
              workspaces: choices.map((item) => {
                const { tenant_id, name } = item as typeof team;
                return { tenant_id, name };
              }),
            });
      if (url === "/v1/me/sales-xray-workspaces")
        return Response.json({
          selected_tenant_id: selected,
          workspaces: choices,
        });
      if (url === "/v1/me/company-access")
        return Response.json({ login: "seller@example.test", issued: false });
      if (url === "/v1/organisation/invites")
        return Response.json({ invites: [] });
      if (url === "/v1/context") {
        selected = JSON.parse(String(init?.body)).tenant_id;
        return Response.json({ tenant_id: selected });
      }
      return new Response(null, { status: 404 });
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  dropEarlyReads();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute("data-sx-company");
  document.documentElement.removeAttribute("data-sx-app");
});
async function mount() {
  await act(async () =>
    root.render(
      <AppSession>
        <Screen />
      </AppSession>,
    ),
  );
}
it("never opens a remembered individual workspace when offline", async () => {
  offline = true;
  await mount();
  expect(host.querySelector("[data-content]")).toBeNull();
  expect(host.textContent).toContain("Try again");
});
it("keeps the login and website available without a company", async () => {
  await mount();
  expect(host.textContent).toContain("Ask your administrator");
  expect(host.textContent).toContain("seller@example.test");
  expect(host.textContent).toContain("Sign out");
  expect(host.querySelector('a[target="_blank"]')).not.toBeNull();
  expect(host.textContent).not.toContain("Personal");
});
it("selects a sole company even with a previous individual selection", async () => {
  choices.push(team);
  await mount();
  expect(selected).toBe("team");
  expect(host.querySelector("[data-content]")?.textContent).toBe("team");
});
it("lists only companies when a choice is needed", async () => {
  choices.push(team, { ...team, name: "Second", tenant_id: "second" });
  await mount();
  expect(host.textContent).toContain("Choose your company");
  expect(host.textContent).not.toContain("Personal");
  expect(
    host.querySelectorAll('[data-sx-feature="company_choose"]'),
  ).toHaveLength(2);
});
it("replaces an unavailable company's screen with administrator help", async () => {
  choices = [{ ...team, sales_xray_enabled: false }];
  selected = "team";
  await mount();
  expect(host.textContent).toContain("Ask your administrator");
  expect(host.textContent).not.toMatch(/price|plan|trial|personal/i);
});
it("a purchase address signed out opens only company sign-in", async () => {
  path = "/account/billing/return";
  anonymous = true;
  await mount();
  expect(host.textContent).not.toMatch(/Pricing|Refunds|create your account/i);
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  expect(host.textContent).toContain("Company login");
  expect(host.querySelector("[data-content]")).toBeNull();
  expect(calls).not.toContain("/v1/checkout");
});
it("closes commercial, setup and sign-up routes including settings aliases", () => {
  for (const route of [
    "/plans",
    "/billing",
    "/account/billing/return",
    "/settings/plan",
    "/settings/group/plan-billing",
    "/settings/invoices",
    "/pricing",
    "/refunds",
    "/welcome",
    "/login",
  ])
    expect(companyRoute(route)).toBe(false);
  expect(companyRoute("/leads")).toBe(true);
});
it("sends an invitation to the correct store only outside an installed app", () => {
  expect(invitationStore("iPhone", person)).toBe(APP_STORE_URL);
  expect(invitationStore("Android", person)).toBe(PLAY_LISTING);
  expect(invitationStore("Android SalesXrayApp/1", person)).toBeNull();
  expect(invitationStore("Android", null)).toBeNull();
  expect(invitationStore("Desktop", person)).toBeNull();
});
