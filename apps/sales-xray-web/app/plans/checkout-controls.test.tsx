// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AccountSettings, PlanAndBillingPane } from "../account-settings";
import {
  BillingError,
  liveBilling,
  type CheckoutRequest,
} from "../billing/billing-api";
import { BillingView } from "../billing/billing-view";
import { useBillingAccount } from "../billing/use-billing-account";
import type { Checkout } from "../billing/contract";
import {
  fixtureBilling,
  fixtureProviderReports,
  resetFixtureBilling,
} from "../review-fixture/plans/fixture-billing";
import { WorkspaceAccessContext } from "../workspace-access";
import { openHostedCheckout } from "./hosted-checkout";
import { notify } from "../notice-center";
import { PlansPurchase } from "./plans-purchase";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("../notice-center", () => ({
  notify: vi.fn(),
  dismissNotice: vi.fn(),
}));
vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: ReactNode }) => (
    <main>{children}</main>
  ),
}));
vi.mock("./hosted-checkout", () => ({
  openHostedCheckout: vi.fn(async () => "dismissed"),
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) =>
      b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  )!;
const click = (label: string) => act(async () => button(label).click());
async function render(node: ReactNode, tenantId = "fictional-workspace") {
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: {
            personId: "fictional-person",
            sessionId: "fictional-session",
            tenantId,
          },
          retry: () => {},
        }}
      >
        {node}
      </WorkspaceAccessContext.Provider>,
    ),
  );
}
async function activeSubscription() {
  const checkout = await fixtureBilling.checkout(
    {
      kind: "subscription",
      account: "personal",
      planKey: "personal",
      interval: "month",
      seats: 1,
    },
    "fictional-subscription",
  );
  fixtureProviderReports(checkout.order.orderId, "paid");
}
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  resetFixtureBilling();
  vi.clearAllMocks();
  vi.mocked(openHostedCheckout).mockReset().mockResolvedValue("dismissed");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 404 })),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const testBanner = "Test payment · no money moves";
const hostedFor = (provider: "fake" | "razorpay"): Checkout["hosted"] => ({
  provider,
  kind: provider === "fake" ? "redirect" : "client_sdk",
  url:
    provider === "fake"
      ? "https://fictional-api.example/v1/payments/fake/checkout/fictional-order?token=fictional%2Btoken"
      : null,
  params:
    provider === "fake"
      ? { reference: "fictional-reference" }
      : { key_id: "fictional-public-key", order_ref: "fictional-order" },
  expiresAt: null,
});

it.each([
  ["fake", false],
  ["razorpay", false],
  ["fake", true],
  ["razorpay", true],
] as const)(
  "plans reviews %s checkout (quoted: %s) before handing off the server response",
  async (provider, quoted) => {
    const checkout = vi.fn(async (request: CheckoutRequest, key: string) => ({
      ...(await fixtureBilling.checkout(request, key)),
      hosted: hostedFor(provider),
    }));
    const quote = quoted
      ? {
          selection: {
            planKey: "personal",
            interval: "month" as const,
            seats: 1,
          },
          subtotalPaise: 249900,
          gstPaise: 0,
          totalPaise: 249900,
          renewsAt: "2026-11-04T00:00:00.000Z",
        }
      : null;
    await render(
      <PlansPurchase client={{ ...fixtureBilling, checkout }} quote={quote} />,
    );
    await click("Get Personal");
    expect(host.textContent).not.toContain(testBanner);
    expect(button("Review total")).toBeDefined();
    expect(button("Review total with Razorpay")).toBeUndefined();
    expect(button("Pay ₹2,499 with Razorpay")).toBeUndefined();
    if (quoted) expect(host.textContent).toContain("4 Nov 2026 · ₹2,499");
    expect(checkout).not.toHaveBeenCalled();
    expect(openHostedCheckout).not.toHaveBeenCalled();
    await click("Review total");
    await act(async () => {
      await checkout.mock.results[0].value;
    });
    expect(openHostedCheckout).not.toHaveBeenCalled();
    const prepared = await checkout.mock.results[0].value;
    expect(prepared.order.mode).toBe("test");
    expect(host.textContent?.includes(testBanner)).toBe(provider === "fake");
    expect(host.textContent?.includes("Paid securely through Razorpay")).toBe(
      provider !== "fake",
    );
    vi.mocked(openHostedCheckout).mockResolvedValueOnce("left");
    await click(
      provider === "fake"
        ? "Continue to test payment"
        : "Pay ₹2,499 with Razorpay",
    );
    expect(checkout).toHaveBeenCalledTimes(1);
    expect(openHostedCheckout).toHaveBeenCalledWith(
      prepared.hosted,
      prepared.order.orderId,
    );
    expect(push).not.toHaveBeenCalled();
    await click("Close checkout");
    await click("Get Personal");
    expect(host.textContent).not.toContain(testBanner);
  },
);

it.each(["fake", "razorpay"] as const)(
  "Settings top-ups review %s checkout before handing off the server response",
  async (provider) => {
    await activeSubscription();
    const checkout = vi
      .spyOn(liveBilling, "checkout")
      .mockImplementation(async (request, key) => ({
        ...(await fixtureBilling.checkout(request, key)),
        hosted: hostedFor(provider),
      }));
    await render(<AccountSettings billing={{ status: "ready" }} />);
    await click("Plan & billing");
    await click("Top up 100 min");
    expect(host.textContent).not.toContain(testBanner);
    expect(button("Review total")).toBeDefined();
    expect(button("Review total with Razorpay")).toBeUndefined();
    expect(checkout).not.toHaveBeenCalled();
    expect(openHostedCheckout).not.toHaveBeenCalled();
    await click("Review total");
    await act(async () => {
      await checkout.mock.results[0].value;
    });
    expect(openHostedCheckout).not.toHaveBeenCalled();
    const prepared = await checkout.mock.results[0].value;
    expect(prepared.order.mode).toBe("test");
    expect(host.textContent?.includes(testBanner)).toBe(provider === "fake");
    vi.mocked(openHostedCheckout).mockResolvedValueOnce("left");
    await click(
      provider === "fake"
        ? "Continue to test payment"
        : "Pay ₹299 with Razorpay",
    );
    expect(checkout).toHaveBeenCalledTimes(1);
    expect(openHostedCheckout).toHaveBeenCalledWith(
      prepared.hosted,
      prepared.order.orderId,
    );
    expect(push).not.toHaveBeenCalled();
  },
);

it("shell Back and Close leave plans; drawer Close only dismisses checkout", async () => {
  await render(<PlansPurchase client={fixtureBilling} />);
  await click("Back to Sales XRay");
  await click("Close");
  expect(push.mock.calls).toEqual([["/"], ["/"]]);
  push.mockClear();
  await click("Get Personal");
  await click("Close checkout");
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(push).not.toHaveBeenCalled();
});

it("goes back to the page that opened the plans", async () => {
  const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
  vi.stubGlobal("navigation", {
    currentEntry: { index: 1 },
    entries: () => [
      { url: `${window.location.origin}/settings/plan` },
      { url: `${window.location.origin}/plans` },
    ],
  });
  try {
    await render(<PlansPurchase client={fixtureBilling} />);
    await click("Back to Sales XRay");
    expect(back).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(globalThis, "navigation");
    back.mockRestore();
  }
});

it("contains drawer focus, makes the background inert, and restores it on Escape", async () => {
  await render(<PlansPurchase client={fixtureBilling} />);
  const trigger = button("Get Personal");
  trigger.focus();
  await click("Get Personal");
  const panel = host.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(document.activeElement).toBe(panel);
  expect(trigger.closest("[inert]")).not.toBeNull();
  const first = button("Close checkout");
  const last = button("Cancel");
  last.focus();
  await act(async () =>
    last.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Tab",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(document.activeElement).toBe(first);
  await act(async () =>
    first.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Tab",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(document.activeElement).toBe(last);
  await act(async () =>
    panel.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(trigger.closest("[inert]")).toBeNull();
});

it("Settings reviews the server total, retains uncertain retries, and prevents duplicate requests", async () => {
  await activeSubscription();
  let resolve!: (checkout: Checkout) => void;
  const checkout = vi
    .spyOn(liveBilling, "checkout")
    .mockRejectedValueOnce(new Error("uncertain"))
    .mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
  await render(<AccountSettings billing={{ status: "ready" }} />);
  await click("Plan & billing");
  await click("Top up 100 min");
  await click("Review total");
  expect(openHostedCheckout).not.toHaveBeenCalled();
  await act(async () => {
    button("Review total").click();
    button("Review total").click();
  });
  expect(checkout).toHaveBeenCalledTimes(2);
  expect(checkout.mock.calls[0][1]).toBe(checkout.mock.calls[1][1]);
  const request = checkout.mock.calls[1][0];
  const prepared = await fixtureBilling.checkout(
    request,
    checkout.mock.calls[1][1],
  );
  await act(async () =>
    resolve({
      ...prepared,
      order: {
        ...prepared.order,
        amount: { ...prepared.order.amount, minor: 35000 },
      },
    }),
  );
  expect(host.textContent).toContain("Total confirmed");
  expect(openHostedCheckout).not.toHaveBeenCalled();
  vi.mocked(openHostedCheckout).mockRejectedValueOnce(
    new Error("provider unavailable"),
  );
  await click("Pay ₹350 with Razorpay");
  expect(push).not.toHaveBeenCalled();
  await click("Pay ₹350 with Razorpay");
  expect(checkout).toHaveBeenCalledTimes(2);
  expect(openHostedCheckout).toHaveBeenCalledTimes(2);
  expect(openHostedCheckout).toHaveBeenCalledWith(
    prepared.hosted,
    prepared.order.orderId,
  );
  expect(push).toHaveBeenCalledWith(
    expect.stringContaining(prepared.order.orderId),
  );
});

it("rejects a pending Settings top-up after workspace identity changes", async () => {
  await activeSubscription();
  let resolve!: (checkout: Checkout) => void;
  const checkout = vi.spyOn(liveBilling, "checkout").mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const screen = <AccountSettings billing={{ status: "ready" }} />;
  await render(screen);
  await click("Plan & billing");
  await click("Top up 100 min");
  await click("Review total");
  await render(screen, "other-fictional-workspace");
  const prepared = await fixtureBilling.checkout(
    checkout.mock.calls[0][0],
    checkout.mock.calls[0][1],
  );
  await act(async () => resolve(prepared));
  expect(host.textContent).not.toContain("Total confirmed");
  expect(openHostedCheckout).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();
});

it("offers no Resume action on either cancelled-subscription screen", async () => {
  const checkout = await fixtureBilling.checkout(
    {
      kind: "subscription",
      account: "personal",
      planKey: "personal",
      interval: "month",
      seats: 1,
    },
    "fictional",
  );
  fixtureProviderReports(checkout.order.orderId, "paid");
  const subs = await fixtureBilling.readSubscriptions("personal");
  subs.current = { ...subs.current!, cancelAtPeriodEnd: true };
  await render(
    <>
      <BillingView subs={subs} status="ready" />
      <PlanAndBillingPane
        subs={subs}
        status="ready"
        allowance={{ state: "error" }}
        onRetry={() => {}}
      />
    </>,
  );
  expect(host.textContent).not.toContain("Resume renewal");
  expect(host.textContent).toContain("Cancels at period end");
});

function SettingsBilling({ client }: { client: typeof fixtureBilling }) {
  return <AccountSettings billing={useBillingAccount(true, client)} />;
}

it.each([false, true])(
  "shows a dash for missing renewal and document values (cancelled: %s)",
  async (cancelAtPeriodEnd) => {
    await activeSubscription();
    const subs = await fixtureBilling.readSubscriptions("personal");
    subs.current = {
      ...subs.current!,
      cancelAtPeriodEnd,
      renewsAt: null,
      currentPeriod: null,
    };
    await render(
      <PlanAndBillingPane
        subs={subs}
        status="ready"
        allowance={{
          state: "ready",
          value: {
            allowance_seconds: 3600,
            committed_seconds: 0,
            available_seconds: 3600,
          },
        }}
        onRetry={() => {}}
        documents={[
          {
            id: "fictional-document",
            createdAt: "2026-10-04T00:00:00Z",
            description: "Fictional invoice",
            amount: subs.current.amount,
            status: "Issued",
            invoiceHref: null,
            receiptHref: null,
          },
        ]}
      />,
    );
    // Summary first (sx-redesign board, pick 07 C): no renewal date is said
    // when there is none, never a made-up one.
    expect(host.textContent).not.toContain("Renews");
    expect(host.textContent).not.toContain("Access until 1");
    expect(host.textContent).not.toMatch(/unavailable/i);
  },
);

it("Settings keeps a paid subscription usable when only invoice reads fail", async () => {
  await activeSubscription();
  await render(
    <SettingsBilling
      client={{
        ...fixtureBilling,
        readInvoices: async () => {
          throw new Error("invoice outage");
        },
      }}
    />,
  );
  await click("Plan & billing");
  for (
    let i = 0;
    i < 100 && (!button("Cancel renewal") || button("Cancel renewal").disabled);
    i++
  )
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(button("Cancel renewal").disabled).toBe(false);
  expect(host.textContent).toContain("Personal");
  expect(host.textContent).toContain("Invoices are unavailable right now");
  expect(vi.mocked(notify)).toHaveBeenCalledWith(
    expect.objectContaining({
      id: "settings-read-error",
      message: expect.stringMatching(/your invoices/i),
    }),
  );
  expect(host.textContent).not.toContain("No invoices or receipts yet");
});

it("renders authoritative renewal date and amount when quote exists on live PlansPurchase", async () => {
  const quote = {
    selection: { planKey: "personal", interval: "month" as const, seats: 1 },
    subtotalPaise: 249900,
    gstPaise: 0,
    totalPaise: 249900,
    renewsAt: "2026-11-04T00:00:00.000Z",
  };
  await render(<PlansPurchase client={fixtureBilling} quote={quote} />);
  await click("Get Personal");
  expect(host.textContent).toContain("4 Nov 2026 · ₹2,499");
  expect(host.textContent).not.toContain("Confirmed after payment");
});

it("shows Enterprise as Talk to us while the plans load, never a price", async () => {
  await render(
    <PlansPurchase
      client={{ ...fixtureBilling, readPlans: () => new Promise(() => {}) }}
    />,
  );
  const enterprise = host.querySelector('[data-plan="enterprise"]')!;
  expect(enterprise.textContent).toContain("Talk to us");
  expect(enterprise.textContent).not.toContain("₹");
  expect(button("Get Enterprise")).toBeUndefined();
  expect(button("Get Personal")).toBeDefined();
});

it("confirms renewal at checkout when no server quote exists", async () => {
  await render(<PlansPurchase client={fixtureBilling} />);
  await click("Get Personal");
  const row = [...host.querySelectorAll("dt")].find(
    (node) => node.textContent === "Next renewal",
  )!.parentElement!;
  expect(row.textContent).toBe("Next renewalConfirmed after payment");
  expect(row.textContent).not.toContain("₹0");
});

// Plans and prices are for whoever pays (roles.ts "billing.view"): a Seller of
// an organisation who opens /plans reads one calm line, with nothing to buy.
it("shows an organisation's owner its seats with billing, and a seller none", async () => {
  // The owner's bug 185 (6 Nov 2026): seats are managed with billing, not on Team.
  const seats = {
    paid_seats: 0,
    complimentary_seats: 4,
    total_seats: 4,
    active_members: 2,
    pending_invites: 1,
    seats_available: 1,
    can_buy: true,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown) =>
      String(url).includes("/v1/organisation/seats")
        ? new Response(JSON.stringify(seats), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        : new Response("{}", { status: 404 }),
    ),
  );
  const pane = (role: "owner" | "member") => (
    <WorkspaceAccessContext.Provider
      value={{
        status: "ready",
        authenticated: true,
        context: {
          personId: "fictional-person",
          sessionId: "fictional-session",
          tenantId: "fictional-workspace",
        },
        workspaces: [
          {
            tenant_id: "fictional-workspace",
            kind: "organisation",
            name: "Fictional Homes",
            role,
            sales_xray_enabled: true,
          },
        ],
        retry: () => {},
      }}
    >
      <PlanAndBillingPane
        status="ready"
        allowance={{ state: "error" }}
        onRetry={() => {}}
      />
    </WorkspaceAccessContext.Provider>
  );
  try {
    await act(async () => root.render(pane("owner")));
    await vi.waitFor(() =>
      expect(host.textContent).toContain("3 of 4 seats taken"),
    );
    await act(async () => root.render(pane("member")));
    expect(host.textContent).not.toContain("seats taken");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("shows a Seller of an organisation no plans, prices or buttons to pay", async () => {
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: {
            personId: "fictional-person",
            sessionId: "fictional-session",
            tenantId: "fictional-workspace",
          },
          workspaces: [
            {
              tenant_id: "fictional-workspace",
              kind: "organisation",
              name: "Fictional Homes",
              role: "member",
              sales_xray_enabled: true,
            },
          ],
          retry: () => {},
        }}
      >
        <PlansPurchase client={fixtureBilling} />
      </WorkspaceAccessContext.Provider>,
    ),
  );
  expect(host.querySelector('[role="status"]')?.textContent).toBe(
    "Only your organisation's owner can see billing.",
  );
  expect(host.textContent).not.toContain("₹");
  expect(button("Get Personal")).toBeUndefined();
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

it("Settings treats subscription and invoice 404 as billing-off when canonical reads succeed", async () => {
  await render(
    <SettingsBilling
      client={{
        ...fixtureBilling,
        readSubscriptions: async () => {
          throw new BillingError(404, null, "Not found");
        },
        readInvoices: async () => {
          throw new BillingError(404, null, "Not found");
        },
      }}
    />,
  );
  await click("Plan & billing");
  expect(host.textContent).not.toContain(
    "We couldn't load your plan details right now.",
  );
  expect(host.textContent).toContain("Choose a plan");
  expect(host.textContent).not.toContain("Cancel renewal");
});

it("Settings retains error state when canonical plan or usage reads return 404", async () => {
  await render(
    <SettingsBilling
      client={{
        ...fixtureBilling,
        readMePlan: async () => {
          throw new BillingError(404, null, "Not found");
        },
      }}
    />,
  );
  await click("Plan & billing");
  expect(host.textContent).toContain(
    "We couldn't load your plan details right now.",
  );
  expect(vi.mocked(notify)).toHaveBeenCalledWith(
    expect.objectContaining({
      id: "settings-read-error",
      message: expect.stringMatching(/your plan details/i),
      action: expect.objectContaining({ label: "Try again" }),
    }),
  );
});

it("Settings retains error state on subscription 5xx server failure", async () => {
  await render(
    <SettingsBilling
      client={{
        ...fixtureBilling,
        readSubscriptions: async () => {
          throw new BillingError(500, null, "Server error");
        },
      }}
    />,
  );
  await click("Plan & billing");
  expect(host.textContent).toContain(
    "We couldn't load your plan details right now.",
  );
  expect(vi.mocked(notify)).toHaveBeenCalledWith(
    expect.objectContaining({
      id: "settings-read-error",
      message: expect.stringMatching(/your plan details/i),
      action: expect.objectContaining({ label: "Try again" }),
    }),
  );
});
