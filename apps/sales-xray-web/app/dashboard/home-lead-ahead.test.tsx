// A lead tapped on Home opens on what is here already (24 Dec 2026): reading
// ahead worked only once Leads had been opened, so on Home every lead waited
// for its own trip to the server.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { readLead, setAheadScope } from "../leads/leads-client";
import { WorkspaceAccessContext } from "../workspace-access";
import { HomeLeadHost } from "./home-lead";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("../leads/lead-sheet", () => ({ LeadSheet: () => null }));

let host: HTMLDivElement;
let root: Root;
let asked: string[];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  asked = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return new Response(JSON.stringify({ lead: { lead_id: "x" }, events: [] }));
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setAheadScope(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const show = (tenantId: string) =>
  act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={
          {
            status: "ready",
            authenticated: true,
            context: { personId: "p", sessionId: "s", tenantId },
            workspaces: [],
            retry: () => undefined,
          } as never
        }
      >
        <HomeLeadHost me={null} onChanged={() => undefined}>
          {[1, 2, 3, 4, 5].map((n) => (
            <a key={n} href={`/leads?lead=lead-${n}`}>
              Lead {n}
            </a>
          ))}
        </HomeLeadHost>
      </WorkspaceAccessContext.Provider>,
    ),
  );
const quiet = () => act(async () => void vi.advanceTimersByTime(1_300));

it("reads the first leads once Home is quiet, each once, and the tap takes the answer", async () => {
  await show("t-1");
  expect(asked).toEqual([]);
  await quiet();
  expect(asked).toHaveLength(3);
  // Home draws again every minute: they are not read again for that.
  await show("t-1");
  await quiet();
  expect(asked).toHaveLength(3);
  await readLead("lead-1");
  expect(asked).toHaveLength(3);
});

it("a finger on a lead starts its read", async () => {
  await show("t-1");
  await act(async () =>
    host
      .querySelectorAll("a")[4]
      .dispatchEvent(new Event("pointerdown", { bubbles: true })),
  );
  expect(asked).toEqual([expect.stringMatching(/\/leads\/lead-5$/)]);
  await readLead("lead-5");
  expect(asked).toHaveLength(1);
});

it("what was read for one company is never given to another", async () => {
  await show("t-1");
  await quiet();
  await show("t-2");
  await readLead("lead-1");
  expect(asked.filter((url) => url.endsWith("/lead-1"))).toHaveLength(2);
});
