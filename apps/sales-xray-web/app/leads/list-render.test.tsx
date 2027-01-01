// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import type { ServerLeads } from "./leads-seed";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ListView } from "./list-view";
import { readLeads, type LeadRow } from "./leads-client";
import { LeadLine } from "./desk-view";
import { noteLeadMoved } from "./lead-moves";
import { announceWorkspaceChange } from "../workspace-change";

vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));
vi.mock("../notice-center", () => ({
  notify: vi.fn(),
  dismissNotice: () => undefined,
}));
vi.mock("./leads-client", async (original) => ({
  ...(await original<typeof import("./leads-client")>()),
  readLeads: vi.fn(),
}));
vi.mock("./desk-view", async (original) => ({
  ...(await original<typeof import("./desk-view")>()),
  LeadLine: vi.fn(
    ({ row, onOpen, actions }: Parameters<typeof LeadLine>[0]) => (
      <li data-lead-row="">
        <button onClick={() => onOpen(row.lead_id)}>Open {row.name}</button>
        {actions?.onTap ? (
          <button onClick={() => actions.onTap?.(row, "email")}>
            Email {row.name}
          </button>
        ) : null}
      </li>
    ),
  ),
}));
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const row = (n: number): LeadRow => ({
  lead_id: `fictional-${n}`,
  revision: 1,
  name: `Fictional prospect ${n}`,
  company: null,
  city: null,
  language: null,
  interest: null,
  phone_last4: null,
  stage: "new",
  stage_label: "New lead",
  source: "manual",
  source_label: "Added by hand",
  owner_person_id: null,
  owner_name: null,
  why: "New",
  why_kind: "new",
  next_action_at: null,
  created_at: "2026-10-28T00:00:00Z",
  attempts: 0,
  calls: 0,
  last_result: null,
  last_result_label: null,
  test_data: true,
});
const rows = Array.from({ length: 50 }, (_, n) => row(n));
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  vi.mocked(LeadLine).mockClear();
  vi.mocked(readLeads).mockResolvedValue({
    leads: rows,
    total: 100,
    next_offset: 50,
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});
const render = (
  onOpen: (id: string) => void,
  onTap?: (row: LeadRow, channel: "call" | "email" | "whatsapp") => void,
) =>
  act(async () =>
    root.render(
      <ListView
        canManage={false}
        stage="open"
        stageLabel="All leads"
        scope="mine"
        query=""
        version={0}
        onOpen={onOpen}
        actions={onTap ? { onTap } : undefined}
      />,
    ),
  );
const reveal = async () => {
  for (let n = 0; n < 4; n++)
    await act(async () => vi.advanceTimersByTimeAsync(100));
};

it("reuses loaded rows when callbacks change and sends the next tap to the latest handlers", async () => {
  const originalOpen = vi.fn(),
    latestOpen = vi.fn(),
    originalTap = vi.fn(),
    latestTap = vi.fn();
  await render(originalOpen, originalTap);
  // Only the rows near the view are drawn (native-feel plan, item 4): a 900 px
  // first view of 72 px rows and six more, 19 of the 50.
  expect(host.querySelectorAll("[data-lead-row]")).toHaveLength(19);
  await reveal();
  // Measured, the view is the window's 768 px: 17 rows, none drawn again.
  expect(host.querySelectorAll("[data-lead-row]")).toHaveLength(17);
  expect(vi.mocked(LeadLine)).toHaveBeenCalledTimes(19);
  await render(latestOpen, latestTap);
  expect(vi.mocked(LeadLine)).toHaveBeenCalledTimes(19);
  const buttons = host.querySelectorAll<HTMLButtonElement>("li button");
  await act(async () => {
    buttons[0].click();
    buttons[1].click();
  });
  expect(latestOpen).toHaveBeenCalledWith("fictional-0");
  expect(latestTap).toHaveBeenCalledWith(rows[0], "email");
  expect(originalOpen).not.toHaveBeenCalled();
  expect(originalTap).not.toHaveBeenCalled();
});

it("adding another page renders its new rows without rebuilding the first page", async () => {
  await render(vi.fn());
  await reveal();
  vi.mocked(readLeads).mockResolvedValueOnce({
    leads: Array.from({ length: 50 }, (_, n) => row(n + 50)),
    total: 100,
    next_offset: null,
  });
  const more = Array.from(
    host.querySelectorAll<HTMLButtonElement>("button"),
  ).find((b) => b.textContent?.startsWith("Show more"))!;
  await act(async () => more.click());
  await reveal();
  // The list is as tall as its 100 rows; the first page isn't drawn again.
  const list = host.querySelector<HTMLUListElement>('ul[aria-label="Leads"]')!;
  expect(list.style.height).toBe(`${100 * 72}px`);
  expect(host.querySelectorAll("[data-lead-row]")).toHaveLength(17);
  expect(vi.mocked(LeadLine)).toHaveBeenCalledTimes(19);
  // Scrolled to its end: the new page's last rows are drawn, 83 to 99.
  vi.spyOn(list, "getBoundingClientRect").mockReturnValue({
    top: -(100 * 72 - 768),
  } as DOMRect);
  await act(async () => window.dispatchEvent(new Event("scroll")));
  await reveal();
  expect(host.textContent).toContain("Open Fictional prospect 99");
  expect(host.textContent).not.toContain("Open Fictional prospect 0");
  expect(host.querySelectorAll("[data-lead-row]")).toHaveLength(17);
  expect(vi.mocked(LeadLine)).toHaveBeenCalledTimes(19 + 17);
});

it("preserves the absence of quick actions, then enables them when offered", async () => {
  await render(vi.fn());
  expect(host.textContent).not.toContain("Email Fictional");
  const tap = vi.fn();
  await render(vi.fn(), tap);
  expect(host.textContent).toContain("Email Fictional");
});

it("hydrates the server's first rows without replacing them with a loading outline, and rejects a changed identity", async () => {
  vi.mocked(readLeads).mockReturnValue(new Promise(() => {}));
  const identity = JSON.stringify([
    "fictional-person",
    "fictional-session",
    "fictional-workspace",
  ]);
  const initial = {
    identity,
    desk: {},
    firstPage: {
      scope: "mine",
      page: { leads: rows, total: 2000, next_offset: 50 },
    },
  } as unknown as ServerLeads;
  const component = (cacheIdentity: string) => (
    <ListView
      initial={initial}
      cacheIdentity={cacheIdentity}
      canManage={false}
      stage="all"
      stageLabel="Inbound leads to call"
      more={{ side: "inbound", view: "to_call" }}
      scope="mine"
      query=""
      version={0}
      onOpen={() => {}}
    />
  );
  const markup = renderToString(component(identity));
  expect(markup).toContain("Fictional prospect 0");
  expect(markup).not.toContain("leadRowSkeleton");
  await act(async () => root.unmount());
  host.innerHTML = markup;
  const errors: unknown[] = [];
  await act(async () => {
    root = hydrateRoot(host, component(identity), {
      onRecoverableError: (error) => errors.push(error),
    });
  });
  expect(errors).toEqual([]);
  // The server and the first client render draw the same first view's rows.
  expect(host.querySelectorAll("[data-lead-row]")).toHaveLength(19);
  expect(host.textContent).toContain("Syncing");
  await act(async () =>
    root.render(
      component(
        JSON.stringify([
          "fictional-person",
          "fictional-session",
          "other-workspace",
        ]),
      ),
    ),
  );
  expect(host.querySelectorAll("[data-lead-row]")).toHaveLength(0);
});

it("a lead given another stage leaves this stage's list at once, the next lead on top", async () => {
  // Owner, 30 Oct 2026: after a disposition nobody scrolls for the next call.
  vi.mocked(readLeads).mockResolvedValue({
    leads: rows.slice(0, 3),
    total: 3,
    next_offset: null,
  });
  await act(async () =>
    root.render(
      <ListView
        canManage={false}
        stage="new"
        stageLabel="New"
        scope="mine"
        query=""
        version={0}
        onOpen={vi.fn()}
      />,
    ),
  );
  await reveal();
  const names = () =>
    [...host.querySelectorAll("[data-lead-row] button")].map(
      (button) => button.textContent,
    );
  expect(names()).toEqual([
    "Open Fictional prospect 0",
    "Open Fictional prospect 1",
    "Open Fictional prospect 2",
  ]);
  await act(async () =>
    noteLeadMoved({ ...rows[0], stage: "follow_up", revision: 2 }),
  );
  expect(names()).toEqual([
    "Open Fictional prospect 1",
    "Open Fictional prospect 2",
  ]);
  await act(async () => announceWorkspaceChange("arrived"));
});

it("names its first lead for Start calling, and the next one once that lead moves on", async () => {
  // Owner and Dipak, 30 Oct 2026: Start calling opens the tab's first lead.
  vi.mocked(readLeads).mockResolvedValue({
    leads: rows.slice(0, 3),
    total: 3,
    next_offset: null,
  });
  const top = vi.fn();
  await act(async () =>
    root.render(
      <ListView
        canManage={false}
        stage="new"
        stageLabel="New"
        scope="mine"
        query=""
        version={0}
        onOpen={vi.fn()}
        onTopLead={top}
      />,
    ),
  );
  await reveal();
  expect(top).toHaveBeenLastCalledWith("fictional-0");
  await act(async () =>
    noteLeadMoved({ ...rows[0], stage: "interested", revision: 2 }),
  );
  expect(top).toHaveBeenLastCalledWith("fictional-1");
  await act(async () => announceWorkspaceChange("arrived"));
});

it("never names somebody for Start calling whom the company's rule keeps out", async () => {
  const permit = (may_call: boolean) => ({
    call: may_call ? ("yes" as const) : ("not_asked" as const),
    whatsapp: "not_asked" as const,
    may_call,
  });
  vi.mocked(readLeads).mockResolvedValue({
    leads: [
      { ...rows[0], permit: permit(false) },
      { ...rows[1], permit: permit(true) },
    ],
    total: 2,
    next_offset: null,
  });
  const top = vi.fn();
  await act(async () =>
    root.render(
      <ListView
        canManage={false}
        stage="new"
        stageLabel="New"
        scope="mine"
        query=""
        version={0}
        onOpen={vi.fn()}
        onTopLead={top}
      />,
    ),
  );
  await reveal();
  expect(top).toHaveBeenLastCalledWith("fictional-1");
  await act(async () => announceWorkspaceChange("arrived"));
});
