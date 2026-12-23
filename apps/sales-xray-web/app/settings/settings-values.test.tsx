// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// What each setting is set to, on its row: read only for the rows shown, kept
// for the next opening, read again once its page was opened.
vi.mock("./settings-hub", () => ({
  useAiAppsValue: () => null,
  useRecording: () => null,
}));
vi.mock("./setup-checklist", () => ({
  HOURS_HREF: "/settings/lead-rules?part=hours",
  INVITE_HREF: "/settings/team?invite=1",
  useSetup: () => null,
}));
vi.mock("./lead-split-line", () => ({
  splitValue: () => null,
  useLeadSplitLine: () => null,
}));

import { setKeptStoreForTests } from "../shell/kept-data";
import { WorkspaceAccessContext } from "../workspace-access";
import { sayWaiting } from "./duplicates/duplicates-client";
import type { SettingsSectionId } from "./settings-sections";
import {
  aiRepliesValue,
  forgetSettingValues,
  planValue,
  settingOpened,
  setupValues,
  signInValue,
  timeValue,
  useSettingValues,
  useWaitingSettings,
} from "./settings-values";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let asked: string[];
let answers: Record<string, unknown>;
/** Holds every answer back until the test lets it in. */
let gate: Promise<void> | null;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  setKeptStoreForTests({
    all: async () => [],
    put: async () => undefined,
    drop: async () => undefined,
    clear: async () => undefined,
  });
  forgetSettingValues();
  asked = [];
  gate = null;
  answers = {
    "/v1/lead-desk/me": { taking_leads: true },
    "/v1/me/sign-in-methods": {
      methods: [{ kind: "email_code" }, { kind: "google", accounts: [] }],
    },
    "/v1/lead-desk/ai-replies/settings": { available: true, mode: "suggest" },
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const path = String(input);
    asked.push(path);
    if (gate) await gate;
    const known = Object.hasOwn(answers, path);
    return new Response(JSON.stringify(known ? answers[path] : {}), {
      status: known ? 200 : 500,
      headers: { "content-type": "application/json" },
    });
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function Rows({ ids }: { ids: readonly SettingsSectionId[] }) {
  const { values } = useSettingValues("personal", ids);
  return ids.map((id) => (
    <p key={id} data-row={id} data-wants={values[id]?.wants || undefined}>
      {values[id]?.text ?? ""}
    </p>
  ));
}
function Side() {
  return <pre>{JSON.stringify(useWaitingSettings())}</pre>;
}
const page = (children: React.ReactNode, tenantId = "t1") => (
  <WorkspaceAccessContext.Provider
    value={{
      status: "ready",
      authenticated: true,
      context: { personId: "p", sessionId: "s", tenantId },
      workspaces: [],
      retry: () => {},
    }}
  >
    {children}
  </WorkspaceAccessContext.Provider>
);
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
const said = (id: string) =>
  host.querySelector(`[data-row="${id}"]`)?.textContent;

it("reads only what the rows on the page need, once", async () => {
  const ids = ["selling", "security"] as const;
  await act(async () => root.render(page(<Rows ids={ids} />)));
  await settle();
  expect(said("selling")).toBe("Taking leads");
  expect(said("security")).toBe("Email, Google");
  expect(asked.sort()).toEqual(["/v1/lead-desk/me", "/v1/me/sign-in-methods"]);
  // Back on the page a moment later: what it said is there, nothing is asked.
  asked = [];
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(page(<Rows ids={ids} />)));
  expect(said("selling")).toBe("Taking leads");
  await settle();
  expect(asked).toEqual([]);
});

it("asks again for a setting whose page was opened, and only for that one", async () => {
  const ids = ["selling", "security"] as const;
  await act(async () => root.render(page(<Rows ids={ids} />)));
  await settle();
  await act(async () => root.unmount());
  root = createRoot(host);
  asked = [];
  answers["/v1/lead-desk/me"] = { taking_leads: false };
  let letIn: () => void = () => undefined;
  gate = new Promise((resolve) => {
    letIn = resolve;
  });
  act(() => settingOpened("selling"));
  await act(async () => root.render(page(<Rows ids={ids} />)));
  // The old word stays until the new one is in: no empty row in between.
  expect(said("selling")).toBe("Taking leads");
  letIn();
  await settle();
  expect(said("selling")).toBe("Not taking leads");
  expect(asked).toEqual(["/v1/lead-desk/me"]);
});

it("asks once more a moment later, for a change that was still being saved at Back", async () => {
  vi.useFakeTimers();
  const wait = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  try {
    await act(async () => root.render(page(<Rows ids={["selling"]} />)));
    await wait(20);
    await act(async () => root.unmount());
    root = createRoot(host);
    act(() => settingOpened("selling"));
    await act(async () => root.render(page(<Rows ids={["selling"]} />)));
    await wait(20);
    // Read before the change was in: still the old word.
    expect(said("selling")).toBe("Taking leads");
    answers["/v1/lead-desk/me"] = { taking_leads: false };
    await wait(5_000);
    expect(said("selling")).toBe("Not taking leads");
    // Once: the list never asks on its own again.
    asked = [];
    await wait(60_000);
    expect(asked).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps what a row said when its read fails, and never shows another company's", async () => {
  await act(async () => root.render(page(<Rows ids={["selling"]} />)));
  await settle();
  await act(async () => root.unmount());
  root = createRoot(host);
  delete answers["/v1/lead-desk/me"];
  act(() => settingOpened("selling"));
  await act(async () => root.render(page(<Rows ids={["selling"]} />)));
  await settle();
  expect(said("selling")).toBe("Taking leads");
  await act(async () => root.render(page(<Rows ids={["selling"]} />, "t2")));
  await settle();
  expect(said("selling")).toBe("");
});

it("tells the side list what still waits, until that page is opened", async () => {
  answers["/v1/me/sales-xray"] = {};
  const { rerender } = {
    rerender: async (children: React.ReactNode) => {
      await act(async () => root.render(page(children)));
      await settle();
    },
  };
  answers["/v1/conversation/acquisition/session"] = {};
  answers["/v1/me/plan"] = {
    plan: { key: "trial", name: "15 days free" },
    allowance: {
      allowance_seconds: 10800,
      committed_seconds: 0,
      available_seconds: 10800,
    },
    longest_call_seconds: 7200,
    trial: {
      seconds: 10800,
      ends_at: new Date(Date.now() + 36 * 60 * 60 * 1000).toISOString(),
    },
  };
  await rerender(<Rows ids={["plan", "selling"]} />);
  expect(said("plan")).toBe("Trial, 2 days left");
  await rerender(<Side />);
  // Only what waits for you: "Taking leads" is not said there.
  expect(JSON.parse(host.querySelector("pre")!.textContent!)).toEqual({
    plan: { text: "Trial, 2 days left", wants: true },
  });
  act(() => settingOpened("plan"));
  expect(host.querySelector("pre")!.textContent).toBe("{}");
});

it("counts the pairs in Duplicates, and follows as they are decided", async () => {
  const me = JSON.stringify(["p", "s", "t1"]);
  answers["/v1/lead-desk/duplicates"] = { pairs: [], total: 3 };
  await act(async () =>
    root.render(
      page(
        <>
          <Rows ids={["duplicates"]} />
          <Side />
        </>,
      ),
    ),
  );
  await settle();
  const side = () => JSON.parse(host.querySelector("pre")!.textContent!);
  expect(said("duplicates")).toBe("3 to check");
  expect(
    host.querySelector('[data-row="duplicates"]')?.hasAttribute("data-wants"),
  ).toBe(true);
  expect(side()).toEqual({ duplicates: { text: "3 to check", wants: true } });
  // Its page was opened, and one pair decided there.
  act(() => {
    settingOpened("duplicates");
    sayWaiting(me, 2);
  });
  expect(said("duplicates")).toBe("2 to check");
  expect(side()).toEqual({ duplicates: { text: "2 to check", wants: true } });
  // None left: no number at all, never a bare 0.
  act(() => sayWaiting(me, 0));
  expect(said("duplicates")).toBe("");
  expect(side()).toEqual({});
});

it("says each value in the words of its page", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  const plan = { key: "team", name: "Team" };
  expect(planValue({ plan, trial: null }, now)).toEqual({ text: "Team" });
  expect(
    planValue(
      { plan, trial: { seconds: 1, endsAt: "2026-12-31T12:00:00Z" } },
      now,
    ),
  ).toEqual({ text: "Trial, 9 days left", wants: undefined });
  expect(
    planValue(
      { plan, trial: { seconds: 1, endsAt: "2026-12-22T11:00:00Z" } },
      now,
    ),
  ).toEqual({ text: "Trial ended", wants: true });
  expect(signInValue(["email_code"])).toEqual({ text: "Email" });
  expect(signInValue(["email_code", "google", "apple"])).toEqual({
    text: "3 ways",
  });
  expect(signInValue([])).toBeNull();
  expect(aiRepliesValue({ available: false, mode: "auto" })).toEqual({
    text: "Coming soon",
  });
  expect(
    aiRepliesValue({ available: true, mode: "auto", paused: true }),
  ).toEqual({ text: "Paused" });
  const time = {
    allowance_seconds: 36_000,
    committed_seconds: 1_200,
    available_seconds: 9_600,
  };
  expect(timeValue(time)).toEqual({ text: "2 h 40 min left" });
  expect(timeValue({ ...time, available_seconds: 0 })).toEqual({
    text: "None left",
    wants: true,
  });
});

it("counts only the mailboxes that are signed in now", async () => {
  const box = (status: string) => ({
    id: status,
    provider: "google",
    address: "priya@example.invalid",
    status,
    synced_at: null,
  });
  const says = async (...states: string[]) => {
    answers["/v1/lead-desk/email/settings"] = {
      providers: [{ provider: "google", ready: true }],
      mailboxes: states.map(box),
    };
    forgetSettingValues();
    await act(async () => root.render(page(<Rows ids={["email"]} />)));
    await settle();
    const row = host.querySelector<HTMLElement>('[data-row="email"]')!;
    const words = [row.textContent, row.hasAttribute("data-wants")];
    await act(async () => root.unmount());
    root = createRoot(host);
    return words;
  };
  expect(await says()).toEqual(["Not connected", false]);
  expect(await says("disconnected")).toEqual(["Not connected", false]);
  expect(await says("connected")).toEqual(["Connected", false]);
  expect(await says("disconnected", "connected")).toEqual(["Connected", false]);
  expect(await says("connected", "connected")).toEqual(["2 mailboxes", false]);
  // Signed out by the mail service: as on its own page, it waits for you.
  expect(await says("disconnected", "reconnect")).toEqual([
    "Connect again",
    true,
  ]);
});

it("counts only the keys that still work", async () => {
  const key = (id: string, state: string) => ({ id, name: id, state });
  const says = async (keys: unknown[]) => {
    answers["/v1/sales-xray/integrations"] = { keys };
    forgetSettingValues();
    await act(async () => root.render(page(<Rows ids={["developers"]} />)));
    await settle();
    const words = said("developers");
    await act(async () => root.unmount());
    root = createRoot(host);
    return words;
  };
  expect(await says([key("a", "revoked"), key("b", "expired")])).toBe(
    "No keys",
  );
  expect(await says([key("a", "active"), key("b", "revoked")])).toBe("1 key");
});

it("counts one person as one person", () => {
  expect(setupValues({ people: 1, invited: 1 }).team).toEqual({
    text: "1 person",
  });
  expect(setupValues({ people: 6, invited: 0 }).team).toEqual({
    text: "6 people",
  });
});

it("puts an app that stopped before how many are on", () => {
  expect(setupValues({ appsConnected: 7, appsToFix: 1 }).apps).toEqual({
    text: "1 to fix",
    wants: true,
  });
  expect(setupValues({ appsConnected: 7, appsToFix: 0 }).apps).toEqual({
    text: "7 on",
  });
  expect(setupValues({ sourcesOn: 2 }).sources).toEqual({ text: "2 on" });
  // Not read yet: no word at all.
  expect(setupValues({})).toEqual({});
});
