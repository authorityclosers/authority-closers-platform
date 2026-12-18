// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => ({ notify: vi.fn(), dismissNotice: vi.fn() }));
vi.mock("../notice-center", () => notices);

import { LeadPaymentsLine, LeadPaymentsSheet } from "../leads/lead-payments";
import { PaymentsSection } from "./payments";
import {
  money,
  stateWords,
  typedAmount,
  type Payment,
  type PaySettings,
} from "./payments-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const LEAD = "00000000-0000-4000-8000-0000000000e1";
const row: Payment = {
  payment_id: "00000000-0000-4000-8000-000000000001",
  lead_id: LEAD,
  lead_name: "Meera Fictional",
  status: "waiting",
  confirmed_by: null,
  amount_minor: 199_00,
  refunded_minor: 0,
  currency: "INR",
  method: "upi",
  reference: "UTR1",
  razorpay_payment_id: null,
  paid_at: "2026-12-19T04:00:00Z",
  test: false,
  payer: null,
  note: null,
  reported_by: "Sales bot",
  decided_by: null,
  can_decide: true,
};
const base: PaySettings = {
  revision: 3,
  won_needs: "nothing",
  auto_won: false,
  min_amount: 1,
  accounts: [],
  can_change: true,
  can_connect: true,
};

let root: Root;
let host: HTMLDivElement;
let sent: { path: string; method: string; body: unknown }[];
let settings: PaySettings;
let refuse: string | null;

beforeEach(() => {
  sent = [];
  refuse = null;
  settings = { ...base };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  notices.notify.mockClear();
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const path = url.replace("/v1/lead-desk/payments", "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    sent.push({ path, method, body });
    const json = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), { status });
    if (method !== "GET" && refuse) return json({ detail: refuse }, 409);
    if (path === "/settings") {
      if (method === "PUT") settings = { ...settings, ...body, revision: 4 };
      return json(settings);
    }
    if (path === "/razorpay")
      return json({
        account: {
          account_id: "a1",
          mode: body.mode,
          url: "https://app.salesxray.in/v1/lead-desk/payments/razorpay/a1",
          razorpay_account: null,
          connected_at: "2026-12-19T04:00:00Z",
          last_event_at: null,
        },
        secret: "fictional-once",
        events: ["payment.captured"],
      });
    if (path.startsWith("/leads/"))
      return json({
        paid: false,
        received_minor: 0,
        waiting: 1,
        rows: [row],
        won_locked: true,
      });
    if (path.endsWith("/decision"))
      return json({ ...row, status: "confirmed" });
    return json({ payments: [row], next_offset: null, waiting: 1, no_lead: 0 });
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settle = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
const button = (words: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.trim() === words,
  );

it("writes money and reads what a person types", () => {
  expect(money(199_00)).toBe("₹199");
  expect(money(1_23_456_50)).toBe("₹1,23,456.50");
  expect(typedAmount("₹1,999.50")).toBe("1999.50");
  for (const bad of ["", "0", "-5", "12.345", "abc"])
    expect(typedAmount(bad)).toBeNull();
});

it("never calls a test, waiting or refunded payment Paid", () => {
  const paid = { ...row, status: "confirmed" as const };
  expect(stateWords(paid).words).toBe("Paid");
  expect(stateWords({ ...paid, test: true }).words).toBe("Test");
  expect(stateWords(row).words).toBe("To check");
  expect(stateWords({ ...paid, refunded_minor: 199_00 }).words).toBe(
    "Refunded",
  );
  expect(stateWords({ ...paid, refunded_minor: 1 }).words).toBe(
    "Part refunded",
  );
});

it("saves who needs a payment, and puts it back when it was refused", async () => {
  await act(async () => root.render(<PaymentsSection />));
  await settle();
  await act(async () => button("Apps")?.click());
  await settle();
  expect(sent.find((item) => item.method === "PUT")?.body).toEqual({
    expected_revision: 3,
    won_needs: "apps",
    auto_won: false,
    min_amount: 1,
  });
  expect(button("Apps")?.getAttribute("aria-pressed")).toBe("true");
  refuse = "Someone changed this. Reload it.";
  await act(async () => button("Everyone")?.click());
  await settle();
  expect(button("Apps")?.getAttribute("aria-pressed")).toBe("true");
  expect(notices.notify).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Not saved", message: refuse }),
  );
});

it("shows the webhook address and the secret once Razorpay is connected", async () => {
  await act(async () => root.render(<PaymentsSection />));
  await settle();
  await act(async () => button("Connect Razorpay")?.click());
  await settle();
  expect(sent.find((item) => item.path === "/razorpay")?.body).toEqual({
    mode: "live",
  });
  expect(host.textContent).toContain("payments/razorpay/a1");
  expect(host.textContent).toContain("fictional-once");
});

it("offers no change to someone who may not make one", async () => {
  settings = { ...base, can_change: false };
  await act(async () => root.render(<PaymentsSection />));
  await settle();
  expect(button("Everyone")).toBeUndefined();
  expect(button("Connect Razorpay")).toBeUndefined();
  expect(
    host.querySelector<HTMLInputElement>('input[role="switch"]')?.disabled,
  ).toBe(true);
});

it("confirms a payment that waits", async () => {
  await act(async () => root.render(<PaymentsSection />));
  await settle();
  await act(async () => button("Received")?.click());
  await settle();
  expect(sent.find((item) => item.path.endsWith("/decision"))?.body).toEqual({
    decision: "confirm",
  });
});

it("says on the lead that Won waits for the money", async () => {
  const open = vi.fn();
  const line = {
    received_minor: 0,
    count: 0,
    waiting: 0,
    won_locked: true,
  };
  await act(async () =>
    root.render(<LeadPaymentsLine payments={line} onOpen={open} />),
  );
  expect(host.textContent).toContain("Won needs a confirmed payment");
  await act(async () => host.querySelector("button")?.click());
  expect(open).toHaveBeenCalledOnce();
  await act(async () =>
    root.render(<LeadPaymentsLine payments={null} onOpen={open} />),
  );
  expect(host.textContent).toBe("");
});

it("a seller's payment is sent for a check, not called received", async () => {
  await act(async () =>
    root.render(
      <LeadPaymentsSheet
        open
        leadId={LEAD}
        canRecord
        confirms={false}
        onClose={() => undefined}
        onChanged={() => undefined}
      />,
    ),
  );
  await settle();
  expect(button("Money received")).toBeUndefined();
  const save = button("Send for a check");
  expect(save?.disabled).toBe(true);
  const amount = document.querySelector<HTMLInputElement>(
    '[data-sx-feature="lead_payments_amount"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(amount),
      "value",
    )?.set?.call(amount, "199");
    amount.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Send for a check")?.click());
  await settle();
  expect(
    sent.find((item) => item.method === "POST" && item.path.includes(LEAD))
      ?.body,
  ).toMatchObject({ amount: "199", method: "upi" });
});
