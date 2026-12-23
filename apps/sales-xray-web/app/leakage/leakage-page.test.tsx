// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  desk: vi.fn(),
  person: "someone",
  search: "",
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    children: React.ReactNode;
  }) => (
    <a {...props} href={href}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/reports/leakage",
  useSearchParams: () => new URLSearchParams(calls.search),
}));
// Parts that load on demand say which one opened and with what.
vi.mock("../ui/late", async () => {
  const { createElement } = await import("react");
  return {
    late: (load: () => unknown) => {
      const from = String(load);
      function StandIn(props: Record<string, unknown>) {
        if (from.includes("leakage-basis") && !props.open) return null;
        const part =
          from.match(/module\.(\w+)/)?.[1] ??
          from.match(/\.(\w+)\s*\)/)?.[1] ??
          "part";
        return createElement("div", {
          "data-part": part,
          "data-of": String(props.reason ?? props.person ?? ""),
          "data-now": String(props.now ?? ""),
        });
      }
      return Object.assign(StandIn, { load: async () => undefined });
    },
  };
});
vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    authenticated: true,
    status: "ready",
    context: { personId: calls.person, tenantId: "company" },
    workspaces: [
      { tenant_id: "company", kind: "organisation", role: "manager" },
    ],
  }),
}));
vi.mock("../leads/leads-client", async (original) => ({
  ...(await original<typeof import("../leads/leads-client")>()),
  deskRequest: (...args: unknown[]) => calls.desk(...args),
}));

import { NO_FILTERS, parseLeakage } from "./leakage-client";
import {
  bubbleRows,
  LeakageRoute,
  LeakageView,
  untilMoney,
} from "./leakage-page";
import { counting, withAmounts } from "./leakage-page-fixture";
import { dateOf } from "./reason-words";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let round = 0;

beforeEach(() => {
  round += 1;
  // Another person each time: what one read keeps is not the next one's.
  calls.person = `person-${round}`;
  calls.search = "";
  calls.desk.mockReset();
  window.history.replaceState(null, "", "/reports/leakage");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.replaceChildren();
});

const view = async (
  value: unknown,
  more: Partial<Parameters<typeof LeakageView>[0]> = {},
) => {
  await act(async () =>
    root.render(
      <LeakageView
        report={parseLeakage(value)}
        filters={NO_FILTERS}
        onFilters={() => {}}
        {...more}
      />,
    ),
  );
};
const part = (at: string) => host.querySelector(`[data-at="${at}"]`);
const links = (at: string) =>
  [...part(at)!.querySelectorAll("a")].map((link) => link.getAttribute("href"));
/** What a screen reader hears: drawings and doubles are left out. */
const heard = (node: Element | null) => {
  const copy = node!.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]'))
    hidden.remove();
  return copy.textContent!.replace(/\s+/gu, " ").trim();
};

it("says one number first, and it is the server's", async () => {
  await view(withAmounts);
  const hero = host.querySelector("section")!;
  expect(hero.getAttribute("aria-label")).toBe("How much more is possible");
  expect(heard(hero)).toBe(
    `₹6.4 Lmore a month₹12 L now₹18.4 L possible21 more salesLeads that came ${dateOf(withAmounts.period.start)} to ${dateOf(withAmounts.period.end)}`,
  );
});

it("says how its number was worked out when it is tapped", async () => {
  await view(withAmounts);
  expect(host.querySelector('[data-part="BasisSheet"]')).toBeNull();
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[data-sx-feature="leakage_hero_basis"]',
      )!
      .click(),
  );
  expect(host.querySelector('[data-part="BasisSheet"]')).not.toBeNull();
});

it("goes from the leads that wait to those leads", async () => {
  await view(counting);
  const to = vi.fn();
  part("now")!.scrollIntoView = to;
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[data-sx-feature="leakage_hero_leads"]',
      )!
      .click(),
  );
  expect(to).toHaveBeenCalled();
  expect(document.activeElement?.closest("[data-at]")).toBe(part("now"));
});

it("is found as it was left: the kind that was picked, and the whole list", async () => {
  await view(withAmounts);
  await act(async () =>
    [
      ...host.querySelectorAll<HTMLButtonElement>('[role="group"] button'),
    ][1]!.click(),
  );
  // Another page and Back: the page is drawn anew on the same entry.
  await act(async () => root.render(null));
  await view(withAmounts);
  expect(links("pipe")).toEqual(["/reports/leakage?reason=skill_17"]);
  // A new visit starts with everything.
  await act(async () => root.render(null));
  window.history.replaceState(null, "", "/reports/leakage");
  await view(withAmounts);
  expect(links("pipe")).toHaveLength(5);
});

it("shows every part's own numbers as they were sent", async () => {
  await view(withAmounts);
  expect(
    [...host.querySelectorAll('[role="group"] button')].map(heard),
  ).toEqual(["Process₹4 L", "Skill₹90,000", "Business₹1.5 L"]);
  expect(heard(part("now"))).toBe(
    "Right now41Never calledoldest 10 days12 from a fileStart calling16Gone quietoldest 6 monthsCall them",
  );
  expect(heard(part("buyers"))).toContain("90 buyers70 answered well");
  expect(heard(part("people"))).toContain("₹2.1 L");
  expect(heard(part("won"))).toBe(
    "Won back₹4.2 Lfrom 14 leads4 after a late follow-up₹1.2 L10 after a clear answer₹3 LYour team did this. The app is only a part of it.See these leads",
  );
  expect(heard(part("recovery"))).toBe(
    "Could still come₹1.3 Lfrom 88 leads that went quiet or still wait for a promised call5.8 of 100 such leads bought when somebody called them againSee these leads",
  );
});

it("opens from each number exactly what it counts", async () => {
  await view(withAmounts, {
    filters: { ...NO_FILTERS, course: "A" },
  });
  expect(links("now")).toEqual([
    "/reports/leakage?course=A&reason=never_called&now=1",
    // What to do about them, beside their number: the same course there.
    "/leads?view=to_call&contact=never&side=inbound&interest=A",
    "/reports/leakage?course=A&reason=gone_quiet&now=1",
    "/reports/leakage?course=A&reason=gone_quiet&now=1",
  ]);
  expect(links("buyers")).toEqual([
    "/reports/leakage?course=A&reason=objection_price",
    "/reports/leakage?course=A&reason=objection_family",
  ]);
  expect(links("recovery")).toEqual([
    "/reports/leakage?course=A&reason=recovery&now=1",
  ]);
  expect(links("won")).toEqual([
    "/reports/leakage?course=A&reason=won_back&now=1",
  ]);
  expect(links("people")).toEqual([
    "/reports/leakage?person=p-2&course=A&seller=1",
    "/reports/leakage?person=p-1&course=A&seller=1",
  ]);
});

it("opens its own list where Leads can't show the same leads", async () => {
  await view(withAmounts, {
    filters: { ...NO_FILTERS, source: "Made-up fair" },
  });
  const own = "/reports/leakage?source=Made-up+fair&reason=never_called&now=1";
  expect(links("now").slice(0, 2)).toEqual([own, own]);
});

it("keeps one kind of reason in the pipe, and lets go on a second press", async () => {
  await view(withAmounts);
  const skill = [
    ...host.querySelectorAll<HTMLButtonElement>('[role="group"] button'),
  ][1]!;
  expect(skill.getAttribute("aria-pressed")).toBe("false");
  await act(async () => skill.click());
  expect(skill.getAttribute("aria-pressed")).toBe("true");
  expect(part("pipe")!.querySelector("h2")!.textContent).toBe(
    "Skill: where it leaks",
  );
  expect(links("pipe")).toEqual(["/reports/leakage?reason=skill_17"]);
  await act(async () => skill.click());
  expect(links("pipe")).toHaveLength(5);
});

it("is useful before any amount: who waits now, and how far ₹ is", async () => {
  await view(counting);
  const hero = host.querySelector("section")!;
  expect(hero.getAttribute("aria-label")).toBe("Leads that need someone now");
  expect(heard(hero)).toContain("57leads need someone now");
  expect(heard(hero)).toContain("Your own ₹ can show after 26 more results");
  expect(heard(hero)).toContain("34 of 60 leads have bought or said no");
  // Its list comes right under it, before where it leaks.
  const order = [...host.querySelectorAll("[data-at]")].map((node) =>
    node.getAttribute("data-at"),
  );
  expect(order.indexOf("now")).toBeLessThan(order.indexOf("pipe"));
  // No amount anywhere: the only ₹ is the sentence that says when it shows.
  expect(host.textContent!.match(/₹\s?\d/gu)).toBeNull();
  expect(heard(part("won"))).toBe(
    "Won back3 leadsbought after allYour team did this. The app is only a part of it.See these leads",
  );
  expect(part("recovery")).toBeNull();
});

it("asks for what a sale is worth, only of those who may set it", async () => {
  await view(counting);
  const ask = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Add what one sale is worth",
  )!;
  await act(async () => ask.click());
  expect(host.querySelector('[data-part="BasisSheet"]')).not.toBeNull();
  await view({ ...counting, can_manage: false });
  expect(host.textContent).not.toContain("Add what one sale is worth");
});

it("counts to the closest reason once the results in all are there", () => {
  const report = parseLeakage({
    ...counting,
    basis: { ...counting.basis, have: 97 },
  });
  expect(untilMoney(report)).toEqual({
    have: 13,
    need: 30,
    more: 17,
    reason: "never_called",
  });
  // Nothing is missing: no line about it.
  expect(untilMoney({ ...report, reasons: [] })).toBeNull();
});

it("never makes a bubble too narrow for its words", () => {
  const rows = bubbleRows(parseLeakage(withAmounts).objections);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.map((bubble) => bubble.part)).toEqual([0.54, 0.46]);
  expect(bubbleRows([])).toEqual([]);
});

it("tells an empty company what starts it, and filters how to end them", async () => {
  const empty = {
    ...withAmounts,
    headline: { ...counting.headline, state: "empty", leads: 0, need_now: 0 },
  };
  await view(empty);
  expect(host.textContent).toContain("It starts with your leads");
  expect(host.querySelector('a[href="/leads?import=file"]')).not.toBeNull();
  const onFilters = vi.fn();
  await view(empty, {
    filters: { ...NO_FILTERS, period: "week", person: "p-1" },
    onFilters,
  });
  await act(async () => host.querySelector("button")!.click());
  expect(onFilters).toHaveBeenCalledWith({ ...NO_FILTERS, period: "week" });
});

it("shows the page's shape while it reads, then the report", async () => {
  let answer: (value: unknown) => void = () => {};
  calls.desk.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await act(async () => root.render(<LeakageRoute />));
  expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
  expect(host.querySelector('[role="status"]')!.textContent).toBe("Loading");
  await act(async () => answer(withAmounts));
  expect(heard(host)).toContain("₹6.4 L");
  expect(calls.desk.mock.calls[0]![0]).toBe("/leakage");
});

it("says plainly that it did not load, and reads again", async () => {
  calls.desk.mockRejectedValueOnce(
    Object.assign(new Error("not found"), { status: 404 }),
  );
  await act(async () => root.render(<LeakageRoute />));
  await act(async () => {});
  expect(host.querySelector("[data-didnt-load]")!.textContent).toContain(
    "Your leads are safe.",
  );
  calls.desk.mockResolvedValueOnce(withAmounts);
  await act(async () =>
    host.querySelector<HTMLButtonElement>("[data-didnt-load] button")!.click(),
  );
  await act(async () => {});
  expect(host.querySelector("[data-didnt-load]")).toBeNull();
  expect(heard(host)).toContain("₹6.4 L");
});

it("opens a reason's page, who waits now, and a person's page by the address", async () => {
  calls.desk.mockResolvedValue(withAmounts);
  const open = async (search: string) => {
    calls.search = search;
    await act(async () => root.render(<LeakageRoute key={search} />));
    await act(async () => {});
    const found = host.querySelector("[data-part]");
    return ["data-part", "data-of", "data-now"].map((name) =>
      found?.getAttribute(name),
    );
  };
  expect(await open("reason=never_called")).toEqual([
    "ReasonPage",
    "never_called",
    "false",
  ]);
  expect(await open("reason=gone_quiet&now=1")).toEqual([
    "ReasonPage",
    "gone_quiet",
    "true",
  ]);
  expect(await open("person=p-2&seller=1")).toEqual(["PersonPage", "p-2", ""]);
  // A person as a filter is the same page with that person's numbers.
  await open("person=p-2");
  expect(host.querySelector("[data-part]")).toBeNull();
  expect(calls.desk.mock.calls.at(-1)![0]).toBe("/leakage?person=p-2");
});

it("draws the page without a line whose date is missing", async () => {
  const { period, basis, won_back: won } = withAmounts;
  await view(withAmounts);
  expect(host.textContent).toContain("Leads that came");
  await view({
    ...withAmounts,
    now: undefined,
    period: { ...period, start: undefined, end: undefined },
    basis: { ...basis, start: undefined, end: undefined },
    won_back: { ...won, start: "?", end: "?" },
    act_now: withAmounts.act_now.map((item) => ({ ...item, oldest_at: "?" })),
  });
  expect(host.textContent).toContain("₹6.4 L");
  expect(host.textContent).not.toContain("Leads that came");
  expect(host.textContent).not.toMatch(/oldest|Invalid|NaN/u);
});
