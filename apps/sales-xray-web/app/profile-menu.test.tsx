import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { REPORT_PROBLEM_EVENT } from "./bug-report/open";
import { setReportButtonHidden } from "./bug-report/report-button";
import { invalidateShellProfile } from "./shell/profile-store";
import { ThemeProvider } from "./lightbox/theme-provider";
import { PROFILE_UPDATED_EVENT, ProfileMenu } from "./profile-menu";
import { WorkspaceAccessProvider } from "./workspace-access";
import { SETTINGS_CHANGE_EVENT } from "./settings-open";

vi.mock("./live-data-banner", () => ({ LocalSettingsButton: () => null }));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
const profile = (name: string | null) => ({
  name,
  email: "morgan@example.invalid",
  phone_number_e164: null,
  phone_verified: false,
  profile_complete: Boolean(name),
  revision: 1,
});
beforeEach(() => {
  invalidateShellProfile();
  window.history.replaceState(null, "", "/dashboard");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  localStorage.setItem("ac.xray.submission.v1", "opaque-synthetic-selector");
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("data-theme-preference");
  document.documentElement.style.colorScheme = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function signOut() {
  await act(async () =>
    root.render(<ProfileMenu authenticated accountHref="/calls" />),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click(),
  );
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Sign out")!
      .click(),
  );
}
it.each(["header", "rail"] as const)(
  "shows the canonical profile name in the signed-in menu (%s)",
  async (variant) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json(profile("Morgan Lee"))),
    );
    await act(async () =>
      root.render(
        <ProfileMenu authenticated accountHref="/calls" variant={variant} />,
      ),
    );
    const trigger = host.querySelector<HTMLButtonElement>(
      "button[aria-expanded]",
    )!;
    expect(trigger.getAttribute("aria-label")).toBe("Open Morgan Lee menu");
    // The top bar shows the avatar alone (one fixed size, no shift when the
    // name arrives); the name is the button's label and heads the menu.
    expect(trigger.querySelector("[data-empty]")).toBeNull();
    if (variant === "header") expect(trigger.textContent).toBe("ML");
    else expect(trigger.textContent).toContain("Morgan Lee");
    expect(trigger.querySelector('[aria-hidden="true"]')?.textContent).toBe(
      "ML",
    );
    await act(async () => trigger.click());
    expect(
      host.querySelector('[aria-label="Profile actions"] [aria-hidden="true"]')
        ?.textContent,
    ).toBe("ML");
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain(
      "Morgan Lee",
    );
    expect(fetch).toHaveBeenCalledWith(
      "/v1/me/sales-xray-profile",
      expect.objectContaining({ method: "GET", credentials: "same-origin" }),
    );
  },
);
it("keeps the avatar an empty circle until the profile arrives", async () => {
  // Owner, 19 Oct: a stand-in "AC" that turned into the person's own
  // initial flickered on every page load.
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  );
  await act(async () =>
    root.render(<ProfileMenu authenticated accountHref="/calls" />),
  );
  const circle = host.querySelector(
    'button[aria-expanded] > span[aria-hidden="true"]',
  );
  expect(circle?.textContent).toBe("");
  // Quiet, not a solid disc of ink; its menu opens meanwhile.
  expect(circle?.hasAttribute("data-empty")).toBe(true);
  expect(host.querySelector("[data-pending]")).toBeNull();
});

it("keeps a neutral label when the canonical profile has no name", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(Response.json(profile(null))),
  );
  await act(async () =>
    root.render(<ProfileMenu authenticated accountHref="/calls" />),
  );
  expect(
    host
      .querySelector<HTMLButtonElement>("button[aria-expanded]")
      ?.getAttribute("aria-label"),
  ).toBe("Open AC account menu");
  expect(
    host.querySelector('button[aria-expanded] > span[aria-hidden="true"]')
      ?.textContent,
  ).toBe("AC");
  await act(async () =>
    host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click(),
  );
  expect(
    host.querySelector('[aria-label="Profile actions"]')?.textContent,
  ).toContain("Authority Closers account");
});
it("refreshes the name after a confirmed profile update", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json(profile("Morgan Lee")))
      .mockResolvedValueOnce(Response.json(profile("Alex Rivera"))),
  );
  await act(async () =>
    root.render(<ProfileMenu authenticated accountHref="/calls" />),
  );
  expect(
    host
      .querySelector<HTMLButtonElement>("button[aria-expanded]")
      ?.getAttribute("aria-label"),
  ).toBe("Open Morgan Lee menu");
  await act(async () =>
    host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click(),
  );
  expect(
    host.querySelector('[aria-label="Profile actions"]')?.textContent,
  ).toContain("Morgan Lee");
  invalidateShellProfile();
  await act(async () => window.dispatchEvent(new Event(PROFILE_UPDATED_EVENT)));
  expect(
    host
      .querySelector<HTMLButtonElement>("button[aria-expanded]")
      ?.getAttribute("aria-label"),
  ).toBe("Open Alex Rivera menu");
  expect(
    host.querySelector('[aria-label="Profile actions"]')?.textContent,
  ).toContain("Alex Rivera");
  expect(
    host.querySelector('[aria-label="Profile actions"]')?.textContent,
  ).not.toContain("Morgan Lee");
  expect(fetch).toHaveBeenCalledTimes(2);
});
it("does not fetch an account profile for a guest", async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  await act(async () =>
    root.render(<ProfileMenu authenticated={false} accountHref="/login" />),
  );
  expect(fetchMock).not.toHaveBeenCalled();
  expect(
    host
      .querySelector<HTMLButtonElement>("button[aria-expanded]")
      ?.getAttribute("aria-label"),
  ).toBe("Open profile menu");
  await act(async () =>
    host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click(),
  );
  expect(
    host.querySelector('[aria-label="Profile actions"]')?.textContent,
  ).toContain("Guest workspace");
  expect(
    host.querySelector('[aria-label="Profile actions"] a[href="/login"]')
      ?.textContent,
  ).toBe("Sign in");
  expect(host.querySelector('a[href="/account#profile"]')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});
it("starts inline account sign-in so a staged file can stay mounted", async () => {
  const requestAccountSignIn = vi.fn();
  await act(async () =>
    root.render(
      <WorkspaceAccessProvider
        value={{
          status: "unauthenticated",
          authenticated: false,
          context: null,
          retry: () => {},
          requestAccountSignIn,
        }}
      >
        <ProfileMenu authenticated={false} accountHref="/login" />
      </WorkspaceAccessProvider>,
    ),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click(),
  );
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Sign in")!
      .click(),
  );
  expect(requestAccountSignIn).toHaveBeenCalledOnce();
  expect(host.querySelector('[aria-label="Profile actions"]')).toBeNull();
});
it("adds the theme choice after the account actions only under a released theme", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    })),
  );
  await act(async () =>
    root.render(
      <ThemeProvider controlEnabled>
        <ProfileMenu
          authenticated={false}
          accountHref="/login"
          placement="above"
        />
      </ThemeProvider>,
    ),
  );
  expect(host.querySelector('[data-placement="above"]')).not.toBeNull();
  await act(async () =>
    host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click(),
  );
  const region = host.querySelector('[role="dialog"]')!;
  expect(region.querySelector('[aria-hidden="true"]')?.textContent).toBe("AC");
  const theme = region.querySelector("fieldset")!;
  expect(
    theme,
    "Released profile menu must offer the Theme control",
  ).not.toBeNull();
  expect(theme.querySelector("legend")?.textContent).toBe("Theme");
  expect(
    theme.compareDocumentPosition(region.querySelector("a, button")!) &
      Node.DOCUMENT_POSITION_PRECEDING,
  ).toBeTruthy();
  await act(async () =>
    theme.querySelector<HTMLInputElement>('input[value="dark"]')!.click(),
  );
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
});
it("discards the private document only after confirmed sign out", async () => {
  const assign = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(null, { status: 204 })),
  );
  await signOut();
  expect(assign).toHaveBeenCalledWith("/");
  expect(localStorage.getItem("ac.xray.submission.v1")).toBeNull();
});
it("keeps the current session when sign out cannot be confirmed", async () => {
  const assign = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(null, { status: 503 })),
  );
  await signOut();
  expect(assign).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "couldn’t confirm sign out",
  );
  expect(localStorage.getItem("ac.xray.submission.v1")).not.toBeNull();
});

it.each(["header", "rail"] as const)(
  "opens Profile in place from the %s pop-up and keeps Settings available",
  async (variant) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json(profile("Morgan Lee"))),
    );
    window.history.replaceState(null, "", "/dashboard?view=activity");
    await act(async () =>
      root.render(
        <ProfileMenu authenticated accountHref="/account" variant={variant} />,
      ),
    );
    const trigger = host.querySelector<HTMLButtonElement>(
      "button[aria-expanded]",
    )!;
    await act(async () => trigger.click());
    const link = host.querySelector<HTMLAnchorElement>(
      'a[href="/account#profile"]',
    )!;
    expect(link.textContent).toBe("Edit my profile");
    expect(link.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(host.querySelector('a[href="/account"]')?.textContent).toBe(
      "Settings",
    );
    await act(async () => link.click());
    expect(window.location.pathname + window.location.search).toBe(
      "/dashboard?view=activity",
    );
    expect(window.location.hash).toBe("#settings/profile");
    expect(host.querySelector('[aria-label="Profile actions"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  },
);

it.each([
  ["account page", "/account#general", {}],
  ["Control click", "/dashboard", { ctrlKey: true }],
  ["Command click", "/dashboard", { metaKey: true }],
  ["Shift click", "/dashboard", { shiftKey: true }],
] as const)(
  "keeps normal Profile link navigation for %s",
  async (_case, path, modifiers) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json(profile("Morgan Lee"))),
    );
    window.history.replaceState(null, "", path);
    await act(async () =>
      root.render(<ProfileMenu authenticated accountHref="/account" />),
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click(),
    );
    const link = host.querySelector<HTMLAnchorElement>(
      'a[href="/account#profile"]',
    )!;
    const changed = vi.fn();
    window.addEventListener(SETTINGS_CHANGE_EVENT, changed);
    try {
      const event = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        ...modifiers,
      });
      await act(async () => link.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
      expect(changed).not.toHaveBeenCalled();
      expect(window.location.hash).not.toBe("#settings/profile");
      expect(host.querySelector('[aria-label="Profile actions"]')).toBeNull();
    } finally {
      window.removeEventListener(SETTINGS_CHANGE_EVENT, changed);
    }
  },
);
it("keeps the public site's pricing and policy links in Help", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(Response.json(profile("Morgan Lee"))),
  );
  await act(async () =>
    root.render(<ProfileMenu authenticated accountHref="/calls" />),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click(),
  );
  const help = [...host.querySelectorAll<HTMLAnchorElement>("a")].map(
    (link) => [link.textContent?.trim(), link.getAttribute("href")],
  );
  expect(help).toEqual(
    expect.arrayContaining([
      ["Email the AC team", expect.stringMatching(/^mailto:/)],
      ["Pricing", "/pricing"],
      ["Privacy", "/privacy"],
      ["Terms", "/terms"],
      ["Refunds", "/refunds"],
    ]),
  );
});

it("shows no Pricing to a seller in an organisation", async () => {
  // Persona QA, 31 Oct 2026: prices only for whoever pays.
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(Response.json(profile("Morgan Lee"))),
  );
  await act(async () =>
    root.render(
      <WorkspaceAccessProvider
        value={{
          status: "ready",
          authenticated: true,
          context: { personId: "p", sessionId: "s", tenantId: "org" },
          workspaces: [
            {
              tenant_id: "org",
              kind: "organisation",
              name: "Fictional Org",
              role: "member",
              sales_xray_enabled: true,
            },
          ],
          retry: () => {},
        }}
      >
        <ProfileMenu authenticated accountHref="/calls" />
      </WorkspaceAccessProvider>,
    ),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click(),
  );
  expect(host.querySelector('a[href="/pricing"]')).toBeNull();
  expect(host.textContent).toContain("Report a problem");
});

it("is a named layer, and a press beside it only closes it", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(Response.json(profile("Morgan Lee"))),
  );
  const addTask = vi.fn();
  const page = document.createElement("button");
  page.textContent = "Add task";
  page.addEventListener("click", addTask);
  document.body.append(page);
  try {
    await act(async () =>
      root.render(<ProfileMenu authenticated accountHref="/calls" />),
    );
    const trigger = host.querySelector<HTMLButtonElement>(
      "button[aria-expanded]",
    )!;
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    await act(async () => trigger.click());
    const layer = host.querySelector('[aria-label="Profile actions"]')!;
    expect(layer.getAttribute("role")).toBe("dialog");
    expect(layer.getAttribute("aria-modal")).toBe("false");
    expect(trigger.getAttribute("aria-controls")).toBe(layer.id);
    // QA robot 850: one tap on Add task under the open menu.
    await act(async () => {
      page.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      page.click();
    });
    expect(host.querySelector('[aria-label="Profile actions"]')).toBeNull();
    expect(addTask).not.toHaveBeenCalled();
    // The next tap is the page's own.
    await act(async () => page.click());
    expect(addTask).toHaveBeenCalledTimes(1);
  } finally {
    page.remove();
  }
});

it("opens the reporter from Help, and brings the hidden report button back", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(Response.json(profile("Morgan Lee"))),
  );
  const opened = vi.fn();
  window.addEventListener(REPORT_PROBLEM_EVENT, opened);
  setReportButtonHidden(true);
  try {
    await act(async () =>
      root.render(<ProfileMenu authenticated accountHref="/calls" />),
    );
    const trigger = () =>
      host.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    const item = (words: string) =>
      [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
        button.textContent?.startsWith(words),
      );
    await act(async () => trigger().click());
    await act(async () => item("Report a problem")!.click());
    expect(opened).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[aria-label="Profile actions"]')).toBeNull();

    await act(async () => trigger().click());
    await act(async () => item("Show the report button")!.click());
    await act(async () => trigger().click());
    expect(item("Show the report button")).toBeUndefined();
  } finally {
    window.removeEventListener(REPORT_PROBLEM_EVENT, opened);
    setReportButtonHidden(false);
  }
});

it("draws the avatar's circle while the session is checked, never hidden", async () => {
  vi.stubGlobal("fetch", vi.fn());
  await act(async () =>
    root.render(
      <ProfileMenu authenticated={false} accountHref="/login" pending />,
    ),
  );
  const menu = host.querySelector("[data-variant='header']")!;
  expect(menu.hasAttribute("data-pending")).toBe(true);
  expect(menu.querySelector("button[aria-expanded]")).not.toBeNull();
  await act(async () =>
    root.render(<ProfileMenu authenticated={false} accountHref="/login" />),
  );
  expect(menu.hasAttribute("data-pending")).toBe(false);
});
