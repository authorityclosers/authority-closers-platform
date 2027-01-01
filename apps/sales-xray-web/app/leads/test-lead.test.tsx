// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { forgetTestsForTest } from "../companies/my-companies";
import { UploadSessionProvider } from "../hooks/upload-session";
import { WorkspaceAccessProvider } from "../workspace-access";
import type { LeadDetail } from "./leads-client";
import { useTestLead } from "./test-lead";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// One lead is a real one, or a test, for whoever manages leads.
let root: Root;
let host: HTMLDivElement;
const detail = (test_data: boolean, can_assign = true) =>
  ({
    lead: { lead_id: "l1", name: "Asha Rao", test_data },
    can_assign,
  }) as unknown as LeadDetail;
const changed = vi.fn();
const answers = vi.fn(async (path: string, init?: RequestInit) =>
  init?.method === "PUT"
    ? new Response(JSON.stringify({ test: false }))
    : new Response(JSON.stringify(path.endsWith("/l1") ? detail(false) : {})),
);

function Row({ lead }: { lead: LeadDetail }) {
  const mark = useTestLead(lead, changed);
  return mark ? <button onClick={mark.press}>{mark.words}</button> : null;
}
const show = (lead: LeadDetail) =>
  act(async () =>
    root.render(
      <UploadSessionProvider>
        <WorkspaceAccessProvider
          value={{
            status: "ready",
            authenticated: true,
            context: { personId: "p", sessionId: "s", tenantId: "t" },
            retry: () => {},
          }}
        >
          <Row lead={lead} />
        </WorkspaceAccessProvider>
      </UploadSessionProvider>,
    ),
  );

beforeEach(() => {
  window.localStorage.clear();
  forgetTestsForTest();
  changed.mockClear();
  answers.mockClear();
  vi.stubGlobal("fetch", answers);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("makes a test lead a real one, for this company only", async () => {
  await show(detail(true));
  expect(host.textContent).toBe("This is a real lead");
  await act(async () => host.querySelector("button")!.click());
  await act(async () => {
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
  });
  const [path, init] = answers.mock.calls[0];
  expect(path).toBe("/v1/lead-desk/tests/leads/l1");
  expect(JSON.parse(String(init!.body)).test).toBe(false);
  expect(new Headers(init!.headers).get("x-lead-desk-sender")).toBe("p:t");
  expect(changed.mock.calls[0][0].lead.test_data).toBe(false);
});

it("is there only for whoever manages leads, and never in a test company", async () => {
  await show(detail(false));
  expect(host.textContent).toBe("This is a test lead");
  await show(detail(true, false));
  expect(host.textContent).toBe("");
  window.localStorage.setItem("sx-test-companies", '["t"]');
  forgetTestsForTest();
  await show(detail(true));
  expect(host.textContent).toBe("");
});
