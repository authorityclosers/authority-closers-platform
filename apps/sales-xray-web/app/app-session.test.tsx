// @vitest-environment happy-dom
import { act, type AnchorHTMLAttributes, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppSession, isShellRoute } from "./app-session";
import PlansPage from "./plans/page";
import ProspectsPage from "./prospects/page";
import ProspectDetailPage from "./prospects/[prospectId]/page";
import { useWorkspaceAccess } from "./workspace-access";

let pathname = "/plans";
const push = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push }),
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    children: ReactNode;
  }) => (
    <a {...props} href={href}>
      {children}
    </a>
  ),
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const identity = {
  person_id: "fictional-person",
  session_id: "fictional-session",
  selected_tenant_id: "fictional-tenant",
  workspaces: [{ tenant_id: "fictional-tenant", name: "Personal" }],
};
const directory = {
  selected_tenant_id: "fictional-tenant",
  workspaces: [
    {
      tenant_id: "fictional-tenant",
      name: "Personal",
      kind: "personal",
      role: null,
      sales_xray_enabled: true,
    },
  ],
};
const hostedUrl =
  "https://fictional.example/checkout?token=fictional%2Bopaque&return=fictional%2Freturn";
const checkout = {
  order: {
    order_id: "fictional-order",
    kind: "subscription",
    account: "personal",
    status: "awaiting_payment",
    mode: "test",
    amount: { minor: 249900, currency: "INR", gst_inclusive: true },
    plan_key: "personal",
    plan_name: "Personal",
    interval: "month",
    seats: 1,
    pack_key: null,
    minutes: 800,
    subscription_id: null,
    created_at: "2026-10-04T00:00:00Z",
    paid_at: null,
    refund: null,
  },
  hosted: {
    provider: "fake",
    kind: "redirect",
    url: hostedUrl,
    params: {},
    expires_at: null,
  },
};
let host: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
let assign: ReturnType<typeof vi.spyOn>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const paths = () => fetchMock.mock.calls.map(([path]) => path);
const prospectId = "aaaaaaaa-1111-4111-8111-111111111111";
const prospectsApi = "/v1/conversation/prospects";
const click = async (label: string) => {
  const button = [...host.querySelectorAll("button")].find(
    (node) => node.textContent?.trim() === label,
  );
  expect(button).toBeDefined();
  await act(async () => button!.click());
};
const mount = async (child = <PlansPage />) => {
  await act(async () => root.render(<AppSession>{child}</AppSession>));
};
const expectFocusedShell = () => {
  expect(host.querySelector("[data-purchase-shell]")).not.toBeNull();
  expect(
    host.querySelector(
      'aside, [data-shell-toolbar], nav[aria-label="Mobile Sales XRay navigation"]',
    ),
  ).toBeNull();
};

beforeEach(() => {
  pathname = "/plans";
  push.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
  fetchMock = vi.fn(async (path: string) => {
    if (path === "/v1/me/workspaces") return json(identity);
    if (path === "/v1/me/sales-xray-workspaces") return json(directory);
    if (path === "/v1/checkout") return json(checkout);
    if (path === prospectsApi)
      return json({
        schema: "ac.sales-xray.prospects/1",
        prospects: [],
        total: 0,
        stage_filters: [],
        next_offset: null,
      });
    if (path === `${prospectsApi}/${prospectId}`)
      return json({ detail: "This prospect is unavailable." }, 404);
    return json({}, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["/plans", "/plans/"])(
  "bootstraps actual %s before preparing and opening fictional checkout",
  async (route) => {
    pathname = route;
    await mount();
    expect(paths().slice(0, 2)).toEqual([
      "/v1/me/workspaces",
      "/v1/me/sales-xray-workspaces",
    ]);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    });
    expectFocusedShell();
    await click("Get Personal");
    await click("Review total");
    const orders = fetchMock.mock.calls.filter(
      ([path]) => path === "/v1/checkout",
    );
    expect(orders).toHaveLength(1);
    expect(orders[0][1]).toMatchObject({
      method: "POST",
      headers: { "Idempotency-Key": expect.any(String) },
    });
    expect(JSON.parse(orders[0][1].body)).toEqual({
      kind: "subscription",
      account: "personal",
      plan_key: "personal",
      interval: "month",
      seats: 1,
    });
    expect(host.textContent).toContain("Test payment · no money moves");
    expect(assign).not.toHaveBeenCalled();
    expectFocusedShell();
    await click("Continue to test payment");
    expect(assign).toHaveBeenCalledExactlyOnceWith(hostedUrl);
    expect(push).not.toHaveBeenCalled();
  },
);

it("retains signed-out plans sign-in without preparing an order", async () => {
  fetchMock.mockResolvedValueOnce(json({}, 401));
  await mount();
  expectFocusedShell();
  await click("Get Personal");
  await click("Review total");
  expect(push).toHaveBeenCalledExactlyOnceWith("/login?next=%2Fplans");
  expect(paths()).not.toContain("/v1/checkout");
  expect(paths()).not.toContain("/v1/me/sales-xray-workspaces");
  expect(assign).not.toHaveBeenCalled();
});

it("withholds checkout while the session is pending", async () => {
  let resolve!: (response: Response) => void;
  fetchMock.mockReturnValueOnce(
    new Promise<Response>((done) => {
      resolve = done;
    }),
  );
  await mount();
  expect(host.textContent).toContain("Checking your account…");
  expect(host.textContent).not.toContain("Get Personal");
  expectFocusedShell();
  await act(async () => resolve(json(identity)));
  await click("Get Personal");
  await click("Review total");
  expect(paths()).toContain("/v1/checkout");
});

it.each(["identity", "directory"])(
  "fails closed on invalid %s and retries the bootstrap",
  async (invalid) => {
    fetchMock.mockResolvedValueOnce(
      json(invalid === "identity" ? {} : identity),
    );
    if (invalid === "directory")
      fetchMock.mockResolvedValueOnce(
        json({ ...directory, selected_tenant_id: "unknown-tenant" }),
      );
    await mount();
    expect(host.textContent).toContain("Workspace access could not be checked");
    expect(host.textContent).not.toContain("Get Personal");
    expect(paths()).not.toContain("/v1/checkout");
    expectFocusedShell();
    await click("Try again");
    await click("Get Personal");
    await click("Review total");
    expect(paths()).toContain("/v1/checkout");
  },
);

function AccountProbe() {
  const access = useWorkspaceAccess();
  return <output>{JSON.stringify(access?.context)}</output>;
}
const prospectsRoutes = [
  "/prospects",
  "/prospects/",
  `/prospects/${prospectId}`,
  `/prospects/${prospectId}/`,
];
it.each(prospectsRoutes)(
  "bootstraps the real %s page and reads prospects through its workspace session",
  async (route) => {
    pathname = route;
    const detail = route.includes(prospectId);
    const page = detail ? (
      await ProspectDetailPage({
        params: Promise.resolve({ prospectId }),
      })
    ) : (
      <ProspectsPage />
    );
    await mount(
      <>
        <AccountProbe />
        {page}
      </>,
    );
    expect(paths().slice(0, 2)).toEqual([
      "/v1/me/workspaces",
      "/v1/me/sales-xray-workspaces",
    ]);
    expect(JSON.parse(host.querySelector("output")!.textContent!)).toEqual({
      personId: identity.person_id,
      sessionId: identity.session_id,
      tenantId: directory.selected_tenant_id,
    });
    const reads = fetchMock.mock.calls.filter(
      ([path]) =>
        path === (detail ? `${prospectsApi}/${prospectId}` : prospectsApi),
    );
    expect(reads).toHaveLength(1);
    expect(reads[0][1]).toMatchObject({
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    });
    expect(
      host.querySelector('aside[aria-label="Sales XRay navigation"]'),
    ).not.toBeNull();
    expect(host.querySelector('a[href="/prospects"]')).not.toBeNull();
    if (detail)
      expect(host.querySelector('[role="alert"]')?.textContent).toContain(
        "This prospect is unavailable.",
      );
    else
      expect(
        host.querySelector('[data-testid="empty-prospects"]'),
      ).not.toBeNull();
  },
);
it.each(["/prospects", `/prospects/${prospectId}`])(
  "does not read prospects on signed-out %s",
  async (route) => {
    pathname = route;
    // Not known to be signed out: the session is the first thing asked.
    localStorage.removeItem("sx.door");
    fetchMock.mockResolvedValueOnce(json({}, 401));
    await mount(
      route === "/prospects" ? (
        <ProspectsPage />
      ) : (
        await ProspectDetailPage({ params: Promise.resolve({ prospectId }) })
      ),
    );
    // The sign-in page asks which ways there are; the prospects stay unread.
    expect(
      paths().filter((path) => !String(path).startsWith("/v1/auth/")),
    ).toEqual(["/v1/me/workspaces"]);
  },
);
it.each([
  "/prospects/not-a-uuid",
  "/prospects/new/",
  `/prospects/${prospectId.toUpperCase()}`,
  `/prospects/${prospectId}/calls`,
  "/prospects-extra",
])("keeps unsupported %s outside the session boundary", async (route) => {
  pathname = route;
  await mount(<p>Unsupported route</p>);
  expect(host.textContent).toBe("Unsupported route");
  expect(fetchMock).not.toHaveBeenCalled();
});
it("retains the real detail page's invalid UUID rejection", async () => {
  await expect(
    ProspectDetailPage({
      params: Promise.resolve({ prospectId: "not-a-uuid" }),
    }),
  ).rejects.toThrow("NEXT_NOT_FOUND");
  expect(fetchMock).not.toHaveBeenCalled();
});
it.each([
  "/",
  "/dashboard",
  "/calls",
  "/account/",
  "/organisation",
  "/analysis",
  "/analysis/new",
  "/analysis/calls",
  `/analysis/calls/${prospectId}/`,
  "/settings",
  "/settings/team",
  "/settings/ai-replies/",
  "/settings/group/leads",
  "/settings/group/calls-phones/",
  "/settings/apps/whatsapp",
  "/settings/apps/whatsapp/replies",
  "/leads/money",
  "/leads/money/commission",
  "/reports/campaigns",
  "/reports/campaigns/tracking/",
  "/outreach",
])("keeps %s inside the existing authenticated app boundary", async (route) => {
  pathname = route;
  await mount(<AccountProbe />);
  expect(JSON.parse(host.querySelector("output")!.textContent!)).toEqual({
    personId: identity.person_id,
    sessionId: identity.session_id,
    tenantId: directory.selected_tenant_id,
  });
  expect(
    host.querySelector('aside[aria-label="Sales XRay navigation"]'),
  ).not.toBeNull();
  expect(host.querySelector("[data-purchase-shell]")).toBeNull();
});
it.each(["/account/billing/return", "/account/billing/return/"])(
  "confirms the signed-in buyer on %s before the paid order is shown",
  async (route) => {
    pathname = route;
    await mount(<ReturnProbe />);
    expect(paths().slice(0, 2)).toEqual([
      "/v1/me/workspaces",
      "/v1/me/sales-xray-workspaces",
    ]);
    expect(host.textContent).toBe("signed in");
  },
);
function ReturnProbe() {
  const access = useWorkspaceAccess();
  return <p>{access?.authenticated ? "signed in" : "signed out"}</p>;
}
it("keeps login and fixture routes outside both session boundaries", async () => {
  for (const route of ["/login/", "/auth/callback", "/review-fixture/plans"]) {
    pathname = route;
    await mount(<p>Public route</p>);
    expect(host.textContent).toBe("Public route");
  }
  expect(fetchMock).not.toHaveBeenCalled();
});

// Owner alerts' list and the day's summary (competitor teardown 19 and 20, 1 Nov
// 2026) are app pages: otherwise they never get their workspace.
it("counts the alert list and the day's summary as app pages", () => {
  expect(isShellRoute("/leads/alerts")).toBe(true);
  expect(isShellRoute("/leads/money")).toBe(true);
  expect(isShellRoute("/leads/products")).toBe(true);
  expect(isShellRoute("/leads/summary/")).toBe(true);
});

// Ask Dipak (Dipak's spec, 13 Nov 2026): the middle tab's page reads your saved
// lessons and missions, so it is an app page; its screens are in the query.
it("counts Ask Dipak as an app page", () => {
  expect(isShellRoute("/ask-dipak")).toBe(true);
  expect(isShellRoute("/ask-dipak/")).toBe(true);
  expect(isShellRoute("/ask-dipaks")).toBe(false);
});

// Without this the page never gets its workspace and stays an outline.
it("counts Revenue leakage as an app page", () => {
  expect(isShellRoute("/reports/leakage")).toBe(true);
  expect(isShellRoute("/reports/leakage/")).toBe(true);
  expect(isShellRoute("/reports/other")).toBe(false);
});
