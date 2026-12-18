// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({
  notices: [] as unknown[],
  trips: [] as string[],
}));
vi.mock("./notice-center", () => ({
  notify: (notice: unknown) => seen.notices.push(notice),
}));
// Logos load their artwork with fetch; these tests count the account's own calls.
vi.mock("./ui/brand-tile", () => ({ BrandTile: () => null }));
vi.mock("./sign-in-connect", () => ({
  goToProvider: (url: string) => seen.trips.push(url),
}));

import {
  connectReturnNotice,
  parseSignInMethods,
  SignInMethods,
} from "./sign-in-methods";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const LISTING = {
  methods: [
    {
      kind: "email_code",
      added_at: null,
      last_used_at: null,
      removable: false,
    },
    {
      kind: "password",
      added_at: "2026-09-01T10:00:00+00:00",
      last_used_at: null,
      removable: false,
    },
    {
      kind: "google",
      added_at: "2026-10-01T10:00:00+00:00",
      last_used_at: "2026-10-18T09:00:00+00:00",
      removable: true,
    },
  ],
  fresh_sign_in: true,
  fresh_minutes: 10,
};

async function flush() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

function button(text: string) {
  return Array.from(host.querySelectorAll("button")).find((item) =>
    item.textContent?.includes(text),
  );
}

beforeEach(() => {
  seen.notices = [];
  seen.trips = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("loads only once Security is open, then lists each way in", async () => {
  const fetcher = vi.fn(async () => Response.json(LISTING));
  vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<SignInMethods active={false} />));
  await flush();
  expect(fetcher).not.toHaveBeenCalled();
  await act(async () => root.render(<SignInMethods active />));
  await flush();
  expect(fetcher).toHaveBeenCalledWith(
    "/v1/me/sign-in-methods",
    expect.anything(),
  );
  expect(host.textContent).toContain("Email code");
  expect(host.textContent).toContain("Password");
  expect(host.textContent).toContain("Added 1 Oct 2026, last used 18 Oct 2026");
  const removes = Array.from(host.querySelectorAll("button")).filter((item) =>
    item.textContent?.includes("Remove"),
  );
  expect(removes).toHaveLength(1);
});

it("removes Google only on the second click, then reads the list again", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/remove")) return Response.json({ removed: "google" });
      return Response.json(
        calls.length > 2
          ? { ...LISTING, methods: LISTING.methods.slice(0, 2) }
          : LISTING,
      );
    }),
  );
  await act(async () => root.render(<SignInMethods active />));
  await flush();
  await act(async () => button("Remove")!.click());
  await flush();
  expect(calls).toEqual(["GET /v1/me/sign-in-methods"]);
  expect(button("Remove Google?")).toBeTruthy();
  await act(async () => button("Remove Google?")!.click());
  await flush();
  expect(calls).toEqual([
    "GET /v1/me/sign-in-methods",
    "POST /v1/me/sign-in-methods/google/remove",
    "GET /v1/me/sign-in-methods",
  ]);
  expect(host.textContent).not.toContain("Google");
});

it("asks for a fresh sign-in when the server says the session is too old", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith("/remove")
        ? Response.json(
            { detail: { code: "fresh_sign_in", message: "Sign in again." } },
            { status: 409 },
          )
        : Response.json(LISTING),
    ),
  );
  await act(async () => root.render(<SignInMethods active />));
  await flush();
  await act(async () => button("Remove")!.click());
  await act(async () => button("Remove Google?")!.click());
  await flush();
  expect(host.textContent).toContain(
    "sign out below and sign in again, then remove it within 10 minutes",
  );
});

it("reads only the methods it knows and never offers to remove email or password", () => {
  const parsed = parseSignInMethods({
    methods: [
      { kind: "password", removable: true },
      { kind: "passkey", removable: true },
      { kind: "facebook", removable: true },
    ],
  });
  expect(
    parsed?.methods.map((method) => [method.kind, method.removable]),
  ).toEqual([
    ["password", false],
    ["facebook", true],
  ]);
  expect(parsed?.freshMinutes).toBe(10);
  expect(parseSignInMethods(null)).toBeNull();
  expect(parseSignInMethods({ methods: "x" })).toBeNull();
});

const WITH_CONNECT = {
  ...LISTING,
  available: [
    { kind: "google", label: "Google", connected: true },
    { kind: "facebook", label: "Facebook", connected: false },
  ],
};

it("offers Connect only for providers this environment has and the account lacks", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(WITH_CONNECT)),
  );
  await act(async () => root.render(<SignInMethods active />));
  await flush();
  expect(host.querySelector('[data-connect="facebook"]')).not.toBeNull();
  expect(host.querySelector('[data-connect="google"]')).toBeNull();
  expect(host.querySelector('[data-connect="apple"]')).toBeNull();
  expect(
    Array.from(host.querySelectorAll("button")).filter(
      (item) => item.textContent === "Connect",
    ),
  ).toHaveLength(1);
  expect(host.textContent).toContain(
    "Not connected. Sign in with your Facebook account too.",
  );
});

it("connects Facebook by a full-page trip there and back to this section", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return url.endsWith("/connect")
        ? Response.json({
            redirect_url: "https://www.facebook.com/v21.0/dialog/oauth?state=x",
          })
        : Response.json(WITH_CONNECT);
    }),
  );
  await act(async () => root.render(<SignInMethods active />));
  await flush();
  await act(async () => button("Connect")!.click());
  await flush();
  const post = calls.find((call) => call.url.endsWith("/connect"));
  expect(post?.url).toBe("/v1/me/sign-in-methods/facebook/connect");
  expect(post?.init?.method).toBe("POST");
  expect(JSON.parse(String(post?.init?.body))).toEqual({
    return_to: "/settings/security",
  });
  expect(seen.trips).toEqual([
    "https://www.facebook.com/v21.0/dialog/oauth?state=x",
  ]);
  expect(window.sessionStorage.getItem("sx.signInConnect")).toBe("facebook");
  window.sessionStorage.clear();
});

it("asks for a fresh sign-in before connecting when the session is too old", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith("/connect")
        ? Response.json(
            { detail: "Sign in again first.", code: "fresh_sign_in" },
            { status: 403 },
          )
        : Response.json(WITH_CONNECT),
    ),
  );
  await act(async () => root.render(<SignInMethods active />));
  await flush();
  await act(async () => button("Connect")!.click());
  await flush();
  expect(seen.trips).toEqual([]);
  expect(host.textContent).toContain(
    "sign out below and sign in again, then connect it within 10 minutes",
  );
  expect(seen.notices).toEqual([
    expect.objectContaining({ title: "Sign in again to connect" }),
  ]);
});

it("shows the server's words when a connect is refused", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith("/connect")
        ? Response.json(
            { detail: "Facebook isn't offered here.", code: "not_configured" },
            { status: 404 },
          )
        : Response.json(WITH_CONNECT),
    ),
  );
  await act(async () => root.render(<SignInMethods active />));
  await flush();
  await act(async () => button("Connect")!.click());
  await flush();
  expect(seen.notices).toEqual([
    expect.objectContaining({
      tone: "error",
      title: "Facebook wasn’t connected",
      message: "Facebook isn't offered here.",
    }),
  ]);
});

it("inside the phone app, says where to connect instead of offering it", async () => {
  vi.stubGlobal("SXPhone", {
    postMessage: () => undefined,
    addEventListener: () => undefined,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(WITH_CONNECT)),
  );
  await act(async () => root.render(<SignInMethods active />));
  await flush();
  expect(button("Connect")).toBeUndefined();
  expect(host.textContent).toContain(
    "Connect Facebook from a computer or your phone’s browser.",
  );
});

it("in the iPhone app, offers other accounts only beside Apple, and keeps Remove", async () => {
  const agent = vi.spyOn(navigator, "userAgent", "get");
  agent.mockReturnValue(
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 SalesXrayApp/0.3",
  );
  const listed = async (available: unknown[]) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ...LISTING, available })),
    );
    await act(async () => root.render(null));
    await act(async () => root.render(<SignInMethods active />));
    await flush();
  };
  const facebook = { kind: "facebook", label: "Facebook", connected: false };
  const apple = { kind: "apple", label: "Apple", connected: false };
  const google = {
    kind: "google",
    label: "Google",
    connected: true,
    add_another: true,
  };
  try {
    await listed([google, facebook]);
    expect(host.querySelector("[data-connect]")).toBeNull();
    expect(host.textContent).toContain("Google");
    expect(button("Remove")).toBeTruthy();
    await listed([google, apple, facebook]);
    expect(host.querySelector('[data-connect="apple"]')).not.toBeNull();
    expect(host.querySelector('[data-connect="facebook"]')).not.toBeNull();
  } finally {
    agent.mockRestore();
  }
});

it("keeps the iPhone app's rule in a phone's Settings rows", async () => {
  // A phone: happy-dom's own window is a computer's width.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  const agent = vi.spyOn(navigator, "userAgent", "get");
  agent.mockReturnValue(
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 SalesXrayApp/0.3",
  );
  const listed = async (available: unknown[]) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ...LISTING, available })),
    );
    await act(async () => root.render(null));
    await act(async () => root.render(<SignInMethods active rows />));
    await flush();
    return host.querySelector("[data-phone-rows]")?.textContent ?? "";
  };
  const facebook = { kind: "facebook", label: "Facebook", connected: false };
  const apple = { kind: "apple", label: "Apple", connected: false };
  try {
    const alone = await listed([facebook]);
    expect(alone).toContain("Google");
    expect(alone).not.toContain("Facebook");
    expect(button("Remove")).toBeTruthy();
    const both = await listed([apple, facebook]);
    expect(both).toContain("Apple");
    expect(both).toContain("Facebook");
  } finally {
    agent.mockRestore();
  }
});

it("says how the trip went once on the way back, then drops the query", async () => {
  window.history.replaceState(
    null,
    "",
    "/settings/security?connected=facebook&tab=x",
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(WITH_CONNECT)),
  );
  await act(async () => root.render(<SignInMethods active />));
  await flush();
  expect(seen.notices).toEqual([
    expect.objectContaining({
      tone: "success",
      title: "Facebook is connected",
    }),
  ]);
  expect(window.location.search).toBe("?tab=x");
  window.history.replaceState(null, "", "/");
});

it("words every way back from a provider", () => {
  expect(connectReturnNotice("", null)).toBeNull();
  expect(connectReturnNotice("?connect_error=in_use", "google")).toMatchObject({
    tone: "error",
    title: "That Google account is already used by another Sales XRay account",
  });
  expect(
    connectReturnNotice("?connect_error=cancelled", "apple"),
  ).toMatchObject({ tone: "info", title: "Apple wasn’t connected" });
  expect(connectReturnNotice("?connect_error=failed", null)).toMatchObject({
    tone: "error",
    title: "Couldn’t connect that account",
  });
  expect(connectReturnNotice("?connected=evil", "nope")).toMatchObject({
    title: "That account is connected",
  });
});

it("reads the Connect list, trusting the account's own methods", () => {
  const parsed = parseSignInMethods({
    ...LISTING,
    available: [
      { kind: "google", label: "Google", connected: false },
      { kind: "passkey", label: "Passkey", connected: false },
      { kind: "apple", connected: false },
    ],
  });
  expect(parsed?.available).toEqual([
    {
      kind: "google",
      label: "Google",
      connected: true,
      addAnother: false,
      atLimit: false,
    },
    {
      kind: "apple",
      label: "Apple",
      connected: false,
      addAnother: false,
      atLimit: false,
    },
  ]);
  expect(parseSignInMethods({ methods: [] })?.available).toEqual([]);
});

// Wise Life, 18 Nov 2026: one person, two Google logins.
const TWO_GOOGLE = {
  ...LISTING,
  methods: [
    ...LISTING.methods.slice(0, 2),
    {
      ...LISTING.methods[2],
      accounts: [
        {
          id: "acc-1",
          added_at: "2026-10-01T10:00:00+00:00",
          last_used_at: "2026-10-18T09:00:00+00:00",
          removable: true,
          email: "work@example.test",
        },
        {
          id: "acc-2",
          added_at: "2026-11-18T09:00:00+00:00",
          last_used_at: null,
          removable: true,
        },
      ],
    },
  ],
  available: [
    { kind: "google", label: "Google", connected: true, add_another: true },
  ],
};

it("offers another Google account once Google is connected", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/connect"))
        return Response.json({
          redirect_url: "https://accounts.google.com/o/oauth2/v2/auth?x=1",
        });
      return Response.json({
        ...LISTING,
        available: [
          {
            kind: "google",
            label: "Google",
            connected: true,
            add_another: true,
          },
        ],
      });
    }),
  );
  await act(async () => root.render(<SignInMethods active />));
  await flush();
  expect(host.querySelector('[data-connect="google"]')).not.toBeNull();
  expect(host.textContent).toContain("Add another Google account");
  expect(host.textContent).toContain(
    "Work and personal Google logins? Connect up to 5, and each one signs you in here.",
  );
  await act(async () => button("Connect")!.click());
  await flush();
  expect(calls).toContain("POST /v1/me/sign-in-methods/google/connect");
  expect(seen.trips).toEqual([
    "https://accounts.google.com/o/oauth2/v2/auth?x=1",
  ]);
});

it("lists each Google account and removes only the one asked", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.includes("/remove"))
        return Response.json({ removed: "google", account: "acc-2" });
      return Response.json(TWO_GOOGLE);
    }),
  );
  await act(async () => root.render(<SignInMethods active />));
  await flush();
  expect(host.textContent).toContain("Google account 1");
  expect(host.textContent).toContain("Google account 2");
  expect(host.textContent).toContain("Added 18 Nov 2026");
  // Each account says which Google it is; one not used since has no email yet.
  expect(host.textContent).toContain("work@example.test, Added 1 Oct 2026");
  expect(host.textContent).not.toContain("null");
  const removes = Array.from(host.querySelectorAll("button")).filter((item) =>
    item.textContent?.includes("Remove"),
  );
  expect(removes).toHaveLength(2);
  await act(async () => removes[1]!.click());
  await flush();
  await act(async () => button("Remove Google account 2?")!.click());
  await flush();
  expect(calls).toContain(
    "POST /v1/me/sign-in-methods/google/remove?account_id=acc-2",
  );
  expect(seen.notices).toContainEqual(
    expect.objectContaining({ title: "Google account 2 sign-in removed" }),
  );
});

it("reads each provider account and the add-another offer", () => {
  const parsed = parseSignInMethods(TWO_GOOGLE);
  expect(parsed?.methods[2]?.accounts.map((account) => account.id)).toEqual([
    "acc-1",
    "acc-2",
  ]);
  expect(parsed?.methods[2]?.accounts.map((account) => account.email)).toEqual([
    "work@example.test",
    null,
  ]);
  expect(parsed?.methods[0]?.accounts).toEqual([]);
  expect(parsed?.available).toEqual([
    {
      kind: "google",
      label: "Google",
      connected: true,
      addAnother: true,
      atLimit: false,
    },
  ]);
  expect(parsed?.maxAccounts).toBe(5);
});

// Owner, 19 Nov 2026: work and personal Gmails, up to the server's limit.
it("says when no more Google accounts can be added, and why a trip came back", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        ...TWO_GOOGLE,
        available: [
          {
            kind: "google",
            label: "Google",
            connected: true,
            add_another: false,
            at_limit: true,
          },
        ],
        max_accounts: 5,
      }),
    ),
  );
  await act(async () => root.render(<SignInMethods active />));
  await flush();
  expect(host.querySelector('[data-connect="google"]')).toBeNull();
  expect(host.querySelector('[data-connect-full="google"]')?.textContent).toBe(
    "You have 5 Google accounts, the most allowed. Remove one to add another.",
  );
  expect(connectReturnNotice("?connect_error=limit", "google")).toMatchObject({
    tone: "info",
    title: "Google wasn’t connected",
  });
});
