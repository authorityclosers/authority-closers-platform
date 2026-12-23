/**
 * A reason's list as it is really read: what the server is asked, and how often,
 * when it stops answering.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const desk = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("../ui/late", () => ({
  late: () => Object.assign(() => null, { load: async () => {} }),
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    authenticated: true,
    status: "ready",
    context: { personId: "p", sessionId: "s", tenantId: "t" },
  }),
}));
vi.mock("../leads/leads-client", async (original) => ({
  ...(await original<typeof import("../leads/leads-client")>()),
  deskRequest: (path: string) => desk(path),
}));

import { NO_FILTERS } from "./leakage-client";
import { LeadProof } from "./leakage-leads";
import { LEAKAGE_CHANGED } from "./leakage-settings-client";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const lead = (id: string) => ({
  lead_id: id,
  name: `Sample ${id}`,
  arrived_at: "2026-02-02T15:40:00Z",
  counted: true,
  result: "open",
});
let host: HTMLDivElement;
let root: Root;
let answers: boolean;

beforeEach(() => {
  answers = true;
  desk.mockImplementation(async (path: string) => {
    const second = path.includes("after=2");
    if (second && !answers)
      throw Object.assign(new Error("no"), { status: 502 });
    return {
      schema: "lead-desk/1",
      key: "late_first_call",
      total: 4,
      leads: second ? [lead("l3"), lead("l4")] : [lead("l1"), lead("l2")],
      people: [],
      next: second ? null : 2,
    };
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  desk.mockReset();
});

const show = () =>
  act(async () =>
    root.render(
      <LeadProof
        reason="late_first_call"
        of="affected"
        filters={NO_FILTERS}
        asOf="2026-03-31T12:00:00Z"
        workDay={540}
        people={[]}
      />,
    ),
  );
const settle = () =>
  act(async () => new Promise((done) => setTimeout(done, 40)));
const nexts = () =>
  desk.mock.calls.filter(([path]) => String(path).includes("after=2")).length;

it("asks once for the next leads after Back when they don't come, and again only when told", async () => {
  answers = false;
  window.history.replaceState(
    { sxRow: "l4", sxLeakTop: "100", sxLeakRows: "4" },
    "",
    "/reports/leakage?reason=late_first_call",
  );
  await show();
  await settle();
  // One read; it tries a server that doesn't answer a second time by itself.
  const asked = nexts();
  expect(asked).toBeGreaterThan(0);
  expect(asked).toBeLessThanOrEqual(2);
  await settle();
  await settle();
  expect(nexts()).toBe(asked);
  expect(host.textContent).toContain("Sample l1");
  expect(host.textContent).toContain("The next leads didn't load");

  answers = true;
  const again = [...host.querySelectorAll("button")].find((item) =>
    item.textContent?.includes("Try again"),
  )!;
  await act(async () => again.click());
  await settle();
  expect(host.textContent).toContain("Sample l4");
  expect(host.textContent).not.toContain("didn't load");
});

it("reads the leads again when the report's rules were changed", async () => {
  window.history.replaceState(null, "", "/reports/leakage?reason=x");
  await show();
  await settle();
  expect(desk).toHaveBeenCalledTimes(1);
  let answer: (value: unknown) => void = () => {};
  desk.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await act(async () => window.dispatchEvent(new Event(LEAKAGE_CHANGED)));
  await settle();
  expect(desk).toHaveBeenCalledTimes(2);
  expect(String(desk.mock.calls[1]![0])).not.toContain("after=");
  // The ones that show stay until then.
  expect(host.textContent).toContain("Sample l1");
  await act(async () =>
    answer({ total: 1, leads: [lead("l7")], people: [], next: null }),
  );
  expect(host.textContent).toContain("Sample l7");
  expect(host.textContent).not.toContain("Sample l1");
});
