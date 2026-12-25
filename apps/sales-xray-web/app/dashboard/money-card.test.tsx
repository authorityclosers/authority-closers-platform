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
import { MoneyCard, moneySize } from "./money-card";
import { forgetMoneyOpened } from "./money-sum";
import type { RevenueTargets } from "./revenue-client";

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

it("draws both amounts at one size, by the longer one", () => {
  expect(moneySize(["₹2.8 L", "₹1.8 L"])).toBeUndefined();
  expect(moneySize(["₹2.8 L", "₹17.4 L"])).toBe("mid");
  expect(moneySize(["₹45,000", "₹12.35 Cr"])).toBe("long");
  expect(moneySize(["₹1.2 L", "All late"])).toBe("mid");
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
  wins_in_100: null as number | null | undefined,
  one_sale: undefined as RevenueTargets["one_sale"],
  revision: 4,
  can_manage: true,
};

function answer(
  all: Record<string, number> | null,
  mine: Partial<typeof targets> = {},
  late: Record<string, number> = LATE,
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
            wins_in_100: sent.wins_in_100 ?? mine.wins_in_100 ?? null,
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
          stage_counts: path.includes("due=late") ? late : all,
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
  window.localStorage.clear();
  forgetMoneyOpened();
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
  expect(host.textContent).toContain("₹2.85 LSlipping away");
  expect(host.textContent).toContain("₹1.8 LCan still come");
  expect(host.textContent).toContain("Estimate · 5 wins in 100, ₹1 L a win");
  expect(cells()).toEqual([
    [
      "not_connected",
      "40",
      "/leads?tab=all&stage=not_connected&test=none&side=all",
    ],
    ["late", "23", "/leads?tab=all&due=late&side=all"],
    ["interested", "30", "/leads?tab=all&stage=interested&test=none&side=all"],
    ["follow_up", "20", "/leads?tab=all&stage=follow_up&test=none&side=all"],
  ]);
});

it("reads and opens the lead type Home shows", async () => {
  answer(ALL);
  await draw("cold");
  // The late ones as their list asks for them: To Call's, no test lead in it.
  expect(lists()).toEqual([
    "/v1/lead-desk/leads?scope=team&side=cold&test=none&offset=100000",
    "/v1/lead-desk/leads?scope=team&side=cold&due=late&view=to_call&offset=100000",
  ]);
  expect(cells()[0]?.[2]).toBe(
    "/leads?tab=all&stage=not_connected&test=none&side=cold",
  );
});

it("counts and opens its lists as an older server knows them", async () => {
  answer(ALL);
  const ok = fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) =>
      String(input).includes("test=none")
        ? new Response('{"detail":"No"}', { status: 422 })
        : ok(input, init),
    ),
  );
  await draw();
  expect(lists().sort()).toEqual([
    "/v1/lead-desk/leads?scope=team&due=late&view=to_call&offset=100000",
    "/v1/lead-desk/leads?scope=team&offset=100000",
  ]);
  expect(cells()[2]?.[2]).toBe("/leads?tab=all&stage=interested&side=all");
});

// 22 Dec 2026: "Overdue 40" stood over a list of 12.
it("counts what the New layout's lists show on a computer: no older leads", async () => {
  desktopUi.calm = true;
  answer(ALL);
  await draw();
  expect(lists()).toEqual([
    "/v1/lead-desk/leads?scope=team&test=none&fresh=1&offset=100000",
    "/v1/lead-desk/leads?scope=team&due=late&view=to_call&fresh=1&offset=100000",
  ]);
  // The other layout's count is its own: it is asked for, never borrowed.
  asked = [];
  desktopUi.calm = false;
  await draw();
  expect(lists()).toEqual([
    "/v1/lead-desk/leads?scope=team&test=none&offset=100000",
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

const half = (name: "slipping" | "coming") =>
  host.querySelector<HTMLButtonElement>(`button[data-half="${name}"]`)!;
const tap = async (button: HTMLElement) => {
  await act(async () => button.click());
  await settle();
};
/** The open sum as it is written, line by line. */
const sum = () =>
  Array.from(host.querySelectorAll("[data-money-sum] [data-part]"), (part) => [
    part.getAttribute("data-part"),
    part.querySelector("b, strong")?.textContent,
  ]);

it("opens each figure into its sum, one at a time, and closes it again", async () => {
  answer(ALL);
  await draw();
  expect(half("slipping").getAttribute("aria-expanded")).toBe("false");
  expect(sum()).toEqual([]);

  await tap(half("slipping"));
  expect(half("slipping").getAttribute("aria-expanded")).toBe("true");
  expect(sum()).toEqual([
    ["late", "23"],
    ["not_connected", "+ 40"],
    ["twice", "− 6"],
    ["leads", "= 57"],
    ["wins", "× 5 in 100"],
    ["deal", "× ₹1 L"],
    ["worth", "= ₹2.85 L"],
  ]);
  // The lists are rows that open them; the counts they stand for step aside.
  expect(
    Array.from(host.querySelectorAll("[data-money-sum] a"), (link) =>
      link.getAttribute("href"),
    ),
  ).toEqual([
    "/leads?tab=all&due=late&side=all",
    "/leads?tab=all&stage=not_connected&test=none&side=all",
  ]);
  expect(host.querySelector("[data-cell]")?.closest("[inert]")).not.toBeNull();

  await tap(half("coming"));
  expect(half("slipping").getAttribute("aria-expanded")).toBe("false");
  expect(sum()).toEqual([
    ["interested", "30"],
    ["follow_up", "+ 20"],
    ["twice", "− 14"],
    ["leads", "= 36"],
    ["wins", "× 5 in 100"],
    ["deal", "× ₹1 L"],
    ["worth", "= ₹1.8 L"],
  ]);

  await tap(half("coming"));
  expect(half("coming").getAttribute("aria-expanded")).toBe("false");
  expect(host.querySelector("[data-cell]")?.closest("[inert]")).toBeNull();
  expect(host.querySelector("[data-money-sum]")?.closest("[inert]")).not.toBe(
    null,
  );
});

it("says why nothing can still come, and never shows ₹0", async () => {
  answer(
    { not_connected: 9, interested: 8, follow_up: 6, new: 1 },
    {},
    { not_connected: 9, interested: 8, follow_up: 6, new: 1 },
  );
  await draw();
  expect(half("slipping").textContent).toBe("₹1.2 LSlipping away");
  expect(half("coming").textContent).toBe("All lateCan still come");
  await tap(half("coming"));
  const open = host.querySelector("[data-money-sum]")!;
  expect(open.textContent).toContain(
    "All 14 leads are late, so they count under Slipping away.",
  );
  expect(host.textContent).not.toMatch(/₹0(?!\d)/);
  // The way on is to those leads.
  expect(
    Array.from(open.querySelectorAll("a")).at(-1)?.getAttribute("href"),
  ).toBe("/leads?tab=all&due=late&side=all");
});

it("passes a light over the two until one was opened on this device", async () => {
  answer(ALL);
  await draw();
  const hint = () => host.querySelector("[data-hint]");
  expect(hint()).not.toBeNull();
  await tap(half("coming"));
  expect(hint()).toBeNull();
  // The next start of the app on this device knows it.
  await act(async () => root.render(null));
  forgetMoneyOpened();
  await draw();
  expect(hint()).toBeNull();
});

it("closes on Escape and gives the figure the focus back", async () => {
  answer(ALL);
  await draw();
  await tap(half("slipping"));
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
  );
  expect(half("slipping").getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(half("slipping"));
});

// Revenue leakage is a company's report on everybody's leads: it says why and
// what to do.
it.each(["owner", "manager"] as const)(
  "opens Revenue leakage from the title and from the open sum (%s)",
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
    expect(title?.closest("section")?.querySelectorAll("a")).toHaveLength(5);
    await tap(half("slipping"));
    const why = host.querySelector('[data-sx-feature="home_money_why"]');
    expect(why?.textContent).toBe("Why, and what to do");
    expect(why?.getAttribute("href")).toBe("/reports/leakage");
    // Every count keeps its own list.
    expect(cells()[1]?.[2]).toBe("/leads?tab=all&due=late&side=all");
  },
);

const CHANGE = '[data-sx-feature="home_money_change_deal"]';
const openSheet = async () => {
  await tap(half("slipping"));
  await act(async () => host.querySelector<HTMLElement>(CHANGE)!.click());
  for (
    let turn = 0;
    turn < 40 && !document.querySelector("dialog input");
    turn += 1
  )
    await act(async () => new Promise((done) => setTimeout(done, 25)));
};
const press = async (word: string) => {
  const quick = Array.from(document.querySelectorAll("dialog button")).find(
    (button) => button.textContent === word,
  ) as HTMLButtonElement;
  await act(async () => quick.click());
};
const sent = () =>
  JSON.parse(
    String(asked.find(({ init }) => init?.method === "PUT")!.init?.body),
  );
const save = () =>
  tap(document.querySelector('[data-sx-feature="home_money_deal_save"]')!);

it("changes both values of the estimate, and both figures follow", async () => {
  answer(ALL);
  await draw();
  await openSheet();
  await press("₹2 L");
  await press("10");
  // The figures show what it would make of them before it is saved.
  expect(document.querySelector("dialog dl")?.textContent).toBe(
    "Slipping away₹11.4 LCan still come₹7.2 L",
  );
  await save();
  expect(sent()).toEqual({
    expected_revision: 4,
    sellers_set_own: true,
    typical_deal: 200_000,
    wins_in_100: 10,
  });
  expect(host.textContent).toContain("₹11.4 LSlipping away");
  expect(host.textContent).toContain("10 wins in 100, ₹2 L a win");
  expect(sum().slice(-3)).toEqual([
    ["wins", "× 10 in 100"],
    ["deal", "× ₹2 L"],
    ["worth", "= ₹11.4 L"],
  ]);
});

it("asks a server that keeps no share only for what a win is worth", async () => {
  answer(ALL, { wins_in_100: undefined });
  await draw();
  await openSheet();
  expect(document.querySelectorAll("dialog input")).toHaveLength(1);
  await press("₹50,000");
  await save();
  expect(sent()).toEqual({
    expected_revision: 4,
    sellers_set_own: true,
    typical_deal: 50_000,
  });
});

it("only says the estimate to those who may not change it", async () => {
  answer(ALL, { can_manage: false, typical_deal: 62_500 });
  await draw();
  expect(host.textContent).toContain("Estimate · 5 wins in 100, ₹62,500 a win");
  await tap(half("slipping"));
  expect(host.querySelector(CHANGE)).toBeNull();
  // Not a round lakh: to the rupee, and what the figure above makes of it.
  expect(sum().at(-1)).toEqual(["worth", "= ₹1,78,125about ₹1.78 L"]);
  expect(half("slipping").textContent).toBe("₹1.78 LSlipping away");
});

const from = () =>
  host.querySelector('[data-money-sum] [data-part="deal"] small')?.textContent;

it("counts with the company's own usual sale, and calls a guess a guess", async () => {
  // Nothing known: ₹1 lakh, and it says whose idea that is.
  const none = { sales: 0, can_type: true, stays: false };
  answer(ALL, { one_sale: { amount: null, source: null, ...none } });
  await draw();
  await tap(half("slipping"));
  expect(from()).toBe("Our guess");
  expect(sum().at(-2)).toEqual(["deal", "× ₹1 L"]);

  await act(async () => root.render(null));
  resetHomeReads();
  answer(ALL, {
    typical_deal: 70_000,
    one_sale: { amount: 70_000, source: "typed", ...none },
  });
  await draw();
  await tap(half("slipping"));
  expect(from()).toBe("Your usual sale");
  expect(sum().at(-2)).toEqual(["deal", "× ₹70,000"]);
});

it("tells what the company's own sales say, with the usual sale still there to change", async () => {
  answer(ALL, {
    typical_deal: 70_000,
    one_sale: {
      amount: 58_000,
      source: "own",
      sales: 12,
      can_type: false,
      stays: false,
    },
  });
  await draw();
  await openSheet();
  expect(from()).toBe("Average of your last 12 sales");
  const usual = document.querySelector<HTMLInputElement>(
    '[aria-label="Your usual sale, in rupees"]',
  )!;
  expect(usual.value).toBe("70,000");
  expect(document.querySelector("dialog")?.textContent).toContain(
    "One win is worthAverage of your last 12 sales₹58,000",
  );
  await press("10");
  await save();
  // What was typed once is still there for the day it counts again.
  expect(sent()).toEqual({
    expected_revision: 4,
    sellers_set_own: true,
    typical_deal: 70_000,
    wins_in_100: 10,
  });
});

it("keeps the usual sale typed under the average, and none when it is emptied", async () => {
  const one_sale = {
    amount: 58_000,
    source: "own" as const,
    sales: 12,
    can_type: false,
    stays: false,
  };
  for (const [words, kept] of [
    ["1.5 L", 150_000],
    ["", null],
  ] as const) {
    asked = [];
    answer(ALL, { typical_deal: 70_000, one_sale });
    await draw();
    await openSheet();
    await act(async () => {
      const box = document.querySelector<HTMLInputElement>(
        '[aria-label="Your usual sale, in rupees"]',
      )!;
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(box, words);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await save();
    expect(sent().typical_deal).toBe(kept);
    await act(async () => root.render(null));
    resetHomeReads();
  }
});

it("takes the guess as the company's own once somebody picks it", async () => {
  const one = {
    amount: null,
    source: null,
    sales: 0,
    can_type: true,
    stays: false,
  };
  answer(ALL, { one_sale: one });
  await draw();
  // Only the share: the guess stays ours.
  await openSheet();
  await press("10");
  await save();
  expect(sent().typical_deal).toBeNull();

  await act(async () => root.render(null));
  resetHomeReads();
  asked = [];
  answer(ALL, { one_sale: one });
  await draw();
  await openSheet();
  await press("₹1 L");
  await save();
  expect(sent()).toEqual({
    expected_revision: 4,
    sellers_set_own: true,
    typical_deal: 100_000,
  });
});

it("says nothing of where an amount comes from when that wasn't read", async () => {
  answer(ALL);
  const reads = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) =>
    String(input).endsWith("/revenue/targets")
      ? new Response("{}", { status: 500 })
      : reads(input, init),
  );
  await draw();
  await tap(half("slipping"));
  expect(sum().at(-2)).toEqual(["deal", "× ₹1 L"]);
  expect(from()).toBeUndefined();
});
