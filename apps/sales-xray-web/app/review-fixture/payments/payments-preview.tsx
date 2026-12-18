"use client";

/**
 * Settings › Payments and a lead's money with fictional payments, for
 * screenshots. Its reads are answered here and nothing leaves the browser.
 *
 * - default: Razorpay connected, two payments to check.
 * - `?state=new`: nothing connected yet; `&tap=connect` shows the steps.
 * - `?view=lead`: the lead's line and its sheet, as an owner sees them.
 * - `?view=unpaid`: a lead whose Won waits for the money.
 */

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";

import { AcquisitionShell } from "../../acquisition-shell";
import { LeadPaymentsLine, LeadPaymentsSheet } from "../../leads/lead-payments";
import { PaymentsSection } from "../../settings/payments";
import type { Payment, PaySettings } from "../../settings/payments-client";
import { SettingsShell } from "../../settings/settings-shell";
import { FixtureWorkspace } from "../leads/leads-preview";

const HOOK =
  "https://app.salesxray.in/v1/lead-desk/payments/razorpay/00000000-0000-4000-8000-0000000000d1";
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const payment = (id: number, over: Partial<Payment>): Payment => ({
  payment_id: `00000000-0000-4000-8000-00000000000${id}`,
  lead_id: "00000000-0000-4000-8000-0000000000e1",
  lead_name: "Meera Fictional",
  status: "confirmed",
  confirmed_by: "razorpay",
  amount_minor: 4_999_00,
  refunded_minor: 0,
  currency: "INR",
  method: "upi",
  reference: null,
  razorpay_payment_id: null,
  paid_at: ago(60),
  test: false,
  payer: null,
  note: null,
  reported_by: null,
  decided_by: null,
  can_decide: false,
  ...over,
});

const WAITING = [
  payment(1, {
    status: "waiting",
    confirmed_by: null,
    amount_minor: 60_000_00,
    method: "bank",
    reference: "UTR 433219870011",
    reported_by: "Asha Fictional",
    can_decide: true,
  }),
  payment(2, {
    status: "waiting",
    confirmed_by: null,
    amount_minor: 199_00,
    lead_name: "Venkataraghavan Subramaniam Fictional",
    reported_by: "Sales bot",
    paid_at: ago(26 * 60),
    can_decide: true,
  }),
];
const NO_LEAD = [
  payment(3, {
    lead_id: null,
    lead_name: null,
    payer: "r•••@example.com",
    razorpay_payment_id: "pay_Fictional00001",
  }),
];
const PAID = [
  payment(4, { razorpay_payment_id: "pay_Fictional00002" }),
  payment(5, { amount_minor: 1_250_50, refunded_minor: 500_00 }),
  payment(6, { test: true, amount_minor: 100_00 }),
];

function install() {
  if (typeof window === "undefined") return true;
  const earlier = window.fetch.bind(window);
  const fresh =
    new URLSearchParams(window.location.search).get("state") === "new";
  let settings: PaySettings = {
    revision: 1,
    won_needs: fresh ? "nothing" : "apps",
    auto_won: !fresh,
    min_amount: fresh ? 1 : 199,
    accounts: fresh
      ? []
      : [
          {
            account_id: "00000000-0000-4000-8000-0000000000d1",
            mode: "live",
            url: HOOK,
            razorpay_account: "acc_Fictional",
            connected_at: ago(9 * 24 * 60),
            last_event_at: ago(60),
          },
        ],
    can_change: true,
    can_connect: true,
  };
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  window.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const [path, query = ""] = url.replace(/^https?:\/\/[^/]+/, "").split("?");
    const base = "/v1/lead-desk/payments";
    if (!path.startsWith(base)) return earlier(input, init);
    const rest = path.slice(base.length);
    if (rest === "/settings") {
      if (init?.method === "PUT")
        settings = {
          ...settings,
          ...(JSON.parse(String(init.body)) as Partial<PaySettings>),
          revision: settings.revision + 1,
        };
      return json(settings);
    }
    if (rest === "/razorpay")
      return json({
        account: {
          account_id: "00000000-0000-4000-8000-0000000000d1",
          mode: "live",
          url: HOOK,
          razorpay_account: null,
          connected_at: ago(0),
          last_event_at: null,
        },
        secret: "fictional-secret-not-a-real-one-000",
        events: [
          "payment.captured",
          "payment_link.paid",
          "order.paid",
          "refund.processed",
        ],
      });
    if (rest.startsWith("/leads/"))
      return json({
        paid: true,
        received_minor: 5_749_50,
        waiting: 1,
        rows: [WAITING[0], ...PAID],
        won_locked: false,
      });
    const view = new URLSearchParams(query).get("view");
    const rows =
      view === "waiting" ? WAITING : view === "no_lead" ? NO_LEAD : PAID;
    return json({
      payments: fresh ? [] : rows,
      next_offset: null,
      waiting: fresh ? 0 : 2,
      no_lead: fresh ? 0 : 1,
    });
  };
  return true;
}

function Lead({ unpaid }: { unpaid: boolean }) {
  const [open, setOpen] = useState(!unpaid);
  return (
    <>
      <LeadPaymentsLine
        payments={{
          received_minor: unpaid ? 0 : 5_749_50,
          count: unpaid ? 0 : 4,
          waiting: unpaid ? 0 : 1,
          won_locked: unpaid,
        }}
        onOpen={() => setOpen(true)}
      />
      <LeadPaymentsSheet
        open={open}
        leadId="00000000-0000-4000-8000-0000000000e1"
        canRecord
        confirms
        onClose={() => setOpen(false)}
        onChanged={() => undefined}
      />
    </>
  );
}

function Preview() {
  useState(install);
  const query = useSearchParams();
  const view = query.get("view");
  const tap = query.get("tap");
  useEffect(() => {
    if (tap !== "connect") return;
    const timer = window.setTimeout(() => {
      document
        .querySelector<HTMLButtonElement>(
          '[data-sx-feature="settings_payments_connect_live"]',
        )
        ?.click();
    }, 600);
    return () => window.clearTimeout(timer);
  }, [tap]);
  return (
    <AcquisitionShell
      authenticated
      homeHref="/"
      active="account"
      pageName="Settings"
      mobileFit={false}
    >
      {view ? (
        <Lead unpaid={view === "unpaid"} />
      ) : (
        <SettingsShell>
          <PaymentsSection />
        </SettingsShell>
      )}
    </AcquisitionShell>
  );
}

export function PaymentsPreview() {
  return (
    <FixtureWorkspace>
      <Suspense fallback={null}>
        <Preview />
      </Suspense>
    </FixtureWorkspace>
  );
}
