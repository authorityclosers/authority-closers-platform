// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { inApp, iPhoneApp, replace } = vi.hoisted(() => ({
  inApp: { value: false },
  iPhoneApp: { value: false },
  replace: vi.fn(),
}));
vi.mock("../in-app-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../in-app-client")>()),
  useInApp: () => inApp.value,
  useIPhoneApp: () => iPhoneApp.value,
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => "/settings/payments",
  useRouter: () => ({ replace }),
}));
vi.mock("../settings/payments", () => ({
  PaymentsSection: () => <p>Payments page</p>,
}));

import { SettingsSectionView } from "../settings/sections";
import { SettingsShell } from "../settings/settings-shell";
import { manageNav } from "../shell/calm/manage-nav";
import { withoutPaymentWords } from "./payments-here";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  inApp.value = false;
  iPhoneApp.value = false;
  replace.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const show = () =>
  act(async () =>
    root.render(
      <SettingsShell>
        <SettingsSectionView id="payments" />
      </SettingsShell>,
    ),
  );

// Neither store's privacy answers for the apps name this data (19 Dec 2026).
describe("payments and the phone apps", () => {
  it("shows the Payments page everywhere else", async () => {
    await show();
    expect(host.querySelector("h1")?.textContent).toBe("Payments");
    expect(host.textContent).toContain("Payments page");
    expect(replace).not.toHaveBeenCalled();
  });

  it.each([
    ["Android", inApp],
    ["iPhone", iPhoneApp],
  ])("opens Settings in the %s app, and lists no Payments", async (_, app) => {
    app.value = true;
    await show();
    expect(host.textContent).not.toMatch(/payment|razorpay/i);
    expect(replace).toHaveBeenCalledWith("/settings");
  });

  it("leaves Payments out of the side panel there only", () => {
    const names = (app: boolean) =>
      manageNav({
        kind: "organisation",
        role: "owner",
        inApp: app,
      }).flatMap((group) => group.items.map((item) => item.label));
    expect(names(false)).toContain("Payments");
    expect(names(true)).not.toContain("Payments");
  });

  it("leaves a payment's words out of a lead's history there only", () => {
    const lead = {
      events: [
        { kind: "note", note: "Payment confirmed: ₹199", payment: true },
        { kind: "stage", note: "Payment confirmed: ₹199", payment: true },
        { kind: "note", note: "Call after six", payment: false },
      ],
    };
    expect(withoutPaymentWords(lead, false)).toBe(lead);
    expect(withoutPaymentWords(lead, true).events).toEqual([
      { kind: "stage", note: null, payment: true },
      { kind: "note", note: "Call after six", payment: false },
    ]);
    expect(withoutPaymentWords([1], true)).toEqual([1]);
  });

  it("leaves it out of Search and Activity there too", () => {
    const paid = { event: { kind: "note", note: "₹199", payment: true } };
    const said = { event: { kind: "note", note: "Call back", payment: false } };
    expect(withoutPaymentWords({ notes: [paid, said] }, true)).toEqual({
      notes: [said],
    });
    expect(
      withoutPaymentWords({ items: [paid, said], next_before: null }, true),
    ).toEqual({ items: [said], next_before: null });
  });

  it("tells the apps whether Won is open, never what was paid", () => {
    const payments = {
      received_minor: 19900,
      count: 1,
      waiting: 1,
      won_locked: true,
    };
    expect(withoutPaymentWords({ payments }, false)).toEqual({ payments });
    expect(withoutPaymentWords({ payments }, true)).toEqual({
      payments: { received_minor: 0, count: 0, waiting: 0, won_locked: true },
    });
  });

  it("knows the Android app by the name it sends, and a phone browser without it", () => {
    const lead = { events: [{ kind: "note", note: "₹199", payment: true }] };
    const agent = vi.spyOn(navigator, "userAgent", "get");
    agent.mockReturnValue("Mozilla/5.0 (Linux; Android 15) Chrome/141.0");
    expect(withoutPaymentWords(lead)).toBe(lead);
    agent.mockReturnValue(
      "Mozilla/5.0 (Linux; Android 15) Chrome/141.0 SalesXrayApp/1.0",
    );
    expect(withoutPaymentWords(lead).events).toEqual([]);
    agent.mockRestore();
  });
});
