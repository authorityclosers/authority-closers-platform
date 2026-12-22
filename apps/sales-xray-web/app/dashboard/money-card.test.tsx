import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

// The New layout on a computer; off by default.
const desktopUi = vi.hoisted(() => ({ calm: false }));
vi.mock("../shell/calm/desktop-ui", async (original) => ({
  ...(await original<typeof import("../shell/calm/desktop-ui")>()),
  useDesktopUi: () => desktopUi.calm,
}));

import {
  WorkspaceAccessProvider,
  type WorkspaceAccessValue,
} from "../workspace-access";
import { resetHomeReads } from "./home-load";
import type { FloorSide } from "./home-side";
import {
  CLOSE_RATE,
  DEFAULT_DEAL,
  MoneyCard,
  moneyIn,
  moneySize,
} from "./money-card";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Made-up counts: 40 not connected (6 of them late), 30 interested (4 late),
// 20 in follow-up (10 late), 3 new ones late as well.
const ALL = {
  new: 50,
  not_connected: 40,
  interested: 30,
  follow_up: 20,
  won: 8,
  lost: 9,
};
const LATE = { new: 3, not_connected: 6, interested: 4, follow_up: 10 };

it("counts each lead once: a late one is slipping, no longer coming", () => {
  expect(CLOSE_RATE).toBe(0.05);
  expect(DEFAULT_DEAL).toBe(100_000);
  expect(moneyIn({ all: ALL, late: LATE }, null)).toEqual({
    deal: 100_000,
    // 40 not connected + the 17 late ones that are not among them.
    slipping: { worth: 285_000, leads: 57, notConnected: 40, late: 23 },
    // 50 interested or in follow-up, less the 14 of them that are late.
    coming: { worth: 180_000, leads: 36, interested: 30, followUp: 20 },
  });
});

it("uses the workspace's typical deal once it is set, and never goes below zero", () => {
  expect(moneyIn({ all: ALL, late: LATE }, 50_000).slipping.worth).toBe(
    142_500,
  );
  expect(moneyIn({ all: {}, late: {} }, 0).deal).toBe(DEFAULT_DEAL);
  const odd = moneyIn({ all: { follow_up: -2 }, late: { follow_up: 4 } }, null);
  expect(odd.coming).toEqual({
    worth: 0,
    leads: 0,
    interested: 0,
    followUp: 0,
  });
});

it("draws both amounts at one size, by the longer one", () => {
  expect(moneySize(["₹2.8 L", "₹1.8 L"])).toBeUndefined();
  expect(moneySize(["₹2.8 L", "₹17.4 L"])).toBe("mid");
  expect(moneySize(["₹45,000", "₹123.4 Cr"])).toBe("long");
});

let root: Root;
let host: HTMLDivElement;
let asked: { path: string; init?: RequestInit }[];
const targets = {
  month: "2026-12-01",
  currency: "INR",
  organisation: null,
  sellers: [],
  sellers_set_own: true,
  typical_deal: null as number | null,
  revision: 4,
  can_manage: true,
};

function answer(
  all: Record<string, number> | null,
  mine: Partial<typeof targets> = {},
) {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input);
      asked.push({ path, init });
      if (path.endsWith("/revenue/targets"))
        return new Response(JSON.stringify({ ...targets, ...mine }));
      if (path.endsWith("/revenue/settings")) {
        const sent = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({
            ...targets,
            ...mine,
            typical_deal: sent.typical_deal,
            revision: 5,
          }),
        );
      }
      if (!all) return new Response("{}", { status: 500 });
      return new Response(
        JSON.stringify({
          leads: [],
          total: 0,
          next_offset: null,
          stage_counts: path.includes("due=late") ? LATE : all,
        }),
      );
    }),
  );
}

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1)
    await act(async () => new Promise((done) => setTimeout(done, 0)));
};
const draw = async (side: FloorSide = "all") => {
  await act(async () => root.render(<MoneyCard side={side} />));
  await settle();
};
/** The counts asked for, in order. */
const lists = () =>
  asked.map(({ path }) => path).filter((path) => path.includes("/leads?"));
const cells = () =>
  Array.from(host.querySelectorAll("[data-cell]"), (cell) => [
    cell.getAttribute("data-cell"),
    cell.querySelector("b")?.textContent,
    cell.querySelector("a")?.getAttribute("href") ?? null,
  ]);

beforeEach(() => {
  asked = [];
  desktopUi.calm = false;
  resetHomeReads();
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("says what is slipping and what can still come, and every count opens its own list", async () => {
  answer(ALL);
  await draw();
  expect(host.textContent).toContain("₹2.9 LSlipping away");
  expect(host.textContent).toContain("₹1.8 LCan still come");
  expect(host.textContent).toContain("Estimate · 5 wins in 100, ₹1 L a win");
  expect(cells()).toEqual([
    ["not_connected", "40", "/leads?tab=all&stage=not_connected&side=all"],
    ["late", "23", "/leads?tab=all&due=late&side=all"],
    ["interested", "30", "/leads?tab=all&stage=interested&side=all"],
    ["follow_up", "20", "/leads?tab=all&stage=follow_up&side=all"],
  ]);
});

it("reads and opens the lead type Home shows", async () => {
  answer(ALL);
  await draw("cold");
  // The late ones as their list asks for them: To Call's, no test lead in it.
  expect(lists()).toEqual([
    "/v1/lead-desk/leads?scope=team&side=cold&offset=100000",
    "/v1/lead-desk/leads?scope=team&side=cold&due=late&view=to_call&offset=100000",
  ]);
  expect(cells()[0]?.[2]).toBe("/leads?tab=all&stage=not_connected&side=cold");
});

// 22 Dec 2026: "Overdue 40" stood over a list of 12.
it("counts what the New layout's lists show on a computer: no older leads", async () => {
  desktopUi.calm = true;
  answer(ALL);
  await draw();
  expect(lists()).toEqual([
    "/v1/lead-desk/leads?scope=team&fresh=1&offset=100000",
    "/v1/lead-desk/leads?scope=team&due=late&view=to_call&fresh=1&offset=100000",
  ]);
  // The other layout's count is its own: it is asked for, never borrowed.
  asked = [];
  desktopUi.calm = false;
  await draw();
  expect(lists()).toEqual([
    "/v1/lead-desk/leads?scope=team&offset=100000",
    "/v1/lead-desk/leads?scope=team&due=late&view=to_call&offset=100000",
  ]);
});

it("holds its place while it counts, and leaves it when the read fails", async () => {
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  await draw();
  const card = () => host.querySelector("[data-money]");
  expect(card()?.getAttribute("aria-busy")).toBe("true");
  expect(card()?.querySelectorAll("a")).toHaveLength(0);

  await act(async () => root.render(null));
  resetHomeReads();
  answer(null);
  await draw();
  expect(card()).toBeNull();
});

// Revenue leakage is a company's report on everybody's leads: from there on it
// says why and how much, and holds what one sale is worth.
it.each(["owner", "manager"] as const)(
  "opens Revenue leakage from the title and from the estimate's line (%s)",
  async (role) => {
    answer(ALL);
    const access: WorkspaceAccessValue = {
      status: "ready",
      authenticated: true,
      context: { personId: "p", sessionId: "s", tenantId: "org-one" },
      workspaces: [
        {
          tenant_id: "org-one",
          kind: "organisation",
          name: "Fictional Company",
          role,
          sales_xray_enabled: true,
        },
      ],
      retry: () => {},
    };
    await act(async () =>
      root.render(
        <WorkspaceAccessProvider value={access}>
          <MoneyCard side="all" />
        </WorkspaceAccessProvider>,
      ),
    );
    await settle();
    const title = host.querySelector(
      '[data-sx-feature="home_money_open_leakage"]',
    );
    expect(title?.getAttribute("href")).toBe("/reports/leakage");
    expect(title?.textContent).toBe("Money in your leads");
    // The figures are an estimate of their own: they open nothing.
    const card = host.querySelector("[data-money]");
    expect(card?.textContent).toContain("₹2.9 LSlipping away");
    expect(card?.textContent).toContain("₹1.8 LCan still come");
    expect(title?.closest("section")?.querySelectorAll("a")).toHaveLength(6);
    expect(
      host
        .querySelector('[data-sx-feature="home_money_change_deal"]')
        ?.getAttribute("href"),
    ).toBe("/reports/leakage?basis=1&change=1");
    expect(host.textContent).toContain("Estimate · 5 wins in 100, ₹1 L a win");
    // Every count keeps its own list.
    expect(cells()[1]?.[2]).toBe("/leads?tab=all&due=late&side=all");
  },
);

it("keeps the small sheet where there is no Revenue leakage: change what a win is worth, and both figures follow", async () => {
  answer(ALL);
  await draw();
  const change = host.querySelector<HTMLButtonElement>(
    '[data-sx-feature="home_money_change_deal"]',
  )!;
  await act(async () => change.click());
  for (
    let turn = 0;
    turn < 40 && !document.querySelector("dialog input");
    turn += 1
  )
    await act(async () => new Promise((done) => setTimeout(done, 25)));
  const quick = Array.from(document.querySelectorAll("dialog button")).find(
    (button) => button.textContent === "₹2 L",
  ) as HTMLButtonElement;
  await act(async () => quick.click());
  // The figures show what it would make of them before it is saved.
  expect(document.querySelector("dialog dl")?.textContent).toBe(
    "Slipping away₹5.7 LCan still come₹3.6 L",
  );
  // And how they are counted: a late lead is in one of them only.
  expect(document.querySelector("dialog form")?.textContent).toContain(
    "A lead that is late counts once, as slipping.",
  );
  const save = document.querySelector<HTMLButtonElement>(
    '[data-sx-feature="home_money_deal_save"]',
  )!;
  await act(async () => save.click());
  await settle();
  const put = asked.find(({ init }) => init?.method === "PUT")!;
  expect(JSON.parse(String(put.init?.body))).toEqual({
    expected_revision: 4,
    sellers_set_own: true,
    typical_deal: 200_000,
  });
  expect(host.textContent).toContain("₹5.7 LSlipping away");
  expect(host.textContent).toContain("₹2 L a win");
});

it("only says the rule to those who may not change it", async () => {
  answer(ALL, { can_manage: false, typical_deal: 60_000 });
  await draw();
  expect(
    host.querySelector('[data-sx-feature="home_money_change_deal"]'),
  ).toBeNull();
  expect(host.textContent).toContain("Estimate · 5 wins in 100, ₹60,000 a win");
});
