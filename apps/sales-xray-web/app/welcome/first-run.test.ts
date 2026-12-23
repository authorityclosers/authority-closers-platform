// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pageAfterSignIn } from "./first-run";
import {
  ABOUT_PATH,
  freshSignIn,
  mayOpenFirstRun,
  noteFreshSignIn,
  PICK_PATH,
  readSetupMark,
  WELCOME_PATH,
} from "./setup-state";

const PERSON = "00000000-0000-4000-8000-000000000001";
const place = (tenant: number, kind: "personal" | "organisation") => ({
  tenant_id: `00000000-0000-4000-8000-0000000000a${tenant}`,
  kind,
  name: kind === "personal" ? "Personal" : `Fictional Homes ${tenant}`,
  role: kind === "personal" ? null : "member",
  sales_xray_enabled: true,
});

let calls = 4;
let details: Record<string, unknown> = {};
let companies = 1;
let answer: (url: string) => Promise<Response> | Response;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  calls = 4;
  details = {};
  companies = 1;
  answer = (url) => {
    if (url.startsWith("/v1/me/workspaces"))
      return Response.json({
        person_id: PERSON,
        session_id: "00000000-0000-4000-8000-000000000002",
        selected_tenant_id: null,
        workspaces: [],
      });
    if (url.startsWith("/v1/me/sales-xray-workspaces"))
      return Response.json({
        selected_tenant_id: null,
        workspaces: [
          place(0, "personal"),
          ...Array.from({ length: companies }, (_, k) =>
            place(k + 1, "organisation"),
          ),
        ],
      });
    throw new Error(`Unexpected ${url}`);
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) =>
      Promise.race([
        Promise.resolve(answer(String(url))),
        new Promise<never>((_, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("late", "AbortError")),
          ),
        ),
      ]),
    ),
  );
  noteFreshSignIn();
});
vi.mock("../account-profile-client", () => ({
  readAccountProfile: async () => ({
    name: "Asha Example",
    email: "asha@example.com",
    phone_number_e164: null,
    phone_verified: false,
    profile_complete: false,
    revision: 1,
    ...details,
  }),
}));
vi.mock("../dashboard/dashboard-data", () => ({
  readCallSummary: async () => ({ total: calls }),
}));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("asks someone of two companies where to work, without Home in between", async () => {
  companies = 2;
  expect(await pageAfterSignIn("/dashboard")).toBe(PICK_PATH);
  expect(freshSignIn()).toBe(false);
});

it("asks a member for the role and photo they never gave, and nobody twice", async () => {
  expect(await pageAfterSignIn("/dashboard")).toBe(ABOUT_PATH);
  details = { title: "Telecaller" };
  noteFreshSignIn();
  expect(await pageAfterSignIn("/dashboard")).toBe("/dashboard");
  expect(readSetupMark(PERSON)).toBe("not-needed");
  // The next sign-in on this device asks the server nothing.
  noteFreshSignIn();
  expect(mayOpenFirstRun()).toBe(false);
});

it("opens the set-up for an account with nothing in it", async () => {
  companies = 0;
  calls = 0;
  expect(await pageAfterSignIn("/dashboard")).toBe(WELCOME_PATH);
});

it("goes Home when the answer is late, and Home can still ask", async () => {
  vi.useFakeTimers();
  noteFreshSignIn();
  answer = () => new Promise<Response>(() => undefined);
  const page = pageAfterSignIn("/dashboard");
  await vi.advanceTimersByTimeAsync(2100);
  expect(await page).toBe("/dashboard");
  expect(freshSignIn()).toBe(true);
});

it("leaves the phone apps and a sign-in that leads to work alone", () => {
  expect(mayOpenFirstRun()).toBe(true);
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Android SalesXrayApp/1.0.194",
  );
  expect(mayOpenFirstRun()).toBe(false);
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  expect(mayOpenFirstRun()).toBe(false);
});
