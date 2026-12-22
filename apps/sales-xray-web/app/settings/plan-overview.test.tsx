// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { MePlan } from "../billing/contract";
import { PlanOverview } from "./plan-overview";

vi.mock("./analysis-time", () => ({
  readTeamTime: vi.fn(() => new Promise(() => undefined)),
}));
vi.mock("../organisation/organisation-api", () => ({
  readSeats: vi.fn(() => new Promise(() => undefined)),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-28T06:30:00Z"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

// Owner, 22 Nov 2026: "1 month + 3 hours", whichever comes first.
const plan = (trial: MePlan["trial"]): MePlan => ({
  plan: {
    key: "trial",
    name: !trial?.endsAt
      ? "Trial"
      : trial.days === 15
        ? "15 days free"
        : "1 month free",
  },
  allowance: {
    allowanceSeconds: 10_800,
    committedSeconds: 3000,
    availableSeconds: 7800,
    unlimited: false,
  },
  longestCallSeconds: 3600,
  trial,
});

async function show(mePlan: MePlan, available = 7800) {
  await act(async () =>
    root.render(
      <PlanOverview
        allowance={{
          state: "ready",
          value: {
            allowance_seconds: available > 0 ? 10_800 : 0,
            committed_seconds: 3000,
            available_seconds: available,
          },
        }}
        mePlan={mePlan}
        subs={{ current: null } as never}
        documents={[]}
        status="ready"
        invoicesStatus="ready"
        busy={false}
        packs={[]}
        purchasesAllowed={false}
        plansOnWeb={null}
        seesSeats={false}
      />,
    ),
  );
  return host.textContent ?? "";
}

it("says the free month, its three hours and the days and time left", async () => {
  const text = await show(
    plan({ seconds: 10_800, endsAt: "2026-12-25T07:00:00Z" }),
  );
  expect(text).toContain("1 month free");
  expect(text).toContain("Free for 1 month or 3 hours of call analysis");
  expect(text).toContain("27 days · 2 h 10 min left");
  expect(text).toContain("Free");
  expect(text).not.toContain("No plan yet");
  expect(text).not.toContain("No subscription yet.");
  // A month that started before 25 Nov keeps its month: never "15 days" to them.
  expect(text).not.toMatch(/15\s*days?/i);
});

it("says 15 days or 3 hours for a trial that started from 25 Nov", async () => {
  // Owner, 25 Nov 2026: "fifteen days or three hours, no card, whichever ends".
  const text = await show(
    plan({ seconds: 10_800, endsAt: "2026-12-10T07:00:00Z", days: 15 }),
  );
  expect(text).toContain("15 days free");
  expect(text).toContain("Free for 15 days or 3 hours of call analysis");
  expect(text).toContain("12 days · 2 h 10 min left");
  expect(text).not.toMatch(/1 month/i);
});

it("says which end of the free month came first", async () => {
  vi.setSystemTime(new Date("2026-12-26T06:30:00Z"));
  expect(
    await show(plan({ seconds: 10_800, endsAt: "2026-12-25T07:00:00Z" }), 0),
  ).toContain("Your free trial has ended");
  vi.setSystemTime(new Date("2026-11-28T06:30:00Z"));
  expect(
    await show(plan({ seconds: 10_800, endsAt: "2026-12-25T07:00:00Z" }), 0),
  ).toContain("You've used your 3 free hours");
});

it("promises no month while the trial has no end (trial v1)", async () => {
  const text = await show(plan({ seconds: 10_800, endsAt: null }));
  expect(text).toContain("Free trial · 3 hours of call analysis");
  expect(text).toContain("2 h 10 min left");
  expect(text).not.toContain("1 month");
});

// IA-fix (11 Dec 2026): "Add minutes" looks like the rows around it, which
// open on any click; a click on its words now opens the same top-up as Add.
it("opens the top-up from anywhere on the Add minutes card, once", async () => {
  const bought: string[] = [];
  const pack = {
    key: "topup_500",
    planKey: "organisation",
    title: "Organisation Top-up",
    audience: "Shared pool for your sales team",
    minutes: 500,
    pricePaise: 129900,
    gstInclusive: false,
  };
  const render = (available: number) =>
    act(async () =>
      root.render(
        <PlanOverview
          allowance={{
            state: "ready",
            value: {
              allowance_seconds: 36_000,
              committed_seconds: 0,
              available_seconds: available,
            },
          }}
          mePlan={plan(null)}
          subs={{ current: null } as never}
          documents={[]}
          status="ready"
          invoicesStatus="ready"
          busy={false}
          packs={[pack]}
          onBuyTopUp={(chosen) => bought.push(chosen.key)}
          purchasesAllowed
          plansOnWeb={null}
          seesSeats={false}
        />,
      ),
    );
  await render(30_000);
  const card = host.querySelector<HTMLElement>("#add-minutes")!;
  const add = card.querySelector<HTMLButtonElement>("button")!;
  expect(add.getAttribute("aria-label")).toBe("Top up 500 min");
  // The card's title, its line and its tile each open the top-up.
  for (const part of card.querySelectorAll("span"))
    if (!part.contains(add)) {
      bought.length = 0;
      await act(async () => (part as HTMLElement).click());
      expect(bought).toEqual(["topup_500"]);
    }
  // Its own button still adds, once.
  bought.length = 0;
  await act(async () => add.click());
  expect(bought).toEqual(["topup_500"]);
  // Under 20% left the hero adds minutes: this card has nothing to open.
  await render(3_000);
  bought.length = 0;
  const low = host.querySelector<HTMLElement>("#add-minutes")!;
  expect(low.querySelector("button")).toBeNull();
  await act(async () => low.querySelector("span")!.click());
  expect(bought).toEqual([]);
});

it("says once that there is no plan", async () => {
  const none = plan(null);
  const text = await show({ ...none, plan: { key: "none", name: "No plan" } });
  expect(text.match(/No plan/g)).toHaveLength(1);
  expect(text).not.toContain("No subscription yet");
});
