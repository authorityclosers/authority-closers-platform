// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  WorkspaceAccessContext,
  type WorkspaceAccessValue,
} from "../workspace-access";
import {
  CompanyHistory,
  CompanyStart,
  HistoryLine,
  lastChecked,
} from "./company-start";
import { parseHealth, type Health } from "./company-health";
import { resetBackCloseForTests } from "../ui/back-close";

vi.mock("../notice-center", () => ({ notify: vi.fn() }));
const base = {
  v: 1,
  state: "off",
  waiting: 0,
  lastCheckedAt: null,
  lastLoggedAt: null,
  sim: "single",
  sims: [],
} as const;
const account = {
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
      tenant_id: "org",
      kind: "organisation",
      name: "Team",
      role: "member",
      sales_xray_enabled: true,
    },
  ],
  retry: vi.fn(),
} as WorkspaceAccessValue;
let host: HTMLElement;
let root: Root;
let sent: { method: string; args: unknown }[];
let health: Health;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
    "SalesXrayApp/1.0 SalesXrayCompany/1",
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  health = { ...base, sims: [] };
  sent = [];
  let hear: (event: { data: string }) => void;
  vi.stubGlobal("SXPhone", {
    addEventListener: (_: string, listener: typeof hear) => {
      hear = listener;
    },
    postMessage: (message: string) => {
      const { id, method, args } = JSON.parse(message);
      sent.push({ method, args });
      const result =
        method === "callLogHealth"
          ? health
          : method === "callLogSetup"
            ? { on: args.on, access: true }
            : true;
      hear({ data: JSON.stringify({ id, ok: true, result }) });
    },
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  resetBackCloseForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function show(value = account, component = <CompanyStart />) {
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider value={value}>
        {component}
      </WorkspaceAccessContext.Provider>,
    ),
  );
}
function button(label: string) {
  return Array.from(document.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === label,
  )!;
}
it("asks only about history, and Not now leaves the bridge untouched on return", async () => {
  await show();
  expect(host.textContent).toContain(
    "Other calls are checked on this phone and never sent",
  );
  expect(host.textContent).not.toMatch(
    /recording|folder|microphone|battery|contacts/i,
  );
  expect(sent.map((s) => s.method)).toEqual(["callLogHealth"]);
  await act(async () => button("Not now").click());
  await show(account, <div />);
  await show();
  expect(host.querySelector("dialog")).toBeNull();
  expect(sent.every((s) => s.method === "callLogHealth")).toBe(true);
});
it("never chooses a SIM implicitly and requests history only after Allow", async () => {
  health = {
    ...health,
    state: "on",
    sim: "ask",
    sims: [
      { id: "first", label: "SIM A" },
      { id: "second", label: "SIM B" },
    ],
  };
  await show();
  expect(button("Use work SIM").disabled).toBe(true);
  await act(async () => button("SIM B").click());
  expect(sent).toHaveLength(1);
  await act(async () => button("Use work SIM").click());
  expect(sent.slice(1, 3)).toEqual([
    { method: "chooseSim", args: { id: "second" } },
    { method: "callLogHealth", args: {} },
  ]);
});
it("never starts for unconfirmed accounts, another company, missing support or older apps", async () => {
  await show({ ...account, confirmed: false });
  await show({ ...account, workspaces: [] });
  expect(sent).toHaveLength(0);
  health = { ...health, state: "unsupported" };
  await show();
  expect(host.textContent).toBe("");
  expect(parseHealth("{}")).toBeNull();
  expect(parseHealth(JSON.stringify({ ...base, v: 2 }))).toBeNull();
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
    "SalesXrayApp/1.0",
  );
  await show(account, <div />);
  await show();
  expect(sent).toHaveLength(1);
});
it.each([
  ["paused_signed_out", "Sign in again"],
  ["paused_permission", "Open settings"],
  ["paused_other_company", "Switch company"],
  ["off", "Set up call history"],
] as const)(
  "shows one remedy for %s and hides pending details",
  async (state, label) => {
    await show(
      account,
      <HistoryLine health={{ ...health, state, waiting: 4 }} />,
    );
    expect(host.querySelectorAll("button")).toHaveLength(1);
    expect(button(label)).toBeDefined();
    expect(host.textContent).not.toContain("waiting");
    expect(lastChecked(1000, 241000)).toBe("Last checked 4 minutes ago");
  },
);

it("shows the disclosure before asking Android, then checks for a work SIM", async () => {
  await show();
  expect(host.textContent).toContain(
    "With two SIMs you then choose your work SIM. Until you choose, no call is saved or sent.",
  );
  expect(host.textContent).toContain(
    "even when the app is closed or not in use",
  );
  expect(host.textContent).toContain(
    "Switch this off in Settings under Call logging",
  );
  health = {
    ...health,
    state: "on",
    sim: "ask",
    sims: [{ id: "work", label: "Work line" }],
  };
  await act(async () => button("Log work calls").click());
  expect(sent[1]).toEqual({
    method: "callLogSetup",
    args: { on: true, sim: "" },
  });
  expect(host.textContent).toContain("Which SIM is for work?");
  expect(button("Use work SIM").disabled).toBe(true);
});

it("names the selected company, all team readers and the policy before consent", async () => {
  await show();
  expect(host.textContent).toContain(
    "These calls are sent to Team. You, owners, administrators, sales managers and viewers can see them.",
  );
  expect(host.querySelector('a[href="/privacy"]')?.textContent).toBe(
    "Privacy policy",
  );
  await act(async () => {
    host
      .querySelector("dialog")
      ?.dispatchEvent(new Event("cancel", { cancelable: true }));
  });
  expect(sent.map((s) => s.method)).toEqual(["callLogHealth"]);
});
it("the settings switch stops the phone and stays off after a remount", async () => {
  health = { ...health, state: "on", lastCheckedAt: Date.now() };
  await show(account, <CompanyHistory />);
  const toggle = () =>
    host.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(host.textContent).toContain("Work SIM · Single SIM");
  expect(host.textContent).toContain("Last checked just now");
  health = { ...health, state: "off" };
  await act(async () => toggle().click());
  expect(sent.slice(0, 2).map((s) => s.method)).toEqual([
    "callLogHealth",
    "callLogStatus",
  ]);
  expect(sent[2]).toEqual({
    method: "callLogSetup",
    args: { on: false, sim: "" },
  });
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  await show(account, <div />);
  await show(
    account,
    <>
      <CompanyHistory />
      <CompanyStart />
    </>,
  );
  expect(host.querySelector("dialog")).toBeNull();
  await act(async () => toggle().click());
  expect(host.querySelector("dialog")).not.toBeNull();
  expect(sent.filter((s) => s.method === "callLogSetup")).toHaveLength(1);
});
it("iPhone never reads or offers history even when a bridge exists", async () => {
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
    "iPhone SalesXrayApp/1.0 SalesXrayCompany/1",
  );
  await show(
    account,
    <>
      <CompanyHistory />
      <CompanyStart />
    </>,
  );
  expect(host.textContent).toBe("");
  expect(sent).toHaveLength(0);
});

it("cannot start through a legacy setup step before disclosure", async () => {
  const { callLogSetup, turnCallLog } = await import("../leads/native-phone");
  expect(await callLogSetup(true, "")).toBeNull();
  expect(await turnCallLog(true, "first")).toEqual({ error: "failed" });
  expect(sent).toEqual([]);
});
