import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { keepHome, resetHomeReads } from "../../dashboard/home-load";
import { setKeptStoreForTests } from "../../shell/kept-data";
import { justDone, useTeamRead } from "./team-data";
import { TeamPreview } from "./team-preview";

let query = new URLSearchParams();
vi.mock("next/navigation", () => ({
  usePathname: () => "/organisation/team",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => query,
}));
vi.mock("../../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: ReactNode }) => children,
}));

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ROHIT = id(3);
const NEHA = id(2);

let host: HTMLDivElement;
let root: Root;
let sent: { path: string; method: string; body: unknown; key: string | null }[];
const push = vi.fn();
const replace = vi.fn();
const router = {
  push,
  replace,
  prefetch: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
} as never;

beforeEach(() => {
  // Half past two in India: late enough to say who has not started.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T09:00:00Z") });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setKeptStoreForTests(null);
  resetHomeReads();
  sent = [];
  justDone.owner.clear();
  justDone.left.clear();
  push.mockClear();
  replace.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function open(search: string) {
  query = new URLSearchParams(search);
  window.history.replaceState(null, "", `/organisation/team?${search}`);
  await act(async () => {
    root.render(
      <AppRouterContext.Provider value={router}>
        <TeamPreview />
      </AppRouterContext.Provider>,
    );
  });
  const answered = window.fetch;
  window.fetch = async (input, init) => {
    if (init?.method && init.method !== "GET")
      sent.push({
        path: new URL(String(input), "http://x").pathname,
        method: init.method,
        body: init.body ? JSON.parse(String(init.body)) : null,
        key: new Headers(init.headers).get("idempotency-key"),
      });
    return answered(input, init);
  };
  await vi.waitFor(async () => {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 5));
    });
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    expect(host.querySelector("h1")).not.toBeNull();
  });
}
const title = () => host.querySelector("h1")?.textContent;
const press = (words: string) =>
  [...host.querySelectorAll<HTMLElement>("button, a")].find((item) =>
    item.textContent?.includes(words),
  );
const click = async (words: string) => {
  const item = press(words);
  expect(item, words).toBeDefined();
  await act(async () => item!.click());
};
async function type(value: string) {
  const field = host.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("opens every screen with its own headline and nothing broken", async () => {
  const screens = [
    ["", "Sneha has not started"],
    ["tab=people", "People"],
    ["tab=month", "to go"],
    [`do=person&who=${ROHIT}`, "Rohit Pawar"],
    [`do=may&who=${ROHIT}`, "What may Rohit do?"],
    [`do=leads&who=${ROHIT}`, "Rohit gets new leads in turn"],
    [`do=target&who=${ROHIT}`, "Rohit’s"],
    [`do=away&who=${ROHIT}`, "Rohit comes back"],
    [`do=handover&who=${ROHIT}`, "Who takes the 14?"],
    [`do=leave&who=${ROHIT}`, "142 open leads"],
    ["do=owners", "You are the only owner"],
    ["do=owner-who", "Who becomes an owner?"],
    [`do=owner&who=${NEHA}`, "Make Neha an owner?"],
    ["do=new", "Who is coming?"],
    ["do=company", "holidays"],
    ["do=details", "Name and logo"],
    ["do=holidays", "Closed on these days?"],
    ["do=share", "Who gets a new lead?"],
    [`do=person&who=${id(77)}`, "not"],
  ];
  for (const [search, words] of screens) {
    await open(search);
    expect(title(), search).toContain(words);
    expect(host.querySelectorAll("h1"), search).toHaveLength(1);
    // Every control says which one it is.
    for (const control of host.querySelectorAll("button"))
      expect(control.dataset.sxFeature, control.outerHTML).toBeTruthy();
    await act(async () => root.unmount());
    root = createRoot(host);
    resetHomeReads();
  }
});

it("keeps every action a person had: role, removal, leads, leave and their page", async () => {
  await open(`do=person&who=${ROHIT}`);
  for (const words of [
    "May do",
    "New leads",
    "Target",
    "Away",
    "Calls, tasks and coaching",
    "Make Rohit an owner",
    "Rohit leaves",
  ])
    expect(press(words), words).toBeDefined();
  expect(
    press("Calls, tasks and coaching")!.closest("a")?.getAttribute("href"),
  ).toBe(`/organisation/people/${ROHIT}`);
});

it("makes a second owner only after the company's name is typed, once", async () => {
  await open(`do=owner&who=${NEHA}`);
  expect(host.textContent).toContain("You stay owner.");
  const save = () => press("Make Neha an owner") as HTMLButtonElement;
  expect(save().disabled).toBe(true);
  await type("Nandadeep");
  expect(save().disabled).toBe(true);
  await type(" nandadeep  solar ");
  expect(save().disabled).toBe(false);
  await click("Make Neha an owner");
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({
    path: "/v1/organisation/owners",
    method: "POST",
    body: { person_id: NEHA },
  });
  expect(sent[0].key).toMatch(/^[\da-f-]{36}$/);
  await vi.waitFor(() => expect(replace).toHaveBeenCalled());
  expect(replace.mock.calls[0][0]).toContain("do=owner-done");
});

it("passes the ownership on with an older server, and says so", async () => {
  await open(`do=owner&who=${NEHA}&server=old`);
  await vi.waitFor(() => expect(title()).toBe("Make Neha the owner?"));
  expect(host.textContent).toContain("You become an admin.");
  await type("Nandadeep Solar");
  await click("Make Neha the owner");
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ path: "/v1/organisation/owner" });
});

it("offers to step down only when another owner stays", async () => {
  await open("do=owners");
  expect(press("Step down as owner")).toBeUndefined();
  await act(async () => root.unmount());
  root = createRoot(host);
  resetHomeReads();
  await open("do=owners&two");
  expect(title()).toBe("Two owners");
  expect(press("Step down as owner")).toBeDefined();
});

it("never believes an address: nobody is an owner, or gone, because it says so", async () => {
  await open(`do=owner-done&who=${NEHA}`);
  expect(host.textContent).not.toContain("is an owner now");
  await act(async () => root.unmount());
  root = createRoot(host);
  resetHomeReads();
  await open(`do=left&who=${ROHIT}`);
  expect(host.textContent).not.toContain("has left");
});

it("lets anybody but an owner leave the company, and nobody by one tap", async () => {
  const IMRAN = id(5);
  await open("as=member");
  await click("Leave the company");
  expect(push.mock.calls.at(-1)?.[0]).toContain(`do=leave&who=${IMRAN}`);
  expect(sent).toHaveLength(0);
  await act(async () => root.unmount());
  root = createRoot(host);
  resetHomeReads();
  await open(`do=leave&who=${IMRAN}&as=member`);
  expect(title()).toBe("Leave Nandadeep Solar?");
  const assign = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => undefined);
  await click("Leave the company");
  await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/dashboard"));
  expect(sent).toMatchObject([
    { method: "DELETE", path: `/v1/organisation/members/${IMRAN}` },
  ]);
  assign.mockRestore();
  await act(async () => root.unmount());
  root = createRoot(host);
  resetHomeReads();
  // An owner's own address for it says nothing of leaving.
  await open(`do=leave&who=${id(1)}`);
  expect(press("Leave the company")).toBeUndefined();
});

it("shows an admin no way to change another admin", async () => {
  for (const what of ["may", "leave"]) {
    await open(`do=${what}&who=${NEHA}&as=admin&admins`);
    expect(title(), what).toBe("Neha Kulkarni");
    expect(press("Save"), what).toBeUndefined();
    expect(press("Neha leaves"), what).toBeUndefined();
    await act(async () => root.unmount());
    root = createRoot(host);
    resetHomeReads();
  }
});

it("shows a seller only what is theirs", async () => {
  for (const search of [
    "as=member",
    `do=leave&who=${ROHIT}&as=member`,
    `do=owner&who=${ROHIT}&as=member`,
    "do=new&as=member",
  ]) {
    await open(search);
    expect(title(), search).toContain("You sell for");
    expect(press("leaves"), search).toBeUndefined();
    await act(async () => root.unmount());
    root = createRoot(host);
    resetHomeReads();
  }
});

it("lets a manager see the owners but make none", async () => {
  await open(`do=owner&who=${ROHIT}&as=manager`);
  expect(host.textContent).not.toContain("Type the company");
  expect(press("Make Rohit an owner")).toBeUndefined();
});

it("never opens on an earlier day's team or targets as if they were today's", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => undefined)),
  );
  const Known = () => {
    const known = useTeamRead({
      personId: id(1),
      tenantId: id(90),
      company: "Nandadeep Solar",
      role: "owner",
    });
    return `${known.team ? "team" : "no team"}, ${known.targets.length} targets`;
  };
  const keep = (day: string) => {
    keepHome("team:reps", { reps: [] }, day);
    keepHome("team:targets", { sellers: [{ person_id: ROHIT }] }, day);
  };
  keep("2026-12-25");
  await act(async () => root.render(<Known />));
  expect(host.textContent).toBe("no team, 0 targets");
  await act(async () => root.render(null));
  // Today's stand at once, as before.
  keep("2026-12-26");
  await act(async () => root.render(<Known />));
  expect(host.textContent).toBe("team, 1 targets");
});
