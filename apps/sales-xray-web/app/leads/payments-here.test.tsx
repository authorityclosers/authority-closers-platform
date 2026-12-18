// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { iPhoneApp, replace } = vi.hoisted(() => ({
  iPhoneApp: { value: false },
  replace: vi.fn(),
}));
vi.mock("../in-app-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../in-app-client")>()),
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

// Apple has no financial data in the app's App Privacy answers (19 Dec 2026).
describe("payments and the iPhone app", () => {
  it("shows the Payments page everywhere else", async () => {
    await show();
    expect(host.querySelector("h1")?.textContent).toBe("Payments");
    expect(host.textContent).toContain("Payments page");
    expect(replace).not.toHaveBeenCalled();
  });

  it("opens Settings instead, and lists no Payments", async () => {
    iPhoneApp.value = true;
    await show();
    expect(host.textContent).not.toMatch(/payment|razorpay/i);
    expect(replace).toHaveBeenCalledWith("/settings");
  });

  it("leaves Payments out of the side panel there only", () => {
    const names = (iPhone: boolean) =>
      manageNav({
        kind: "organisation",
        role: "owner",
        iPhoneApp: iPhone,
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
});
