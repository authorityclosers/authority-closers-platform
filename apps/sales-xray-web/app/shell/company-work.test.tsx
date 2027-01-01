// @vitest-environment happy-dom
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CompanyWork } from "./company-work";
import { CompanyArea, type CompanyScreen } from "../company-areas";
import { WorkspaceAccessContext } from "../workspace-access";

let host: HTMLDivElement, root: Root;
let query: string;
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(query),
  usePathname: () => "/leads",
}));
vi.mock("./after-call-guard", () => ({ AfterCallGuard: () => null }));
const get = vi.fn(async (path: string) => {
  if (path === "/v1/lead-desk/company-calls")
    return Response.json({
      tenantId: "org",
      personId: "seller",
      team: false,
      due: 1,
      calls: [
        {
          id: "a",
          name: "Lead A",
          leadId: "lead",
          at: "2027-01-01T04:30:00Z",
          seconds: 10,
          direction: "outgoing",
          outcome: "connected",
          ask: true,
          attach: true,
        },
      ],
    });
  if (path.startsWith("/v1/lead-desk/leads?"))
    return Response.json({
      total: 1,
      next_offset: null,
      leads: [
        {
          lead_id: "lead",
          name: "Lead A",
          stage: "interested",
          stage_label: "Interested",
          next_action_at: new Date().toISOString(),
        },
      ],
    });
  return new Response(null, { status: 404 });
});
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", get);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  query = "view=reports&tab=sources";
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
const router = { push: vi.fn(), prefetch: vi.fn() };
type Router = ComponentProps<typeof AppRouterContext.Provider>["value"];
async function show(
  screen: CompanyScreen,
  role = "member",
  moves: Router = null,
  companies = 1,
) {
  await act(async () =>
    root.render(
      <AppRouterContext.Provider value={moves}>
        <WorkspaceAccessContext.Provider
          value={{
            status: "ready",
            authenticated: true,
            context: {
              tenantId: "org",
              personId: "seller",
              sessionId: "session",
              role,
            },
            workspaces: ["org", "second"]
              .slice(0, companies)
              .map((tenant_id) => ({
                kind: "organisation" as const,
                role: "member",
                tenant_id,
                name: "Team",
                sales_xray_enabled: true,
              })),
            retry: vi.fn(),
          }}
        >
          <CompanyArea.Provider value={screen}>
            <CompanyWork />
          </CompanyArea.Provider>
        </WorkspaceAccessContext.Provider>
      </AppRouterContext.Provider>,
    ),
  );
}
it("keeps saved calls and the manual question even when a report link was opened", async () => {
  const callLogHealth = vi.fn();
  vi.stubGlobal("SXPhone", { callLogHealth });
  await show("week", "admin");
  expect(host.textContent).toContain("How did it go?");
  expect(host.textContent).toContain("Lead A");
  expect(host.textContent).not.toMatch(
    /report|recording|automatic|coaching|call logging/i,
  );
  expect(callLogHealth).not.toHaveBeenCalled();
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    "/v1/lead-desk/company-calls",
  ]);
  expect(
    [...host.querySelectorAll('nav[aria-label="Main"] a')].map((a) =>
      a.getAttribute("aria-label"),
    ),
  ).toEqual(["Calls", "Leads", "Follow-ups", "Settings"]);
});
it("keeps the other calls' row over the list, so loading never moves it", async () => {
  await show("today");
  const link = host.querySelector('nav[aria-label="Which calls"] a')!;
  expect(link.getAttribute("href")).toBe("/analysis/calls");
  expect(
    link.compareDocumentPosition(host.querySelector("article")!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // No row to what this version does not open.
  expect(host.querySelector('a[href*="coaching"]')).toBeNull();
  expect(host.querySelector('a[href*="reports"]')).toBeNull();
});
it("keeps account help, sign out and deletion in Settings", async () => {
  await show("settings");
  expect(
    host.querySelector('aside[aria-label="Logging a call"]')?.textContent,
  ).toContain("does not read your phone’s call history");
  expect(host.textContent).toContain("Delete account");
  expect(host.textContent).toContain("Sign out");
  expect(host.textContent).not.toMatch(
    /plan|connected apps|upload|call logging|recording|team management/i,
  );
  for (const path of [
    "/privacy",
    "/terms",
    "/contact",
    "/data-deletion",
    "/organisation/invites",
  ])
    expect(host.querySelector('a[href="' + path + '"]')).not.toBeNull();
  expect(host.querySelector('a[href="/settings/team"]')).toBeNull();
});
it("goes from Home to the person picked, and closing the sheet never undoes it", async () => {
  const back = vi.spyOn(window.history, "go");
  await show("today", "member", router as unknown as Router);
  const settle = () =>
    act(async () => {
      await vi.dynamicImportSettled();
      await new Promise((resolve) => window.setTimeout(resolve, 15));
    });
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[data-sx-feature="company_log_call"]')!
      .click(),
  );
  await settle();
  await settle();
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(
        '[data-sx-feature="log_call_pick_lead"]',
      )!
      .click(),
  );
  await settle();
  expect(router.push).toHaveBeenCalledWith("/leads");
  expect(back).not.toHaveBeenCalled();
  back.mockRestore();
});
it("offers Change company to somebody in two, and never says workspace", async () => {
  await show("settings", "member", null, 2);
  const link = () =>
    host.querySelector('a[href="/organisation/invites"]')?.textContent;
  expect(link()).toBe("Change company");
  expect(host.textContent).not.toMatch(/workspace/i);
  await show("settings");
  expect(link()).toBe("Invitations");
});
it("calls the next person from Leads by name, with one tap", async () => {
  const dialled: unknown[] = [];
  vi.stubGlobal("SXPhone", {
    addEventListener: () => undefined,
    postMessage: (raw: string) => {
      const sent = JSON.parse(raw);
      if (sent.method === "call") dialled.push(sent.args);
    },
  });
  const answers = get.getMockImplementation()!;
  get.mockImplementation((async (path: string) =>
    path.startsWith("/v1/lead-desk/next")
      ? Response.json({
          lead: { lead_id: "amber", name: "Amber Kite", calls: 1 },
          phone: "+910000000001",
          events: [{ kind: "note", note: "Wants the group demo.", at: "" }],
        })
      : answers(path)) as typeof answers);
  await show("leads");
  for (let i = 0; i < 3; i++)
    await act(async () => {
      await vi.dynamicImportSettled();
      await new Promise((resolve) => window.setTimeout(resolve, 15));
    });
  const button = host.querySelector<HTMLButtonElement>(
    '[data-sx-feature="call_next_lead"]',
  )!;
  expect(button.textContent).toBe("Call Amber");
  expect(button.previousElementSibling?.textContent).toBe(
    "Wants the group demo.",
  );
  await act(async () => button.click());
  expect(dialled).toEqual([
    expect.objectContaining({ leadId: "amber", number: "+910000000001" }),
  ]);
  get.mockImplementation(answers);
});
it("sends a problem report from Settings", async () => {
  const sent: string[] = [];
  const answers = get.getMockImplementation()!;
  get.mockImplementation((async (path: string, init?: RequestInit) => {
    if (init?.method === "POST" && path.startsWith("/v1/bug-reports")) {
      sent.push(String(init.body));
      return Response.json({ bug_id: "1", status: "new" }, { status: 201 });
    }
    return new Response(null, { status: 404 });
  }) as unknown as Parameters<typeof get.mockImplementation>[0]);
  await show("settings");
  const named = (words: RegExp) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) =>
      words.test(item.textContent?.trim() ?? ""),
    );
  const settle = () =>
    act(async () => {
      await vi.dynamicImportSettled();
      await new Promise((resolve) => window.setTimeout(resolve, 15));
    });
  await act(async () => named(/^Report a problem$/)!.click());
  await settle();
  await settle();
  const words = document.querySelector<HTMLTextAreaElement>("dialog textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(words, "A button does not work.");
    words.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await act(async () => named(/^Send/)!.click());
  await vi.waitFor(async () => {
    await settle();
    expect(sent).toHaveLength(1);
  });
  expect(sent[0]).toContain("A button does not work.");
  get.mockImplementation(answers);
});
it.each([false, true])(
  "opens only the requested lead list (follow-ups %s)",
  async (follow) => {
    query = follow ? "view=follow_ups" : "tab=sources&view=reports";
    await show("leads");
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 15));
    });
    expect(host.textContent).toContain("Lead A");
    expect(host.textContent).toContain("Add lead");
    expect(host.querySelector('[data-stage-mark="interested"]')).not.toBeNull();
    expect(host.querySelector("time")?.textContent).toMatch(/^Today /);
    expect(host.textContent).not.toMatch(
      /sources|report|upload|chat|contacts|recording/i,
    );
    expect(
      get.mock.calls.some(
        ([url]) =>
          url.includes("scope=mine") &&
          url.includes(follow ? "view=follow_ups" : "view=all"),
      ),
    ).toBe(true);
  },
);
it("filters and sorts the whole lead list without placeholder counts", async () => {
  await show("leads");
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const [filter, sort] = host.querySelectorAll("select");
  expect(filter.textContent).toContain("To call");
  expect(filter.textContent).not.toMatch(/[–—]/);
  await act(async () => {
    filter.value = "to_call";
    filter.dispatchEvent(new Event("change", { bubbles: true }));
    sort.value = "created";
    sort.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  });
  expect(
    get.mock.calls.some(
      ([url]) =>
        url.includes("view=to_call") && url.includes("sort=created&order=desc"),
    ),
  ).toBe(true);
});
