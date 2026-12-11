import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(location.search),
}));
vi.mock("../shell/app-router", () => ({ useAppRouter: () => null }));
vi.mock("./fresh-badge", () => ({
  useFreshBadge: () => ({ due: 3, late: 1, tasks: null }),
}));
vi.mock("../review/review-badge", () => ({ useReviewBadge: () => null }));
vi.mock("../shell/screen-link", () => ({
  ScreenLink: ({
    href,
    onNavigate,
    ...props
  }: ComponentProps<"a"> & { onNavigate?: () => void; prefetch?: boolean }) => {
    delete props.prefetch;
    return (
      <a
        {...props}
        href={href}
        onClick={(event) => {
          event.preventDefault();
          onNavigate?.();
          if (href) history.pushState(null, "", href);
        }}
      />
    );
  },
}));

import { DesktopSidebar } from "./desktop-sidebar";
import { desktopGroups, pagesIn } from "./nav-catalog";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  history.replaceState(null, "", "/dashboard?ui=calm");
  localStorage.setItem("sx.vshell.panel", "open");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
});

function render(role: string) {
  act(() =>
    root.render(
      <DesktopSidebar
        viewer={{ kind: "organisation", role }}
        pathname={location.pathname}
        options={{}}
        workspace={() => null}
        railWorkspace={null}
        unreadChats={0}
        leadsLive
        reviewLive={false}
        needsReview={0}
        onSearch={() => {}}
        searchOpen={false}
        shortcut="Ctrl K"
        newsCount={0}
        bell={null}
        account={null}
        recents={null}
      />,
    ),
  );
}

it.each(["owner", "admin", "manager", "member"])(
  "%s rail and panel clicks have distinct destinations",
  (role) => {
    render(role);
    const groups = desktopGroups({ kind: "organisation", role });
    for (const group of groups) {
      const rail = host.querySelector<HTMLAnchorElement>(
        `[data-sx-rail="${group.key}"]`,
      )!;
      expect(rail.getAttribute("href")).toBe(group.main.href);
      const before = location.href;
      act(() => rail.click());
      expect(location.href).not.toBe(before);
      expect(location.pathname + location.search).toBe(group.main.href);
      render(role);
      expect(
        host
          .querySelector('[data-sx-rail][aria-current="page"]')
          ?.getAttribute("data-sx-rail"),
      ).toBe(group.key);
    }

    const edit = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Edit menu",
    )!;
    act(() => edit.click());
    const rows = [
      ...host.querySelectorAll<HTMLAnchorElement>(
        "#sx-vshell-panel [data-sx-page]",
      ),
    ];
    expect(rows).toHaveLength(groups.flatMap(pagesIn).length);
    expect(new Set(rows.map((row) => row.getAttribute("href"))).size).toBe(
      rows.length,
    );
    act(() => {
      for (const row of rows) {
        const href = row.getAttribute("href");
        history.replaceState(null, "", "/dashboard?verify=next");
        row.click();
        expect(location.pathname + location.search + location.hash).toBe(href);
      }
    });
  },
  20000,
);
