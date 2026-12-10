import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    prefetch?: boolean;
    children: React.ReactNode;
  }) => {
    // Next's own prop, not an attribute.
    delete props.prefetch;
    return (
      <a {...props} href={href}>
        {children}
      </a>
    );
  },
}));

// The Leads badge's counts, as its shared reader would give them.
const counts = { late: 2, due: 6, unread: 0, count: 6 };
vi.mock("../../leads/leads-badge", () => ({
  useLeadsCounts: (live: boolean) =>
    live ? counts : { late: 0, due: 0, unread: 0, count: 0 },
  useLeadsBadgeWords: (live: boolean) =>
    live ? `, ${counts.due} to call, ${counts.late} late` : "",
}));

import { calmAreas, type CalmViewer } from "./calm-areas";
import { CalmRail, type CalmRailProps } from "./calm-rail";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ADMIN: CalmViewer = { kind: "organisation", role: "admin" };
const FINANCE: CalmViewer = { kind: "organisation", role: "finance" };

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function render(props: Partial<CalmRailProps> & { viewer?: CalmViewer }) {
  const { viewer = ADMIN, ...rest } = props;
  act(() =>
    root.render(
      <CalmRail
        areas={calmAreas(viewer)}
        lit="leads"
        leadsLive
        collapsed={false}
        onExpand={() => {}}
        {...rest}
      />,
    ),
  );
}

const areaLinks = () =>
  Array.from(host.querySelectorAll<HTMLAnchorElement>("a[data-calm-area]"));

describe("the calm rail", () => {
  it("labels the 8 areas for an admin, in order", () => {
    render({});
    expect(areaLinks().map((link) => link.textContent)).toEqual([
      "Home",
      "Tasks",
      "6Leads",
      "Chats",
      "Calls",
      "Ask Dipak",
      "Results",
      "Manage",
    ]);
  });

  it("leaves Tasks, Leads and Chats out for finance", () => {
    render({ viewer: FINANCE, lit: "manage" });
    expect(areaLinks().map((link) => link.dataset.calmArea)).toEqual([
      "home",
      "calls",
      "ask",
      "results",
      "manage",
    ]);
  });

  it("puts the one badge on Leads, in the problem tone when a lead is late", () => {
    render({});
    const badges = host.querySelectorAll("[data-calm-badge]");
    expect(badges).toHaveLength(1);
    expect(badges[0].closest("a")?.dataset.calmArea).toBe("leads");
    expect(badges[0].textContent).toBe("6");
    expect(badges[0].getAttribute("data-tone")).toBe("problem");
    expect(badges[0].getAttribute("aria-hidden")).toBe("true");
    // The link says it in words: the place first, then what waits.
    expect(
      host
        .querySelector('a[data-calm-area="leads"]')
        ?.getAttribute("aria-label"),
    ).toBe("Leads, 6 to call, 2 late");
  });

  it("shows no badge while the counts are not live", () => {
    render({ leadsLive: false });
    expect(host.querySelector("[data-calm-badge]")).toBeNull();
  });

  it("marks only the lit area with aria-current", () => {
    render({ lit: "results" });
    const lit = host.querySelectorAll('[data-calm-area][aria-current="true"]');
    expect(lit).toHaveLength(1);
    expect((lit[0] as HTMLElement).dataset.calmArea).toBe("results");
    render({ lit: null });
    expect(host.querySelector("[data-calm-area][aria-current]")).toBeNull();
  });

  it("labels the foot: What's new, Help, Alerts, You", () => {
    const open = vi.fn();
    render({
      news: { unseen: 3, open },
      bell: (
        <button type="button" aria-label="Notifications">
          bell
        </button>
      ),
      account: {
        label: "Account",
        href: "/account",
        initials: "AK",
        onClick: () => {},
        open: false,
        current: false,
      },
    });
    const foot = host.querySelector("nav")?.lastElementChild;
    expect(
      Array.from(foot?.children ?? [], (item) =>
        item.textContent?.replace("bell", "").replace("AK", ""),
      ),
    ).toEqual(["What's new", "Help", "Alerts", "You"]);
    const news = foot?.querySelector("button");
    expect(news?.getAttribute("aria-label")).toBe("What's new, 3 new");
    act(() => news?.click());
    expect(open).toHaveBeenCalledWith(news);
    expect(
      host.querySelector('[data-calm-foot="help"]')?.getAttribute("href"),
    ).toBe("/settings/help");
    expect(
      host.querySelector('[data-calm-foot="you"]')?.getAttribute("aria-label"),
    ).toBe("Account");
  });

  it("brings a hidden panel back from the lit area, without leaving", () => {
    const onExpand = vi.fn();
    render({ collapsed: true, onExpand });
    const lit = host.querySelector<HTMLAnchorElement>(
      'a[data-calm-area="leads"]',
    )!;
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => {
      lit.dispatchEvent(click);
    });
    expect(onExpand).toHaveBeenCalledTimes(1);
    expect(click.defaultPrevented).toBe(true);
  });

  it("offers a visitor Home, Upload a call and Sign in", () => {
    render({ viewer: { kind: "guest", role: null }, lit: "home" });
    expect(areaLinks().map((link) => link.textContent)).toEqual([
      "Home",
      "Upload a call",
      "Sign in",
    ]);
    expect(host.querySelector("[data-calm-foot]")).toBeNull();
  });
});
