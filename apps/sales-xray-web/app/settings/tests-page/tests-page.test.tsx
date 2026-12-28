// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { forgetTestsForTest } from "../../companies/my-companies";
import { UploadSessionProvider } from "../../hooks/upload-session";
import { CompaniesServer } from "../../welcome/start/test-server";
import { WorkspaceAccessProvider } from "../../workspace-access";
import { DeletePage } from "../delete-page/delete-page";
import { RowsOnDesk } from "../phone-rows";
import { TestsPage } from "./tests-page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/settings/tests",
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Settings, Tests and Settings, Delete: what is made to try things out goes
// and comes back at once, a company goes once its name is typed.
const HOME = "11111111-0000-4000-8000-000000000001";
const TRY = "11111111-0000-4000-8000-000000000002";
const THEIRS = "11111111-0000-4000-8000-000000000003";

let root: Root;
let host: HTMLDivElement;
let server: CompaniesServer;
let assign: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  server = new CompaniesServer(
    [
      { id: THEIRS, name: "Sagar Solar", role: "member", test: false },
      { id: TRY, name: "Trying it out", role: "owner", test: true },
      { id: HOME, name: "Neelmoti Homes", role: "owner", test: false },
    ],
    HOME,
  );
  forgetTestsForTest();
  window.localStorage.clear();
  assign = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const said = path.startsWith("/v1/me/companies")
        ? server.handle(method, path.slice("/v1/me/companies".length), body)
        : path.startsWith("/v1/lead-desk/tests")
          ? server.tests(method, path.slice("/v1/lead-desk/tests".length), body)
          : { status: 404, body: {} };
      return new Response(JSON.stringify(said.body), { status: said.status });
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const settle = () =>
  act(async () => {
    for (let index = 0; index < 30; index += 1) await Promise.resolve();
  });
async function show(page: React.ReactNode, tenantId = HOME) {
  await act(async () =>
    root.render(
      <UploadSessionProvider>
        <WorkspaceAccessProvider
          value={{
            status: "ready",
            authenticated: true,
            context: { personId: "p", sessionId: "s", tenantId },
            retry: () => {},
          }}
        >
          <RowsOnDesk>{page}</RowsOnDesk>
        </WorkspaceAccessProvider>
      </UploadSessionProvider>,
    ),
  );
  await settle();
}
const find = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (item) =>
      item.textContent?.trim().startsWith(name) ||
      item.getAttribute("aria-label") === name,
  );
async function press(name: string) {
  const button = find(name);
  if (!button) throw new Error(`Missing button: ${name}`);
  await act(async () => button.click());
  await settle();
}

it("makes test leads, clears every test at once and brings all of it back", async () => {
  await show(<TestsPage />);
  expect(find("Trying it out")).toBeDefined();
  expect(host.textContent).not.toContain("Sagar Solar");
  await press("Make 3 test leads");
  expect(host.textContent).toContain("Ravi Sample");
  expect(find("Clear all tests")?.textContent).toContain("1 company, 3 leads");

  await press("Clear all tests");
  expect(host.textContent).not.toContain("Ravi Sample");
  expect(find("Trying it out")).toBeUndefined();
  expect(find("Clear all tests")).toBeUndefined();
  // The real company they stand in is untouched.
  expect(server.companies.map(({ id }) => id)).toEqual([THEIRS, HOME]);
  expect(assign).not.toHaveBeenCalled();

  await press("Bring back");
  expect(host.textContent).toContain("Ravi Sample");
  expect(find("Trying it out")).toBeDefined();
  expect(find("Bring back")).toBeUndefined();
});

const LEAD = { stage: "New", created_at: "2026-12-20T09:00:00Z" };
const cameIn = () => {
  server.leads = [
    { ...LEAD, id: "a1", name: "Asha Rao" },
    { ...LEAD, id: "a2", name: "Ravi Kale", from: "Website form" },
    { ...LEAD, id: "a3", name: "Meena Patil", from: "Meta lead form" },
    { ...LEAD, id: "a4", name: "Farhan Shaikh", from: "Website form" },
  ];
};
const writes = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([, init]) => (init?.method ?? "GET") !== "GET")
    .map(([path, init]) => ({
      path: String(path),
      body: JSON.parse(String(init!.body)) as Record<string, unknown>,
      sender: new Headers(init!.headers).get("x-lead-desk-sender"),
    }));

it("shows test leads that may be real by count and kind before they go", async () => {
  cameIn();
  await show(<TestsPage />);
  await press("Clear all tests");
  expect(writes()).toEqual([]);
  expect(host.textContent).toContain("These may be real:");
  expect(host.textContent).toContain("Website form2");
  expect(host.textContent).toContain("Meta lead form1");

  await press("Clear the rest");
  expect(server.leads.map(({ id }) => id)).toEqual(["a2", "a3", "a4"]);
  expect(writes()[0].body).not.toHaveProperty("others");
  // Whose screen, and which company it showed.
  expect(writes()[0].sender).toBe(`p:${HOME}`);

  await press("Clear them too");
  expect(server.leads).toEqual([]);
  expect(writes().at(-1)!.body.others).toBe(3);
  await press("Bring back");
  expect(server.leads).toHaveLength(4);
});

it.each([
  ["Yes, real leads", { test: false, people_real: true }, 1],
  ["No, tests", { test: false }, 4],
])(
  "asks once whether the people of a test company are real: %s",
  async (answer, body, left) => {
    server.companies.find(({ id }) => id === HOME)!.test = true;
    server.real = [HOME];
    cameIn();
    await show(<TestsPage />);
    await press("Neelmoti Homes isn’t a test");
    expect(host.textContent).toContain(
      "Are the 3 leads you didn’t make up real people?",
    );
    expect(writes()).toEqual([]);
    await press(answer);
    expect(writes().map((each) => each.body)).toEqual([body]);
    expect(server.leads).toHaveLength(left);
    expect(find("Neelmoti Homes isn’t a test")).toBeUndefined();
  },
);

it("says what making the open company a test does before it is one", async () => {
  await show(<TestsPage />);
  await press("Make Neelmoti Homes a test");
  expect(host.textContent).toContain("Nothing is deleted.");
  expect(server.companies.find(({ id }) => id === HOME)?.test).toBe(false);
  await press("It’s a test");
  expect(server.companies.find(({ id }) => id === HOME)?.test).toBe(true);
  // It was a real one before: one tap never takes it.
  expect(find("Clear all tests")?.textContent).toContain("1 company");
  await press("Clear all tests");
  expect(server.companies.map(({ id }) => id)).toEqual([THEIRS, HOME]);
  await press("Neelmoti Homes isn’t a test");
  expect(server.companies.find(({ id }) => id === HOME)?.test).toBe(false);
});

const typeName = async (value: string) => {
  const field = host.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const destroy = () => find("Delete company") as HTMLButtonElement;

it("deletes a company once its name is typed, and takes it back", async () => {
  server.others = ["Ravi Shah"];
  await show(<DeletePage />, THEIRS);
  // Only what they own; the account stands in the same place.
  expect(find("Delete Sagar Solar")).toBeUndefined();
  expect(find("Delete account")).toBeDefined();
  await press("Delete Neelmoti Homes");
  expect(host.textContent).toContain("383leads");
  expect(host.textContent).toContain("Ravi Shah is told.");
  expect(host.textContent).toContain("Nothing is erased before that day.");
  expect(destroy().disabled).toBe(true);
  await typeName("Neelmoti");
  expect(destroy().disabled).toBe(true);
  await typeName(" neelmoti homes ");
  expect(destroy().disabled).toBe(false);
  await press("Delete company");
  expect(server.companies.map(({ id }) => id)).toEqual([THEIRS, TRY]);

  expect(find("Take Neelmoti Homes back")?.textContent).toContain("Until ");
  await press("Take Neelmoti Homes back");
  expect(find("Delete Neelmoti Homes")).toBeDefined();
});

it("asks for one thing at a time: the renewal, then a new sign-in", async () => {
  server.renews = true;
  server.fresh = false;
  await show(<DeletePage />);
  await press("Delete Neelmoti Homes");
  expect(host.textContent).toContain("First, stop the plan’s renewal");
  expect(host.querySelector("input")).toBeNull();
  server.renews = false;
  await press("Check again");
  expect(host.textContent).toContain("First sign in again");
  expect(host.querySelector("input")).toBeNull();
  expect(find("Sign out")).toBeDefined();
});

it("comes back to this page when the open company is deleted", async () => {
  await show(<DeletePage />);
  await press("Delete Neelmoti Homes");
  await typeName("Neelmoti Homes");
  await press("Delete company");
  expect(assign).toHaveBeenCalledWith("/settings/delete");
});
