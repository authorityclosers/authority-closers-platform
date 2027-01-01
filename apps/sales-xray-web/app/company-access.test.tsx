// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as notices from "./notice-center";
import { AppSession } from "./app-session";
import { companyRoute } from "./company-access";
import styles from "./company-door.module.css";
import view from "./account-view.module.css";
import own from "./account-delete.module.css";
import { InvitationLanding, invitationStore } from "./company-store";
import { APP_STORE_URL } from "./apps/iphone";
import { PLAY_STORE_URL } from "./apps/release";
import {
  keptAccess,
  LAST_ACCESS_KEY,
  rememberAccess,
  startAgainForTests,
} from "./last-access";
import { dropEarlyReads } from "./early-reads";
import { useWorkspaceAccess } from "./workspace-access";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let expanded = false;
let invited = false;
let contextFails = false;
let path = "/leads";
vi.mock("next/navigation", () => ({
  usePathname: () => path,
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("./shell/lightbox-shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./shell/lightbox-shell")>()),
  PersistentShell: ({ children }: { children: React.ReactNode }) => children,
}));
const person = "00000000-aaaa-4000-b000-000000000000";
const personal = {
  tenant_id: "old",
  kind: "personal",
  role: null,
  name: "Personal",
  sales_xray_enabled: true,
};
const team = {
  tenant_id: "team",
  kind: "organisation",
  role: "member",
  name: "First",
  sales_xray_enabled: true,
};
let host: HTMLDivElement, root: Root;
let choices: unknown[],
  selected: string | null,
  offline: boolean,
  anonymous: boolean;
const calls: string[] = [];
function Screen() {
  const access = useWorkspaceAccess();
  return <span data-content="">{access?.context?.tenantId}</span>;
}
beforeEach(() => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Android SalesXrayApp/2 SalesXrayCompany/1",
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  path = "/leads";
  choices = [personal];
  selected = "old";
  offline = false;
  anonymous = false;
  expanded = false;
  invited = false;
  contextFails = false;
  calls.length = 0;
  startAgainForTests();
  dropEarlyReads();
  localStorage.setItem(
    LAST_ACCESS_KEY,
    JSON.stringify({
      at: Date.now(),
      choices: {
        selected_tenant_id: "old",
        session_id: "old",
        person_id: person,
        workspaces: [personal],
        salesXrayWorkspaces: [personal],
      },
    }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (offline) throw new Error("Offline");
      if (url === "/v1/me")
        return Response.json({ email: "seller@example.test" });
      if (url === "/v1/auth/logout") return new Response(null, { status: 204 });
      if (url === "/v1/organisation")
        return Response.json({ tenant_id: person, name: "Company" });
      if (url === "/v1/organisation/invites/" + person + "/accept")
        return Response.json({
          tenant_id: person,
          status: "accepted",
          role: "member",
        });
      if (url === "/v1/me/workspaces")
        return anonymous
          ? new Response(null, { status: 401 })
          : Response.json({
              person_id: person,
              session_id: "new",
              selected_tenant_id: selected,
              workspaces: choices.map((item) => {
                const { tenant_id, name } = item as typeof team;
                return { tenant_id, name };
              }),
            });
      if (url === "/v1/me/sales-xray-workspaces")
        return Response.json(
          {
            selected_tenant_id: selected,
            workspaces: choices,
          },
          { headers: { "x-sx-companies-only": "1" } },
        );
      if (url === "/v1/me/company-access")
        return Response.json({
          login: "seller@example.test",
          issued: false,
          expanded_areas: expanded,
          needs_company_login: choices.length === 1 && selected === "old",
        });
      if (url === "/v1/organisation/invites")
        return Response.json({
          invites: invited
            ? [
                {
                  invite_id: person,
                  tenant_id: person,
                  role: "member",
                  organisation_name: "First",
                },
              ]
            : [],
        });
      if (url === "/v1/context") {
        if (contextFails) return new Response(null, { status: 503 });
        selected = JSON.parse(String(init?.body)).tenant_id;
        return Response.json({ tenant_id: selected });
      }
      return new Response(null, { status: 404 });
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.history.replaceState(null, "", "/");
  localStorage.clear();
  dropEarlyReads();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute("data-sx-company");
  document.documentElement.removeAttribute("data-sx-app");
});
async function mount() {
  await act(async () =>
    root.render(
      <AppSession>
        <Screen />
      </AppSession>,
    ),
  );
}
it("never opens a remembered individual workspace when offline", async () => {
  offline = true;
  await mount();
  expect(host.querySelector("[data-content]")).toBeNull();
  expect(host.textContent).toContain("Try again");
});
for (const ua of [
  "Browser",
  "Android SalesXrayApp/1.0.154",
  "Android SalesXrayApp/1.0.218",
  "Android SalesXrayApp/0.3",
  "iPhone SalesXrayApp/0.3",
  "Android SalesXrayApp/2 SalesXrayCompany/1",
  "iPhone SalesXrayApp/2 SalesXrayCompany/1",
]) {
  it.each([
    { name: "Personal", choice: personal, list: [personal] },
    { name: "company with Personal", choice: team, list: [personal, team] },
    { name: "company alone", choice: team, list: [team] },
  ])(
    "checks the saved choice $name while opening and offline on " + ua,
    async ({ choice, list }) => {
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
      const marked = ua.includes("SalesXrayCompany/1");
      const saved = {
        person_id: person,
        session_id: "saved",
        selected_tenant_id: choice.tenant_id,
        workspaces: list,
        salesXrayWorkspaces: list,
      };
      rememberAccess(saved);
      let disconnect!: () => void;
      const check = new Promise<Response>((_, reject) => {
        disconnect = () => reject(new Error("Offline"));
      });
      const answers = fetch;
      vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
        url === "/v1/me/workspaces" ? check : answers(url, init),
      );
      await mount();
      const content = () => host.querySelector("[data-content]")?.textContent;
      const expected = marked ? undefined : choice.tenant_id;
      expect(content()).toBe(expected);
      await act(async () => disconnect());
      expect(content()).toBe(expected);
      if (marked) expect(host.textContent).toContain("Try again");
      expect(keptAccess()).toEqual(
        marked && list.some((item) => item.kind === "personal") ? null : saved,
      );
    },
  );
}
it("keeps the page's shape while the company is being checked", async () => {
  const answers = fetch;
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    url === "/v1/me/workspaces" ? new Promise(() => {}) : answers(url, init),
  );
  await mount();
  expect(host.querySelector("p[role=status]")).toBeNull();
  expect(
    host.querySelector(
      'main ol[aria-busy=true][aria-label="Checking your company"]',
    ),
  ).not.toBeNull();
});
it("keeps the login and website available without a company", async () => {
  await mount();
  expect(host.textContent).toContain("Ask your administrator");
  expect(host.textContent).toContain(
    "Ask your administrator for your company login.",
  );
  expect(host.textContent).toContain("seller@example.test");
  expect(host.textContent).toContain("Use another account");
  expect(host.querySelector('a[target="_blank"]')).not.toBeNull();
  expect(host.textContent).not.toContain("Personal");
});
it("selects a sole company even with a previous individual selection", async () => {
  choices.push(team);
  await mount();
  expect(selected).toBe("team");
  expect(host.querySelector("[data-content]")?.textContent).toBe("team");
});
it("lists only companies when a choice is needed", async () => {
  choices.push(team, { ...team, name: "Second", tenant_id: "second" });
  await mount();
  expect(host.textContent).toContain("Choose your company");
  expect(host.textContent).not.toContain("Personal");
  expect(
    host.querySelectorAll('[data-sx-feature="company_choose"]'),
  ).toHaveLength(2);
});
it("replaces an unavailable company's screen with administrator help", async () => {
  choices = [{ ...team, sales_xray_enabled: false }];
  selected = "team";
  await mount();
  expect(host.textContent).toContain("Ask your administrator");
  expect(host.textContent).not.toMatch(/price|plan|trial|personal/i);
});
it("a purchase address signed out opens only company sign-in", async () => {
  path = "/account/billing/return";
  anonymous = true;
  await mount();
  expect(host.textContent).not.toMatch(/Pricing|Refunds|create your account/i);
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  expect(host.textContent).toContain("Company login");
  expect(host.querySelector("[data-content]")).toBeNull();
  expect(calls).not.toContain("/v1/checkout");
});
it("closes commercial, setup and sign-up routes including settings aliases", () => {
  for (const route of [
    "/plans",
    "/billing",
    "/account/billing/return",
    "/settings/plan",
    "/settings/group/plan-billing",
    "/settings/invoices",
    "/settings/minutes",
    "/settings/time",
    "/settings/usage",
    "/settings/seats",
    "/settings/subscription",
    "/settings/ai-apps",
    "/pricing",
    "/refunds",
    "/welcome",
    "/login",
  ])
    expect(companyRoute(route)).toBe(false);
  expect(companyRoute("/leads")).toBe(true);
});
it("sends an invitation to the correct store only outside an installed app", () => {
  expect(invitationStore("iPhone", person)).toBe(APP_STORE_URL);
  expect(invitationStore("Android", person)).toBe(PLAY_STORE_URL);
  expect(invitationStore("Android SalesXrayApp/1", person)).toBeNull();
  expect(invitationStore("Android", null)).toBeNull();
  expect(invitationStore("Desktop", person)).toBeNull();
});

it.each(["Android SalesXrayApp/1", "iPhone SalesXrayApp/1", "Browser"])(
  "an existing %s session without a company sees help and can switch accounts",
  async (ua) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
    choices = [];
    selected = null;
    const replace = vi
      .spyOn(window.location, "replace")
      .mockImplementation(() => {});
    localStorage.setItem("sx.lastSignIn", "google");
    await mount();
    expect(host.textContent).toContain(
      "Ask your administrator for an invitation.",
    );
    expect(
      host.querySelector('a[href="/organisation/invites"]')?.textContent,
    ).toContain("Join with an invitation");
    expect(host.textContent).toContain("seller@example.test");
    expect(host.textContent?.includes("Create your company")).toBe(
      ua === "Browser",
    );
    expect(host.textContent).not.toMatch(/personal|trial|price|checkout/i);
    expect(host.querySelector('a[href$="/help/your-data"]')).not.toBeNull();
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('[data-sx-feature="company_logout"]')!
        .click(),
    );
    expect(calls).toContain("/v1/auth/logout");
    expect(localStorage.getItem("sx.lastSignIn")).toBeNull();
    expect(replace).toHaveBeenCalledWith(
      new URL("/login", location.origin).href,
    );
  },
);
it("a website user creates only after entering a company name and confirming", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Browser");
  choices = [];
  selected = null;
  const replace = vi
    .spyOn(window.location, "replace")
    .mockImplementation(() => {});
  await mount();
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[data-sx-feature="company_start"]')!
      .click(),
  );
  expect(calls).not.toContain("/v1/organisation");
  host.querySelector<HTMLInputElement>("#new-company")!.value = "Company";
  await act(async () => {
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(calls.filter((url) => url === "/v1/organisation")).toHaveLength(1);
  expect(selected).toBe(person);
  expect(replace).toHaveBeenCalledWith(
    new URL("/dashboard", location.origin).href,
  );
});
it("after installation a pending invitation opens only the accepted company", async () => {
  choices = [];
  selected = null;
  const replace = vi
    .spyOn(window.location, "replace")
    .mockImplementation(() => {});
  invited = true;
  await mount();
  expect(host.textContent).toContain("Join First");
  expect(calls).not.toContain("/v1/context");
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[data-sx-feature="company_invite_join"]',
      )!
      .click(),
  );
  expect(selected).toBe(person);
  expect(replace).toHaveBeenCalledWith(new URL("/leads", location.origin).href);
});
it("the data page prepares the requested scope without submitting anything", async () => {
  const { DataHelp } = await import("./company-connect");
  await act(async () => root.render(<DataHelp />));
  const [action, scope] = host.querySelectorAll("select");
  const draft = () =>
    new URL(host.querySelector<HTMLAnchorElement>('a[href^="mailto:"]')!.href);
  expect(draft().searchParams.get("subject")).toBe("Copy of my data");
  await act(async () => {
    action.value = "Request deletion";
    action.dispatchEvent(new Event("change", { bubbles: true }));
    scope.value = "Connected apps";
    scope.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(draft().searchParams.get("subject")).toBe("Delete my data");
  expect(draft().searchParams.get("body")).toContain("Connected apps");
  expect(calls).toEqual(["/v1/me"]);
  expect(host.textContent).toContain("Use another account");
  expect(host.textContent).toContain("seller@example.test");
  expect(host.textContent).toContain("Nothing is deleted automatically");
});

it.each(["google", "apple", "password"])(
  "clears %s hints offline and waits for server sign-out across reopening",
  async (method) => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    const replace = vi
      .spyOn(window.location, "replace")
      .mockImplementation(() => {});
    await mount();
    localStorage.setItem("sx.lastSignIn", method);
    sessionStorage.setItem("sx.signIn.redirect", method);
    sessionStorage.setItem("sx.signIn.result", method);
    online.mockReturnValue(false);
    offline = true;
    await act(async () => {
      window.dispatchEvent(new Event("offline"));
      host
        .querySelector<HTMLButtonElement>('[data-sx-feature="company_logout"]')!
        .click();
    });
    expect(host.textContent).toContain("Signed out on this device");
    expect(host.textContent).not.toContain("seller@example.test");
    expect(localStorage.getItem("sx.lastSignIn")).toBeNull();
    expect(sessionStorage.getItem("sx.signIn.redirect")).toBeNull();
    expect(sessionStorage.getItem("sx.signIn.result")).toBeNull();
    expect(localStorage.getItem(LAST_ACCESS_KEY)).toBeNull();
    expect(calls).not.toContain("/v1/auth/logout");
    await act(async () => root.unmount());
    root = createRoot(host);
    path = "/leads";
    calls.length = 0;
    await mount();
    expect(calls).toEqual([]);
    expect(host.querySelector("[data-content]")).toBeNull();
    expect(replace).not.toHaveBeenCalled();
    offline = false;
    online.mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(calls).toEqual(["/v1/auth/logout"]);
    expect(localStorage.getItem("sx.pending-logout")).toBeNull();
    expect(replace).toHaveBeenCalledWith(
      new URL("/login", location.origin).href,
    );
  },
);

it("can open another company if the remembered company’s access has ended", async () => {
  choices = [
    { ...team, sales_xray_enabled: false },
    { ...team, tenant_id: "other", name: "Second" },
  ];
  selected = "team";
  const replace = vi
    .spyOn(window.location, "replace")
    .mockImplementation(() => {});
  await mount();
  expect(host.textContent).toContain("Ask your administrator");
  const choicesHere = host.querySelectorAll<HTMLButtonElement>(
    '[data-sx-feature="company_choose"]',
  );
  expect(choicesHere).toHaveLength(1);
  expect(choicesHere[0].textContent).toBe("Second");
  await act(async () => choicesHere[0].click());
  expect(selected).toBe("other");
  expect(replace).toHaveBeenCalledWith(new URL("/leads", location.origin).href);
});
it("does not substitute another pending invitation for a stale link", async () => {
  invited = true;
  choices = [];
  selected = null;
  path = "/organisation/invites";
  history.replaceState(
    null,
    "",
    path + "?invite_id=00000000-bbbb-4000-8000-000000000001",
  );
  await mount();
  expect(host.textContent).toContain(
    "This invitation isn’t open for this login",
  );
  expect(
    host.querySelector('[data-sx-feature="company_invite_join"]'),
  ).toBeNull();
  expect(calls).not.toContain("/v1/context");
});
it("retries a lost context response without accepting the invitation twice", async () => {
  invited = true;
  choices = [];
  selected = null;
  path = "/organisation/invites";
  history.replaceState(null, "", path + "?invite_id=" + person);
  const replace = vi
    .spyOn(window.location, "replace")
    .mockImplementation(() => {});
  await mount();
  const join = () =>
    act(async () =>
      host
        .querySelector<HTMLButtonElement>(
          '[data-sx-feature="company_invite_join"]',
        )!
        .click(),
    );
  contextFails = true;
  await join();
  expect(host.textContent).toContain("Open First");
  expect(replace).not.toHaveBeenCalled();
  contextFails = false;
  await join();
  expect(calls.filter((url) => url.endsWith("/accept"))).toHaveLength(1);
  expect(selected).toBe(person);
  expect(replace).toHaveBeenCalledWith(new URL("/leads", location.origin).href);
});

it.each([true, false])(
  "website data help opens without a selected company (anonymous %s)",
  async (signedOut) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Browser");
    path = "/help/your-data";
    choices = [];
    selected = null;
    anonymous = signedOut;
    const { DataHelp } = await import("./company-connect");
    await act(async () =>
      root.render(
        <AppSession>
          <DataHelp />
        </AppSession>,
      ),
    );
    expect(host.querySelector("h1")?.textContent).toBe("Help and your data");
    expect(host.querySelector('a[href^="mailto:"]')).not.toBeNull();
    expect(host.textContent).not.toContain("Create your company");
    expect(calls).not.toContain("/v1/context");
  },
);

it.each(["/privacy", "/contact", "/terms", "/data-deletion"])(
  "opens %s without signing in",
  async (route) => {
    path = route;
    anonymous = true;
    await mount();
    expect(host.querySelector("[data-content]")).not.toBeNull();
    expect(calls).not.toContain("/v1/context");
  },
);

it("offers deletion before a signed-in seller has a company", async () => {
  choices = [];
  selected = null;
  await mount();
  expect(host.textContent).toContain("Delete account");
});
it.each(["Android SalesXrayApp/2 SalesXrayCompany/1", "Browser"])(
  "draws the deletion row as a list's row, without a stray mark, on %s",
  async (device) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(device);
    // A phone's width: a computer draws no list here.
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    choices = [];
    selected = null;
    await mount();
    const row = [...host.querySelectorAll("li")].find((item) =>
      item.textContent?.includes("Delete account"),
    )!;
    const list = row.parentElement!;
    expect(list.tagName).toBe("UL");
    expect(list.className).toBe(styles.rows);
    const css = readFileSync(
      join(process.cwd(), "app/company-door.module.css"),
      "utf8",
    );
    expect(/\.rows \{([^}]*)\}/.exec(css)![1]).toMatch(/list-style: none;/);
  },
);
it("leaves the deletion form its own box and buttons without a company", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const answer = fetch;
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    url === "/v1/me/account-deletion"
      ? Promise.resolve(
          Response.json({
            confirm_word: "DELETE",
            fresh_sign_in: true,
            fresh_minutes: 10,
            staff: false,
            transfer_first: [],
            closes_with_account: [],
          }),
        )
      : answer(url, init),
  );
  // The real rules, under the names the page gives them. The page's own come
  // last, so only their reach decides. This DOM can't read "not inside a
  // region", so what is inside carries a mark that says the same.
  const sheet = document.createElement("style");
  sheet.textContent = (
    [
      ["account-view", view],
      ["account-delete", own],
      ["company-door", styles],
    ] as const
  )
    .map(([file, names]) =>
      readFileSync(join(process.cwd(), `app/${file}.module.css`), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replaceAll(':not([role="region"] *)', ":not([data-inside])")
        .replace(/\.([a-zA-Z][\w-]*)/g, (_, name) => `.${names[name] ?? name}`),
    )
    .concat(":root { --lx-line-strong: gray; }")
    .join("\n");
  document.head.append(sheet);
  try {
    choices = [];
    selected = null;
    await mount();
    await act(async () =>
      [...host.querySelectorAll("button")]
        .find((item) => item.textContent === "Delete account")!
        .click(),
    );
    host
      .querySelectorAll('[role="region"] *')
      .forEach((item) => item.setAttribute("data-inside", ""));
    const look = (feature: string) =>
      getComputedStyle(
        host.querySelector(`[data-sx-feature="account_delete_${feature}"]`)!,
      );
    expect(look("typed").borderTopStyle).toBe("solid");
    expect(look("typed").paddingLeft).toBe("12px");
    expect(look("delete_my_account").paddingLeft).toBe("16px");
    expect(look("delete_my_account").opacity).toBe("0.45");
    expect(look("cancel").borderTopStyle).toBe("solid");
    expect(look("cancel").paddingLeft).toBe("14px");
    expect(look("how_deletion_works").textDecoration).not.toBe("none");
  } finally {
    sheet.remove();
  }
});
it("shows a closure receipt without promising an email", async () => {
  path = "/account-closed";
  anonymous = true;
  await mount();
  expect(host.textContent).toContain("Your account is closed");
  expect(host.textContent).not.toMatch(/email|trial|billing|pricing/i);
});

it.each([
  "/coaching",
  "/chats",
  "/review",
  "/settings/apps",
  "/analysis/new",
  "/leads/alerts",
])("keeps %s outside the company phone screens", async (route) => {
  choices = [team];
  selected = "team";
  path = route;
  const replace = vi
    .spyOn(window.location, "replace")
    .mockImplementation(() => {});
  await mount();
  expect(host.querySelector("[data-content]")).toBeNull();
  expect(replace).toHaveBeenCalledWith(
    new URL("/dashboard", location.origin).href,
  );
});
it.each(["Browser", "Android SalesXrayApp/1"])(
  "keeps the existing pages for %s",
  async (ua) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
    path = "/coaching";
    choices = [team];
    selected = "team";
    await mount();
    expect(host.querySelector("[data-content]")?.textContent).toBe("team");
  },
);
it("supports expanded company navigation only when enabled by the server", async () => {
  choices = [team];
  selected = "team";
  path = "/coaching";
  expanded = true;
  await mount();
  expect(host.querySelector("[data-content]")?.textContent).toBe("team");
  expect(companyRoute("/plans", true)).toBe(false);
});

it.each([
  "Android SalesXrayApp/1",
  "iPhone SalesXrayApp/1",
  "Android SalesXrayApp/2 SalesXrayCompany/1",
])("lists an invitation from the phone link on %s", async (ua) => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
  choices = [];
  selected = null;
  invited = true;
  path = "/organisation/invites";
  history.replaceState(null, "", path);
  await mount();
  expect(calls).toContain("/v1/organisation/invites");
  expect(host.textContent).toContain("Join First");
  expect(calls).not.toContain("/v1/context");
});
it("keeps the invitation address when continuing in the phone browser", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone");
  history.replaceState(null, "", "/organisation/invites?invite_id=" + person);
  await act(async () =>
    root.render(
      <InvitationLanding>
        <span>Sign in here</span>
      </InvitationLanding>,
    ),
  );
  expect(host.querySelector("a")?.href).toBe(APP_STORE_URL);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        'button[data-sx-feature="company_invitation_browser"]',
      )!
      .click(),
  );
  expect(host.textContent).toBe("Sign in here");
  expect(location.search).toBe("?invite_id=" + person);
});

it.each([
  "Browser",
  "Android SalesXrayApp/2 SalesXrayCompany/1",
  "iPhone SalesXrayApp/2 SalesXrayCompany/1",
])("opens the sole company with a notice on %s", async (agent) => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
  const notice = vi.spyOn(notices, "notify").mockImplementation(() => {});
  choices = [team];
  selected = null;
  const answers = fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const response = await answers(url, init);
    if (url === "/v1/me/workspaces") {
      response.headers.set("x-ac-workspace-left", "previous");
      response.headers.set("x-ac-workspace-left-name", "Previous");
    }
    return response;
  });
  await mount();
  expect(calls.filter((url) => url === "/v1/context")).toHaveLength(1);
  expect(selected).toBe("team");
  expect(host.querySelector("[data-content]")?.textContent).toBe("team");
  expect(notice).toHaveBeenCalledWith(
    expect.objectContaining({
      id: "workspace-left",
      message: "You're in First now.",
    }),
  );
});
