// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/leads",
}));
vi.mock("../shell/after-call-guard", () => ({ AfterCallGuard: () => null }));

import { CompanyArea } from "../company-areas";
import { CompanyWork } from "../shell/company-work";
import { resetWrites, setWriteIdentity } from "../sync/write-queue";
import { resetBackCloseForTests } from "../ui/back-close";
import { WorkspaceAccessContext } from "../workspace-access";

const AMBER = "11111111-1111-4111-8111-111111111111";
const row = {
  lead_id: AMBER,
  revision: 3,
  name: "Amber Kite",
  stage: "new",
  stage_label: "New",
  source: "manual",
  source_label: "Added by hand",
  created_at: "2026-12-20T04:30:00.000Z",
  next_action_at: null,
  attempts: 0,
  calls: 0,
};
const detail = (events: object[] = [], more: object = {}) => ({
  lead: { ...row, ...more },
  phone: "+910000000001",
  fields: [],
  source_fields: [],
  events,
  can_edit: true,
  reps: [],
  call_mode: "phone",
});

let host: HTMLDivElement, root: Root;
let priorCalls: object[] = [];
const asked: { path: string; body: Record<string, unknown> }[] = [];
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  asked.length = 0;
  priorCalls = [];
  resetWrites();
  setWriteIdentity("seller:org");
  Element.prototype.scrollIntoView = () => undefined;
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
    "Android SalesXrayApp/1.0.219 SalesXrayCompany/1",
  );
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url, init) => {
      const path = String(url);
      if (init?.method === "POST")
        asked.push({ path, body: JSON.parse(String(init.body)) });
      if (path.includes("/leads?"))
        return Response.json({
          leads: [row],
          total: 1,
          next_offset: null,
        });
      if (path.endsWith("/calls/phone"))
        return Response.json(
          detail(
            [
              {
                kind: "call",
                via: "phone",
                event_id: "call-1",
                confirmation: "not_confirmed",
                app_call_id: asked.at(-1)!.body.command_id,
                at: new Date().toISOString(),
              },
            ],
            { revision: 4, calls: 1 },
          ),
        );
      if (path.includes(`/leads/${AMBER}`))
        return Response.json(detail(priorCalls));
      return Response.json({ values: [], items: [] });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: {
            tenantId: "org",
            personId: "seller",
            sessionId: "session",
            role: "member",
          },
          workspaces: [
            {
              kind: "organisation",
              role: "member",
              tenant_id: "org",
              name: "Team",
              sales_xray_enabled: true,
            },
          ],
          retry: vi.fn(),
        }}
      >
        <CompanyArea.Provider value="leads">
          <CompanyWork />
        </CompanyArea.Provider>
      </WorkspaceAccessContext.Provider>,
    ),
  );
  await settle();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
  resetWrites();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function settle() {
  for (let round = 0; round < 6; round++)
    await act(async () => {
      await vi.dynamicImportSettled();
      await new Promise((resolve) => setTimeout(resolve, 4));
    });
}
async function tap(words: RegExp, within: ParentNode = document) {
  const button = [...within.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => words.test(item.textContent?.trim() ?? ""),
  );
  expect(button, String(words)).toBeDefined();
  await act(async () => button!.click());
  await settle();
}

it("logs a call from the head: the person, then how it went, as one call", async () => {
  await tap(/^Log a call$/, host.querySelector("header")!);
  const sheet = document.querySelector("dialog")!;
  expect(sheet.textContent).toContain("Who did you call?");
  // A call, not a recording or a file.
  expect(sheet.textContent).not.toMatch(/record|upload|file/i);
  await tap(/Amber Kite/, sheet);
  const question = document.querySelector("[data-wrap-up]")!;
  expect(question.textContent).toContain("How did the call with Amber go?");
  await tap(/^Not connected$|^No answer$/, question);
  const calls = asked.filter(({ path }) => path.endsWith("/calls/phone"));
  expect(calls).toHaveLength(1);
  expect(
    Math.abs(Date.parse(String(calls[0].body.tracked_started_at)) - Date.now()),
  ).toBeLessThan(60_000);
  // Its answer belongs to that call, and goes after it.
  expect(asked.map(({ path }) => path.split("/").at(-1))).toEqual([
    "phone",
    "confirmation",
    "dispose",
  ]);
});

it("logs a new manual call separately from a recent call without an answer", async () => {
  priorCalls = [
    {
      kind: "call",
      via: "phone",
      direction: "outgoing",
      duration_seconds: 60,
      can_hide: true,
      event_id: "earlier",
      at: new Date(Date.now() - 300_000).toISOString(),
    },
  ];
  await tap(/^Log a call$/, host.querySelector("header")!);
  await tap(/Amber Kite/, document.querySelector("dialog")!);
  const question = document.querySelector("[data-wrap-up]")!;
  expect(question.textContent).not.toContain("Called by mistake");
  await tap(/^Not connected$|^No answer$/, question);
  expect(asked.map(({ path }) => path.split("/").at(-1))).toEqual([
    "phone",
    "confirmation",
    "dispose",
  ]);
  expect(asked[1].path).toContain("/calls/call-1/confirmation");
});
