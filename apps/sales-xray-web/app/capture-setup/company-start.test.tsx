// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  WorkspaceAccessContext,
  type WorkspaceAccessValue,
} from "../workspace-access";
import { CompanyHistory, HistoryLine, lastChecked } from "./company-start";
import {
  parseHealth,
  usePhoneHealth,
  usePhoneIdentity,
  type Health,
} from "./company-health";
import { resetBackCloseForTests } from "../ui/back-close";

vi.mock("../notice-center", () => ({ notify: vi.fn() }));
const base = {
  v: 1,
  state: "off",
  waiting: 0,
  lastCheckedAt: null,
  lastLoggedAt: null,
  sim: "single",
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
  health = { ...base };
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
function HomeStatus() {
  const identity = usePhoneIdentity();
  const view = usePhoneHealth(identity);
  return view ? <HistoryLine health={view} /> : null;
}
async function show(value = account, component = <HomeStatus />) {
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
it("offers only the native setup action and never opens it on load or return", async () => {
  await show();
  expect(host.textContent).not.toMatch(
    /recording|folder|microphone|battery|contacts|collects call history/i,
  );
  expect(host.querySelector("dialog")).toBeNull();
  expect(button("Set up call logging")).toBeDefined();
  expect(sent.map((s) => s.method)).toEqual(["callLogHealth"]);
  await show(account, <div />);
  await show();
  expect(sent.every((s) => s.method === "callLogHealth")).toBe(true);
});
it("only asks the native picker to open and never chooses a line", async () => {
  health = { ...health, state: "on", sim: "ask" };
  await show();
  expect(host.querySelector("dialog")).toBeNull();
  expect(sent.map((s) => s.method)).toEqual(["callLogHealth"]);
  await act(async () => button("Choose work SIM").click());
  expect(sent.slice(1)).toEqual([
    { method: "chooseSim", args: {} },
    { method: "callLogHealth", args: {} },
  ]);
  expect(button("Choose work SIM")).toBeDefined();
  expect(
    parseHealth({ ...base, sims: [{ id: "private", label: "private" }] }),
  ).not.toHaveProperty("sims");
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
  ["off", "Set up call logging"],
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

it("requests the native disclosure only from a tap and waits for confirmed health", async () => {
  await show();
  expect(host.textContent).toContain("Log calls by hand");
  await act(async () => button("Set up call logging").click());
  expect(sent.slice(1)).toEqual([
    { method: "callLogSetup", args: { on: true } },
    { method: "callLogHealth", args: {} },
  ]);
  expect(host.textContent).toContain("Log calls by hand");
  expect(host.querySelector("dialog")).toBeNull();
  health = { ...health, state: "on", sim: "ask" };
  await act(async () => {
    window.dispatchEvent(new Event("sx:call-log-health"));
  });
  expect(button("Choose work SIM")).toBeDefined();
  expect(sent.filter((s) => s.method === "callLogSetup")).toHaveLength(1);
});
it("leaves the company, policy, reader disclosure and back action entirely to the phone", async () => {
  await show();
  expect(host.textContent).not.toMatch(
    /These calls are sent|Privacy policy|Team|administrators/,
  );
  expect(host.querySelector("dialog")).toBeNull();
  await act(async () => {
    window.dispatchEvent(new Event("popstate"));
  });
  expect(sent.map((s) => s.method)).toEqual(["callLogHealth"]);
});
it("the settings switch stops the phone and stays off after a remount", async () => {
  health = { ...health, state: "on", lastCheckedAt: Date.now() };
  await show(account, <CompanyHistory />);
  const toggle = () =>
    host.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(host.textContent).toContain("discards calls waiting on this phone");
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
    args: { on: false },
  });
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  await show(account, <div />);
  await show(
    account,
    <>
      <CompanyHistory />
      <HomeStatus />
    </>,
  );
  expect(host.querySelector("dialog")).toBeNull();
  await act(async () => toggle().click());
  expect(host.querySelector("dialog")).toBeNull();
  expect(
    sent.filter((s) => s.method === "callLogSetup").map((s) => s.args),
  ).toEqual([{ on: false }, { on: true }]);
  expect(toggle().getAttribute("aria-checked")).toBe("false");
});
it("iPhone never reads or offers history even when a bridge exists", async () => {
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
    "iPhone SalesXrayApp/1.0 SalesXrayCompany/1",
  );
  await show(
    account,
    <>
      <CompanyHistory />
      <HomeStatus />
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
