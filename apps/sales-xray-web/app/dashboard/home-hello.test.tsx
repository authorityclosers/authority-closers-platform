// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const shell = vi.hoisted(() => ({ profile: null as unknown }));
vi.mock("../shell/profile-store", () => ({
  useShellProfile: () => shell.profile,
}));

import { WorkspaceAccessContext } from "../workspace-access";
import { helloLine, HomeHello } from "./home-hello";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  shell.profile = null;
});

async function mount(kind: "organisation" | "personal" = "organisation") {
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: { personId: "p", sessionId: "s", tenantId: "t" },
          workspaces: [
            {
              tenant_id: "t",
              kind,
              name: kind === "organisation" ? "Bright Homes" : "Personal",
              role: kind === "organisation" ? "member" : null,
              sales_xray_enabled: true,
            },
          ],
          retry: () => {},
        }}
      >
        <HomeHello />
      </WorkspaceAccessContext.Provider>,
    ),
  );
}

it("joins your role and your business in one line", () => {
  expect(helloLine("Sales manager", "Bright Homes")).toBe(
    "Sales manager · Bright Homes",
  );
  // Bug B23: say so when you run the business.
  expect(helloLine("Sales manager", "Bright Homes", "admin")).toBe(
    "Sales manager · Admin of Bright Homes",
  );
  expect(helloLine(null, "Bright Homes", "owner")).toBe(
    "Owner of Bright Homes",
  );
  expect(helloLine("Telecaller", "Bright Homes", "member")).toBe(
    "Telecaller · Bright Homes",
  );
  expect(helloLine(null, "Bright Homes")).toBe("Bright Homes");
  expect(helloLine("  ", null)).toBeNull();
});

// Owner, 10 Dec 2026: Home uses the name, photo, role and company from the
// first login.
it("greets you by first name, with your role at this business", async () => {
  shell.profile = {
    name: "asha rao",
    email: "asha@example.test",
    phone_number_e164: null,
    phone_verified: false,
    profile_complete: true,
    revision: 1,
    title: "Sales manager",
    photo_url: null,
  };
  await mount();
  const hello = host.querySelector("[data-home-hello]")!;
  expect(hello.textContent).toMatch(
    /^[A-Z]{1,2}(Good morning|Good afternoon|Good evening|Working late), Asha/,
  );
  expect(hello.textContent).toContain("Sales manager · Bright Homes");
});

it("keeps its line box while the profile is on its way", async () => {
  await mount();
  const hello = host.querySelector("[data-home-hello]")!;
  expect(hello.querySelectorAll("p")).toHaveLength(2);
  expect(hello.textContent).not.toContain("Good");
});

it("names no business in your own workspace", async () => {
  shell.profile = {
    name: "Asha Rao",
    email: "asha@example.test",
    phone_number_e164: null,
    phone_verified: false,
    profile_complete: true,
    revision: 1,
    title: "Telecaller",
  };
  await mount("personal");
  expect(host.textContent).toContain("Telecaller");
  expect(host.textContent).not.toContain("Personal");
});

it("never shows on a phone", () => {
  const css = readFileSync(
    join(process.cwd(), "app/dashboard/home-hello.module.css"),
    "utf8",
  );
  // Hidden by default; shown only inside the computer-width rule.
  expect(css).toMatch(/^\.hello \{\s*display: none;\s*\}/m);
  expect(css).toMatch(
    /@media \(min-width: 900px\) \{\s*\.hello \{\s*display: flex;/,
  );
});

it("greets without the name when the profile doesn't come, not grey for ever", async () => {
  vi.useFakeTimers();
  try {
    await mount();
    expect(host.querySelector('[class*="placeholder"]')).not.toBeNull();
    await act(async () => vi.advanceTimersByTime(8_000));
    expect(host.querySelector('[class*="placeholder"]')).toBeNull();
    expect(host.querySelector("p")?.textContent).toMatch(
      /^(Good morning|Good afternoon|Good evening|Working late)$/,
    );
  } finally {
    vi.useRealTimers();
  }
});
