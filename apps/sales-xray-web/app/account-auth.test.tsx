// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountAuth } from "./account-auth";
import { FACEBOOK_NOT_READY } from "./account-auth-client";
import { AUTH_COMPLETE_MESSAGE } from "./account-auth-client";
import { IN_APP_ATTRIBUTE } from "./in-app";
import { ThemeProvider } from "./lightbox/theme-provider";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const file = { name: "Selected call.wav", size: 128 };
const config = {
  enabled: true,
  consent_version: "terms-v1",
  google_enabled: true,
  expires_in_seconds: 600,
  resend_after_seconds: 60,
};
const identity = {
  authenticated: true,
  person_id: "eaed7960-d4d0-4675-bd34-5b6a7d9c598d",
  account_created: false,
  profile_complete: false,
};
const session = {
  person_id: identity.person_id,
  session_id: "6d5be9d7-bce6-49c0-9f67-3e68e5de9b45",
  selected_tenant_id: null,
  workspaces: [],
};

async function flush() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

async function changeInput(selector: string, value: string) {
  const input = host.querySelector<HTMLInputElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function click(text: string) {
  const button = Array.from(host.querySelectorAll("button")).find((item) =>
    item.textContent?.includes(text),
  );
  if (!button) throw new Error(`Missing button: ${text}`);
  await act(async () => button.click());
  await flush();
}

async function submit(selector = "form") {
  await act(async () => {
    host
      .querySelector<HTMLFormElement>(selector)!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await flush();
}

beforeEach(() => {
  // The "Last used" tag reads this device's storage; each test starts with none.
  window.localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("renders all three local preview states without auth traffic or success callbacks", async () => {
  const fetcher = vi.fn();
  const onAuthenticated = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  for (const previewState of [
    "auth.email",
    "auth.code",
    "auth.error",
  ] as const) {
    await act(async () =>
      root.render(
        <AccountAuth
          key={previewState}
          selectedFile={file}
          onAuthenticated={onAuthenticated}
          previewState={previewState}
        />,
      ),
    );
    await flush();
    expect(host.textContent).toContain(file.name);
    expect(host.textContent).toContain("not uploaded yet");
    if (previewState === "auth.code")
      expect(host.textContent).toContain("Check your email.");
    if (previewState === "auth.error")
      expect(host.textContent).toContain(
        "Email code sign-in isn’t available right now.",
      );
  }
  expect(fetcher).not.toHaveBeenCalled();
  expect(onAuthenticated).not.toHaveBeenCalled();
});

// /review-fixture/sign-in: a provider press goes to the fixture, never to the
// provider, and the password step has its own still view.
it("hands a provider press to the review fixture and opens nothing", async () => {
  const fetcher = vi.fn(async () =>
    Response.json({ ...config, facebook_enabled: true }),
  );
  const open = vi.fn();
  const reviewProvider = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("open", open);
  await act(async () =>
    root.render(
      <AccountAuth onAuthenticated={vi.fn()} reviewProvider={reviewProvider} />,
    ),
  );
  await flush();
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  await click("Continue with Facebook");
  expect(reviewProvider).toHaveBeenCalledExactlyOnceWith("facebook");
  expect(open).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () =>
    root.render(
      <AccountAuth onAuthenticated={vi.fn()} previewState="auth.password" />,
    ),
  );
  await flush();
  expect(host.querySelector("#account-password")).not.toBeNull();
  expect(
    host.querySelector<HTMLInputElement>("#account-password-email")?.value,
  ).toBe("sample@example.test");
});

it("returns to the staged call with the same selected file and no navigation", async () => {
  const onCancel = vi.fn();
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await act(async () =>
    root.render(
      <AccountAuth
        selectedFile={file}
        onAuthenticated={vi.fn()}
        onCancel={onCancel}
        previewState="auth.email"
      />,
    ),
  );
  await flush();
  const back = Array.from(host.querySelectorAll("button")).find((item) =>
    item.textContent?.includes("Back to your call"),
  );
  expect(back).toBeTruthy();
  expect(host.querySelector('a[aria-label="Sales XRay home"]')).toBeNull();
  await act(async () => back!.click());
  expect(onCancel).toHaveBeenCalledExactlyOnceWith(file);
  expect(host.textContent).toContain(file.name);
  expect(fetcher).not.toHaveBeenCalled();
});

it("is one page of ways in: no way back to a page nobody signed out can see, no theme switch, no promises", async () => {
  // The owner, 26 Dec 2026: one page, every way to log in, nothing else.
  vi.stubGlobal("fetch", vi.fn());
  await act(async () =>
    root.render(
      <ThemeProvider controlEnabled>
        <AccountAuth onAuthenticated={vi.fn()} previewState="auth.email" />
      </ThemeProvider>,
    ),
  );
  await flush();
  expect(host.querySelector("a[href='/']")).toBeNull();
  expect(host.querySelector('button[aria-label^="Theme:"]')).toBeNull();
  expect(host.querySelectorAll("h1, h2")).toHaveLength(1);
  expect(host.querySelector("h1")?.textContent).toBe(
    "Sign in or create your account",
  );
  for (const gone of ["free", "card needed", "Back to Home", "Welcome to"])
    expect(host.textContent).not.toContain(gone);
  // The public pages stay one tap away on the website.
  expect(
    Array.from(host.querySelectorAll("nav a")).map((link) =>
      link.getAttribute("href"),
    ),
  ).toEqual([
    "/pricing",
    "/terms",
    "/privacy",
    "/refunds",
    "/delivery",
    "/contact",
  ]);
  expect(host.querySelector("nav")?.className).toContain("sx-web-only");
});

it("goes back where the page behind it is open to everyone", async () => {
  vi.stubGlobal("fetch", vi.fn());
  const onBack = vi.fn();
  await act(async () =>
    root.render(
      <AccountAuth
        onAuthenticated={vi.fn()}
        onBack={onBack}
        previewState="auth.email"
      />,
    ),
  );
  await click("Back");
  expect(onBack).toHaveBeenCalledOnce();
});

it("keeps the local file through explicit consent, neutral code request and verified account", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.includes("/config")) return Response.json(config);
      if (url.includes("/request"))
        return Response.json(
          { accepted: true, expires_in_seconds: 600, resend_after_seconds: 60 },
          { status: 202 },
        );
      if (url.includes("/verify")) return Response.json(identity);
      if (url === "/v1/me/workspaces") return Response.json(session);
      throw new Error(`Unexpected ${url}`);
    }),
  );
  const onAuthenticated = vi.fn();
  await act(async () =>
    root.render(
      <AccountAuth selectedFile={file} onAuthenticated={onAuthenticated} />,
    ),
  );
  await flush();
  expect(host.textContent).toContain(file.name);
  expect(
    host
      .querySelector('label input[type="checkbox"]')
      ?.parentElement?.textContent?.replace(/\s+/g, " ")
      .trim(),
  ).toBe(
    "I confirm that I am 18 or older and accept the current Authority Closers Terms and Privacy notice for my Authority Closers account.",
  );
  await changeInput("#account-email", "first@example.test");
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  await submit();
  expect(host.textContent).toContain("Check your email.");
  expect(host.textContent).toContain(
    "If this address can receive a sign-in code",
  );
  expect(host.textContent).toContain(file.name);
  const request = calls.find(({ url }) => url.endsWith("/request"))!;
  expect(JSON.parse(String(request.init.body))).toEqual({
    email: "first@example.test",
    consent: true,
    age_attested: true,
    consent_version: "terms-v1",
    surface: "sales_xray",
    return_path: "/",
  });
  expect(onAuthenticated).not.toHaveBeenCalled();
  // The sixth digit verifies by itself, once.
  await changeInput("#account-code", "123 456");
  await flush();
  expect(onAuthenticated).toHaveBeenCalledOnce();
  expect(calls.filter(({ url }) => url.endsWith("/verify"))).toHaveLength(1);
  expect(calls.map(({ url }) => url).slice(-2)).toEqual([
    "/v1/auth/email-code/verify",
    "/v1/me/workspaces",
  ]);
  expect(host.textContent).toContain(file.name);
});

it("waits for the address a code went to, not for another one", async () => {
  const sent: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes("/config")) return Response.json(config);
      if (!url.endsWith("/request")) throw new Error(`Unexpected ${url}`);
      sent.push(JSON.parse(String(init.body)).email);
      return Response.json(
        { accepted: true, expires_in_seconds: 600, resend_after_seconds: 60 },
        { status: 202 },
      );
    }),
  );
  await act(async () => root.render(<AccountAuth onAuthenticated={vi.fn()} />));
  await flush();
  await changeInput("#account-email", "frist@example.test");
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  await submit();
  await click("Change email");
  // The same one again: it says why nothing goes out.
  await changeInput("#account-email", " Frist@example.test");
  await submit();
  expect(sent).toEqual(["frist@example.test"]);
  expect(host.textContent).toContain("Please wait a moment");
  await changeInput("#account-email", "first@example.test");
  await submit();
  expect(sent).toEqual(["frist@example.test", "first@example.test"]);
  expect(host.textContent).toContain("Check your email.");
  expect(host.textContent).toContain("Resend code in");
});

it("rechecks a verified code's session without reposting or losing the file", async () => {
  let sessionReads = 0;
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.includes("/config")) return Response.json(config);
      if (url.endsWith("/request"))
        return Response.json(
          { accepted: true, expires_in_seconds: 600, resend_after_seconds: 60 },
          { status: 202 },
        );
      if (url.endsWith("/verify")) return Response.json(identity);
      if (url === "/v1/me/workspaces") {
        sessionReads += 1;
        return sessionReads === 1
          ? new Response(null, { status: 503 })
          : Response.json(session);
      }
      throw new Error(`Unexpected ${url}`);
    }),
  );
  const onAuthenticated = vi.fn();
  await act(async () =>
    root.render(
      <AccountAuth selectedFile={file} onAuthenticated={onAuthenticated} />,
    ),
  );
  await flush();
  await changeInput("#account-email", "first@example.test");
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  await submit();
  await changeInput("#account-code", "123456");
  await submit();
  expect(onAuthenticated).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Check sign-in status");
  expect(host.textContent).toContain(file.name);
  await click("Check sign-in status");
  expect(onAuthenticated).toHaveBeenCalledOnce();
  expect(calls.filter((url) => url.endsWith("/verify"))).toHaveLength(1);
  expect(sessionReads).toBe(2);
});

describe("when an email's codes or tries are used up", () => {
  const usedUp = () =>
    Response.json({ code: "email_codes_used_up" }, { status: 429 });
  const triesUsedUp = () =>
    Response.json({ code: "email_code_tries_used_up" }, { status: 429 });
  const busy = () => Response.json({ code: "rate_limited" }, { status: 429 });

  async function askForCode(answers: {
    request: () => Response;
    verify?: () => Response;
  }) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("/config")) return Response.json(config);
        if (url.endsWith("/request")) return answers.request();
        if (url.endsWith("/verify") && answers.verify) return answers.verify();
        if (url === "/v1/me/workspaces") return Response.json(session);
        throw new Error(`Unexpected ${url}`);
      }),
    );
    const onAuthenticated = vi.fn();
    await act(async () =>
      root.render(
        <AccountAuth selectedFile={file} onAuthenticated={onAuthenticated} />,
      ),
    );
    await flush();
    await changeInput("#account-email", "first@example.test");
    await act(async () =>
      host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
    );
    await submit();
    return onAuthenticated;
  }
  const said = () => host.querySelector('[role="alert"]')?.textContent;

  it("asks for the newest code, which still signs in", async () => {
    const onAuthenticated = await askForCode({
      request: usedUp,
      verify: () => Response.json(identity),
    });
    expect(said()).toContain(
      "Too many codes for this email. Use the newest one. If it no longer works, choose another way to sign in or try again in an hour.",
    );
    await changeInput("#account-code", "123456");
    await flush();
    expect(onAuthenticated).toHaveBeenCalledOnce();
  });

  it.each([
    [
      triesUsedUp,
      "Too many wrong codes. Choose another way to sign in, or try again in an hour.",
    ],
    [busy, "Please wait a moment before requesting another code."],
  ])("stays on the email step when no code helps", async (request, words) => {
    await askForCode({ request });
    expect(said()).toContain(words);
    expect(host.querySelector("#account-code")).toBeNull();
  });

  it.each([
    [
      triesUsedUp,
      "Too many wrong codes. Choose another way to sign in, or try again in an hour.",
    ],
    [busy, "Too many tries. Try again in a few minutes."],
    [
      () =>
        Response.json({ code: "email_login_code_rejected" }, { status: 400 }),
      "That code could not be verified. Check the latest email, or request a new code.",
    ],
  ])("says why a code was not taken", async (verify, words) => {
    const onAuthenticated = await askForCode({
      request: () =>
        Response.json(
          { accepted: true, expires_in_seconds: 600, resend_after_seconds: 60 },
          { status: 202 },
        ),
      verify,
    });
    await changeInput("#account-code", "123456");
    await flush();
    expect(said()).toContain(words);
    expect(onAuthenticated).not.toHaveBeenCalled();
  });

  // Its sign-in stays the one the App Store is looking at.
  it("goes on to the code as before in the iPhone app", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 SalesXrayApp/0.3",
    );
    for (const request of [usedUp, triesUsedUp]) {
      await askForCode({ request, verify: triesUsedUp });
      expect(said()).toBeUndefined();
      await changeInput("#account-code", "123456");
      await flush();
      expect(said()).toContain(
        "That code could not be verified. Check the latest email, or request a new code.",
      );
      await act(async () => root.unmount());
      root = createRoot(host);
    }
  });

  it("points a used-up password to the email code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("/config")) return Response.json(config);
        if (url.endsWith("/password/login")) return busy();
        throw new Error(`Unexpected ${url}`);
      }),
    );
    await act(async () =>
      root.render(
        <AccountAuth
          selectedFile={file}
          startWith="password"
          onAuthenticated={vi.fn()}
        />,
      ),
    );
    await flush();
    await changeInput("#account-password-email", "first@example.test");
    host.querySelector<HTMLInputElement>("#account-password")!.value =
      "synthetic-password";
    await submit();
    expect(said()).toContain(
      "Too many tries. Sign in with an email code, or try again in 15 minutes.",
    );
  });
});

it("refreshes changed consent and returns to email without losing the file or sending a code", async () => {
  let configs = 0;
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.includes("/config")) {
        configs += 1;
        return Response.json({
          ...config,
          consent_version: configs === 1 ? "terms-v1" : "terms-v2",
        });
      }
      throw new Error(`Unexpected mutation: ${url}`);
    }),
  );
  const onAuthenticated = vi.fn();
  await act(async () =>
    root.render(
      <AccountAuth selectedFile={file} onAuthenticated={onAuthenticated} />,
    ),
  );
  await flush();
  await changeInput("#account-email", "first@example.test");
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  await submit();
  expect(calls.filter((url) => url.endsWith("/request"))).toHaveLength(0);
  expect(host.textContent).toContain("Terms or sign-in settings changed");
  expect(host.textContent).toContain(file.name);
  expect(
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked,
  ).toBe(false);
  expect(onAuthenticated).not.toHaveBeenCalled();
});

it("recovers when consent changes after preflight and the code request is rejected", async () => {
  let configs = 0;
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.includes("/config")) {
        configs += 1;
        return Response.json({
          ...config,
          consent_version: configs < 3 ? "terms-v1" : "terms-v2",
        });
      }
      if (url.endsWith("/request")) return new Response(null, { status: 409 });
      throw new Error(`Unexpected ${url}`);
    }),
  );
  await act(async () =>
    root.render(<AccountAuth selectedFile={file} onAuthenticated={vi.fn()} />),
  );
  await flush();
  await changeInput("#account-email", "first@example.test");
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  await submit();
  expect(calls.filter((url) => url.includes("/config?"))).toHaveLength(3);
  expect(host.textContent).toContain("Terms or sign-in settings changed");
  expect(host.textContent).toContain(file.name);
  expect(
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked,
  ).toBe(false);
});

it("keeps Google in a blank popup until fresh consent policy is confirmed", async () => {
  let configs = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("/config")) {
        configs += 1;
        return Response.json({
          ...config,
          consent_version: configs === 1 ? "terms-v1" : "terms-v2",
        });
      }
      throw new Error(`Unexpected ${url}`);
    }),
  );
  const assign = vi.fn();
  const close = vi.fn();
  const open = vi.fn().mockReturnValue({ close, location: { assign } });
  vi.stubGlobal("open", open);
  await act(async () =>
    root.render(<AccountAuth selectedFile={file} onAuthenticated={vi.fn()} />),
  );
  await flush();
  // Never greyed out (owner, 23 Oct 2026): pressing it before the box is
  // ticked points at the box and opens nothing.
  expect(
    Array.from(host.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Continue with Google"),
    )?.disabled,
  ).toBe(false);
  await click("Continue with Google");
  expect(open).not.toHaveBeenCalled();
  expect(host.querySelector("#account-consent-nudge")?.textContent).toBe(
    "Tick this box to continue.",
  );
  expect(
    host.querySelector('label[data-nudge="true"] input[type="checkbox"]'),
  ).toBeTruthy();
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  await click("Continue with Google");
  expect(assign).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalled();
  expect(host.textContent).toContain("Terms or sign-in settings changed");
  expect(host.textContent).toContain(file.name);
  expect(
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked,
  ).toBe(false);
});

it("signs an existing account in with a password in the same document", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.includes("/config")) return Response.json(config);
      if (url === "/v1/auth/password/login")
        return Response.json({ authenticated: true });
      if (url === "/v1/me/workspaces") return Response.json(session);
      throw new Error(`Unexpected ${url}`);
    }),
  );
  const onAuthenticated = vi.fn();
  await act(async () =>
    root.render(
      <AccountAuth selectedFile={file} onAuthenticated={onAuthenticated} />,
    ),
  );
  await flush();
  await click("Use my existing password");
  await changeInput("#account-password-email", "existing@example.test");
  await changeInput("#account-password", "synthetic-password");
  await submit();
  expect(calls).toEqual([
    "/v1/auth/email-code/config?surface=sales_xray",
    "/v1/auth/password/login",
    "/v1/me/workspaces",
  ]);
  expect(onAuthenticated).toHaveBeenCalledOnce();
  expect(host.textContent).toContain(file.name);
});

it("toggles password visibility accessibly without copying the secret into component state", async () => {
  const fetcher = vi.fn(async (url: string) => {
    if (url.includes("/config")) return Response.json(config);
    throw new Error(`Unexpected ${url}`);
  });
  vi.stubGlobal("fetch", fetcher);
  await act(async () =>
    root.render(<AccountAuth selectedFile={file} onAuthenticated={vi.fn()} />),
  );
  await flush();
  await click("Use my existing password");
  const password = host.querySelector<HTMLInputElement>("#account-password")!;
  const toggle = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Show password"]',
  )!;
  expect(password.type).toBe("password");
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  await changeInput("#account-password", "synthetic-password");
  await act(async () => toggle.click());
  await flush();
  expect(password.type).toBe("text");
  expect(password.value).toBe("synthetic-password");
  expect(
    host
      .querySelector('button[aria-label="Hide password"]')
      ?.getAttribute("aria-pressed"),
  ).toBe("true");
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('button[aria-label="Hide password"]')!
      .click(),
  );
  await flush();
  expect(password.type).toBe("password");
  expect(password.value).toBe("synthetic-password");
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain("synthetic-password");
});

it("requires popup origin, source and flow before checking the canonical session", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.includes("/config")) return Response.json(config);
      if (url === "/v1/auth/google/completion")
        return Response.json({ matched: true });
      if (url === "/v1/me/workspaces") return Response.json(session);
      throw new Error(`Unexpected ${url}`);
    }),
  );
  const assign = vi.fn();
  const child = {
    close: vi.fn(),
    closed: false,
    location: { assign },
  } as unknown as Window;
  const open = vi.fn().mockReturnValue(child);
  vi.stubGlobal("open", open);
  const onAuthenticated = vi.fn();
  await act(async () =>
    root.render(
      <AccountAuth selectedFile={file} onAuthenticated={onAuthenticated} />,
    ),
  );
  await flush();
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  await click("Continue with Google");
  expect(open.mock.calls[0][0]).toBe("about:blank");
  const url = new URL(assign.mock.calls[0][0], window.location.origin);
  const flow = new URLSearchParams(
    url.searchParams.get("return_path")?.split("?")[1],
  ).get("flow")!;
  expect(url.searchParams.get("consent")).toBe("true");
  expect(url.searchParams.get("age_attested")).toBe("true");
  expect(url.searchParams.get("consent_version")).toBe("terms-v1");
  expect(url.searchParams.get("action")).toBe("authenticate");
  const send = async (origin: string, source: Window, candidate: string) => {
    await act(async () =>
      window.dispatchEvent(
        new MessageEvent("message", {
          origin,
          source,
          data: {
            type: AUTH_COMPLETE_MESSAGE,
            flow: candidate,
            auth_result: "success",
          },
        }),
      ),
    );
    await flush();
  };
  await send("https://attacker.example", child, flow);
  await send(window.location.origin, window, flow);
  await send(
    window.location.origin,
    child,
    "6d5be9d7-bce6-49c0-9f67-3e68e5de9b45",
  );
  expect(calls).toEqual([
    "/v1/auth/email-code/config?surface=sales_xray",
    "/v1/auth/email-code/config?surface=sales_xray",
  ]);
  await send(window.location.origin, child, flow);
  expect(calls.slice(-2)).toEqual([
    "/v1/auth/google/completion",
    "/v1/me/workspaces",
  ]);
  expect(onAuthenticated).toHaveBeenCalledOnce();
});

it("keeps Google available when email codes are independently disabled", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.includes("/config"))
        return Response.json({ ...config, enabled: false });
      throw new Error(`Unexpected ${url}`);
    }),
  );
  const assign = vi.fn();
  vi.stubGlobal(
    "open",
    vi.fn().mockReturnValue({ close: vi.fn(), location: { assign } }),
  );
  await act(async () =>
    root.render(<AccountAuth selectedFile={file} onAuthenticated={vi.fn()} />),
  );
  await flush();
  expect(host.textContent).toContain(
    "Email code sign-in isn’t available right now.",
  );
  expect(host.textContent).toContain("Continue with Google");
  expect(host.textContent).toContain("Use my existing password");
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  await click("Continue with Google");
  expect(assign).toHaveBeenCalledOnce();
  expect(calls).not.toContain("/v1/auth/email-code/request");
});

it("does not complete Google from an old session when the receipt is unmatched", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.includes("/config")) return Response.json(config);
      if (url === "/v1/auth/google/completion")
        return Response.json({ matched: false });
      if (url === "/v1/me/workspaces") return Response.json(session);
      throw new Error(`Unexpected ${url}`);
    }),
  );
  const child = {
    close: vi.fn(),
    location: { assign: vi.fn() },
  } as unknown as Window;
  vi.stubGlobal("open", vi.fn().mockReturnValue(child));
  const onAuthenticated = vi.fn();
  await act(async () =>
    root.render(
      <AccountAuth selectedFile={file} onAuthenticated={onAuthenticated} />,
    ),
  );
  await flush();
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  await click("Continue with Google");
  const started = new URL(
    vi.mocked(child.location.assign).mock.calls[0][0],
    window.location.origin,
  );
  const flow = new URLSearchParams(
    started.searchParams.get("return_path")!.split("?")[1],
  ).get("flow")!;
  await act(async () =>
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        source: child,
        data: { type: AUTH_COMPLETE_MESSAGE, flow, auth_result: "success" },
      }),
    ),
  );
  await flush();
  expect(calls).toContain("/v1/auth/google/completion");
  expect(calls).not.toContain("/v1/me/workspaces");
  expect(onAuthenticated).not.toHaveBeenCalled();
  expect(host.textContent).toContain("could not be confirmed");
});

it("treats review_terms as terminal and clears the acknowledgement without reading an old session", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.includes("/config")) return Response.json(config);
      if (url === "/v1/me/workspaces") return Response.json(session);
      throw new Error(`Unexpected ${url}`);
    }),
  );
  const child = {
    close: vi.fn(),
    location: { assign: vi.fn() },
  } as unknown as Window;
  vi.stubGlobal("open", vi.fn().mockReturnValue(child));
  const onAuthenticated = vi.fn();
  await act(async () =>
    root.render(
      <AccountAuth selectedFile={file} onAuthenticated={onAuthenticated} />,
    ),
  );
  await flush();
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  await click("Continue with Google");
  const started = new URL(
    vi.mocked(child.location.assign).mock.calls[0][0],
    window.location.origin,
  );
  const flow = new URLSearchParams(
    started.searchParams.get("return_path")!.split("?")[1],
  ).get("flow")!;
  await act(async () =>
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        source: child,
        data: {
          type: AUTH_COMPLETE_MESSAGE,
          flow,
          auth_result: "review_terms",
        },
      }),
    ),
  );
  await flush();
  expect(
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked,
  ).toBe(false);
  expect(host.textContent).toContain(
    "Review the current Terms and Privacy notice",
  );
  expect(calls).not.toContain("/v1/me/workspaces");
  expect(calls).not.toContain("/v1/auth/google/completion");
  expect(onAuthenticated).not.toHaveBeenCalled();
});

it("manual Google recovery waits for the exact callback and the matching receipt", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.includes("/config")) return Response.json(config);
      if (url === "/v1/auth/google/completion")
        return Response.json({ matched: true });
      if (url === "/v1/me/workspaces") return Response.json(session);
      throw new Error(`Unexpected ${url}`);
    }),
  );
  const child = {
    close: vi.fn(),
    location: { href: "about:blank", assign: vi.fn() },
  };
  vi.stubGlobal("open", vi.fn().mockReturnValue(child));
  const onAuthenticated = vi.fn();
  await act(async () =>
    root.render(
      <AccountAuth selectedFile={file} onAuthenticated={onAuthenticated} />,
    ),
  );
  await flush();
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  await click("Continue with Google");
  const started = new URL(
    child.location.assign.mock.calls[0][0],
    window.location.origin,
  );
  const flow = new URLSearchParams(
    started.searchParams.get("return_path")!.split("?")[1],
  ).get("flow")!;
  await click("I finished Google sign-in");
  expect(calls).not.toContain("/v1/auth/google/completion");
  expect(calls).not.toContain("/v1/me/workspaces");
  expect(onAuthenticated).not.toHaveBeenCalled();
  child.location.href = `${window.location.origin}/auth/complete?flow=${flow}&auth_result=success`;
  await click("I finished Google sign-in");
  expect(calls.slice(-2)).toEqual([
    "/v1/auth/google/completion",
    "/v1/me/workspaces",
  ]);
  expect(onAuthenticated).toHaveBeenCalledOnce();
});

it.each(["popup", "redirect"] as const)(
  "starts Google once for rapid clicks through StrictMode and rerenders (%s)",
  async (mode) => {
    window.sessionStorage.clear();
    let releaseConfig!: (response: Response) => void;
    let configReads = 0;
    const fetcher = vi.fn((url: string) => {
      if (!url.includes("/config"))
        throw new Error(`Unexpected authentication request ${url}`);
      configReads += 1;
      // StrictMode repeats the initial config effect. Hold the click's fresh
      // policy read so both clicks happen before any async continuation.
      if (configReads <= 2) return Promise.resolve(Response.json(config));
      return new Promise<Response>((resolve) => {
        releaseConfig = resolve;
      });
    });
    vi.stubGlobal("fetch", fetcher);
    const child = {
      closed: false,
      close: vi.fn(),
      location: { href: "about:blank", assign: vi.fn() },
    };
    const open = vi.fn().mockReturnValue(mode === "popup" ? child : null);
    vi.stubGlobal("open", open);
    const navigate = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => {});
    const render = () => (
      <StrictMode>
        <AccountAuth onAuthenticated={vi.fn()} />
      </StrictMode>
    );
    await act(async () => root.render(render()));
    await flush();
    expect(open).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    await act(async () =>
      host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
    );
    const google = Array.from(host.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Continue with Google"),
    )!;
    await act(async () => {
      google.click();
      google.click();
    });
    expect(open).toHaveBeenCalledOnce();
    expect(configReads).toBe(3);
    expect(child.location.assign).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    await act(async () => root.render(render()));
    await act(async () => releaseConfig(Response.json(config)));
    await flush();
    const starts = mode === "popup" ? child.location.assign : navigate;
    expect(starts).toHaveBeenCalledOnce();
    const url = new URL(
      starts.mock.calls[0][0] as string,
      window.location.origin,
    );
    expect(url.pathname).toBe("/v1/auth/google/start");
    expect(url.searchParams.get("surface")).toBe("sales_xray");
    expect(url.searchParams.get("consent_version")).toBe("terms-v1");
    expect(
      mode === "popup" ? navigate : child.location.assign,
    ).not.toHaveBeenCalled();
    await act(async () => root.render(render()));
    await flush();
    expect(starts).toHaveBeenCalledOnce();
    // Sign-in starts by navigation only; no effect/prefetch makes a second GET.
    expect(fetcher.mock.calls.every(([url]) => url.includes("/config"))).toBe(
      true,
    );
  },
);

describe("when the sign-in window is blocked", () => {
  beforeEach(() => window.sessionStorage.clear());

  async function consentAndContinue() {
    await act(async () =>
      host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
    );
    await click("Continue with Google");
  }

  it("signs in on this page with the same click and remembers where it started", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("/config")) return Response.json(config);
        throw new Error(`Unexpected ${url}`);
      }),
    );
    const open = vi.fn().mockReturnValue(null);
    vi.stubGlobal("open", open);
    const navigate = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => {});
    const asked =
      "/leads#lead=0d5f3c1e-1111-4222-8333-444455556666&chat=whatsapp";
    window.history.replaceState(null, "", asked);
    await act(async () =>
      root.render(<AccountAuth onAuthenticated={vi.fn()} />),
    );
    await flush();
    await consentAndContinue();
    window.history.replaceState(null, "", "/");
    expect(open).toHaveBeenCalledOnce();
    const started = new URL(navigate.mock.calls[0][0] as string);
    expect(started.origin).toBe(window.location.origin);
    expect(started.pathname).toBe("/v1/auth/google/start");
    expect(started.searchParams.get("consent_version")).toBe("terms-v1");
    const flow = new URLSearchParams(
      started.searchParams.get("return_path")!.split("?")[1],
    ).get("flow")!;
    expect(
      JSON.parse(window.sessionStorage.getItem("sx.signIn.redirect")!),
    ).toMatchObject({
      flow,
      provider: "google",
      returnTo: asked,
    });
    expect(host.textContent).toContain("Opening Google sign-in…");
    expect(host.textContent).not.toContain("Allow the sign-in window");
  });

  it("never opens a window inside Facebook's or Instagram's in-app browser", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(config)),
    );
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (iPhone) AppleWebKit Mobile/15E148 Instagram 312.0.0.32.112",
    );
    const open = vi.fn();
    vi.stubGlobal("open", open);
    const navigate = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => {});
    await act(async () =>
      root.render(<AccountAuth onAuthenticated={vi.fn()} />),
    );
    await flush();
    await consentAndContinue();
    expect(open).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledOnce();
  });

  it("finishes on return only after the account session reads back", async () => {
    window.sessionStorage.setItem(
      "sx.signIn.result",
      JSON.stringify({ result: "success", provider: "google", at: Date.now() }),
    );
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(url);
        if (url.includes("/config")) return Response.json(config);
        if (url === "/v1/me/workspaces") return Response.json(session);
        throw new Error(`Unexpected ${url}`);
      }),
    );
    const onAuthenticated = vi.fn();
    await act(async () =>
      root.render(<AccountAuth onAuthenticated={onAuthenticated} />),
    );
    await flush();
    expect(calls).toContain("/v1/me/workspaces");
    expect(onAuthenticated).toHaveBeenCalledOnce();
    expect(window.sessionStorage.getItem("sx.signIn.result")).toBeNull();
  });

  it("shows a failed return above the ways and reads no session", async () => {
    window.sessionStorage.setItem(
      "sx.signIn.result",
      JSON.stringify({ result: "failed", provider: "google", at: Date.now() }),
    );
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(url);
        return Response.json(config);
      }),
    );
    const onAuthenticated = vi.fn();
    await act(async () =>
      root.render(<AccountAuth onAuthenticated={onAuthenticated} />),
    );
    await flush();
    const card = host.querySelector('[role="alert"]')!;
    expect(card.textContent).toContain("Google sign-in could not be completed");
    expect(calls).not.toContain("/v1/me/workspaces");
    expect(onAuthenticated).not.toHaveBeenCalled();
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!
        .click(),
    );
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});

describe("Last used", () => {
  it("tags the way in this device used last, and says any account email works", async () => {
    window.localStorage.setItem("sx.lastSignIn", "google");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(config)),
    );
    await act(async () =>
      root.render(<AccountAuth onAuthenticated={vi.fn()} />),
    );
    await flush();
    const google = host.querySelector('button[data-provider="google"]');
    expect(google?.textContent).toContain("Last used");
    expect(host.textContent).toContain("Any email on your account works.");
    await act(async () => root.unmount());
    window.localStorage.setItem("sx.lastSignIn", "email");
    root = createRoot(host);
    await act(async () =>
      root.render(<AccountAuth onAuthenticated={vi.fn()} />),
    );
    await flush();
    expect(
      host.querySelector('button[data-provider="google"]')?.textContent,
    ).not.toContain("Last used");
    // The one used last comes first.
    const first = host.querySelector("button[data-first]");
    expect(first?.textContent).toContain("Email me a code");
    expect(first?.textContent).toContain("Last used");
  });
});

describe("Apple and Facebook next to Google", () => {
  const everything = { ...config, apple_enabled: true, facebook_enabled: true };

  beforeEach(() => window.sessionStorage.clear());
  afterEach(() => {
    delete (globalThis as { SXPhone?: unknown }).SXPhone;
  });

  function providerButtons() {
    return Array.from(host.querySelectorAll("button"))
      .map((button) => button.textContent?.trim() ?? "")
      .filter((text) => text.startsWith("Continue with"));
  }

  it("offers Google, Apple, Facebook in that order, each only when configured", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(everything)),
    );
    await act(async () =>
      root.render(<AccountAuth onAuthenticated={vi.fn()} />),
    );
    await flush();
    expect(providerButtons()).toEqual([
      "Continue with Google",
      "Continue with Apple",
      "Continue with Facebook",
    ]);
    // Nothing waits behind a greyed-out button: no "tick the box" line yet.
    expect(host.querySelector("#account-consent-nudge")).toBeNull();
    const text = host.textContent ?? "";
    expect(text.indexOf("Continue with Facebook")).toBeLessThan(
      text.indexOf("Email me a code"),
    );
    await act(async () => root.unmount());
    root = createRoot(host);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ...config, facebook_enabled: true })),
    );
    await act(async () =>
      root.render(<AccountAuth onAuthenticated={vi.fn()} />),
    );
    await flush();
    expect(providerButtons()).toEqual([
      "Continue with Google",
      "Continue with Facebook",
    ]);
  });

  it("starts Facebook in the sign-in window on its own start path", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(everything)),
    );
    const assign = vi.fn();
    vi.stubGlobal(
      "open",
      vi.fn().mockReturnValue({
        close: vi.fn(),
        closed: false,
        location: { assign },
      }),
    );
    await act(async () =>
      root.render(<AccountAuth onAuthenticated={vi.fn()} />),
    );
    await flush();
    await act(async () =>
      host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
    );
    await click("Continue with Facebook");
    const started = new URL(assign.mock.calls[0][0], window.location.origin);
    expect(started.pathname).toBe("/v1/auth/facebook/start");
    expect(started.searchParams.get("surface")).toBe("sales_xray");
    expect(host.textContent).toContain(
      "Finish sign-in in the Facebook window.",
    );
  });

  it("offers Pulse last, only when configured, on its own start path", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ...everything, pulse_enabled: true })),
    );
    const assign = vi.fn();
    vi.stubGlobal(
      "open",
      vi.fn().mockReturnValue({
        close: vi.fn(),
        closed: false,
        location: { assign },
      }),
    );
    await act(async () =>
      root.render(<AccountAuth onAuthenticated={vi.fn()} />),
    );
    await flush();
    expect(providerButtons()).toEqual([
      "Continue with Google",
      "Continue with Apple",
      "Continue with Facebook",
      "Continue with Vitals OS",
    ]);
    await act(async () =>
      host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
    );
    await click("Continue with Vitals OS");
    const started = new URL(assign.mock.calls[0][0], window.location.origin);
    expect(started.pathname).toBe("/v1/auth/pulse/start");
    expect(started.searchParams.get("action")).toBe("authenticate");
    expect(host.textContent).toContain(
      "Finish sign-in in the Vitals OS window.",
    );
  });

  it("tells an older phone app to update before Apple or Facebook, and never opens a window", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(everything)),
    );
    const listeners: ((event: { data: unknown }) => void)[] = [];
    (globalThis as { SXPhone?: unknown }).SXPhone = {
      addEventListener: (
        _type: string,
        listener: (event: { data: unknown }) => void,
      ) => listeners.push(listener),
      postMessage: (raw: string) => {
        const message = JSON.parse(raw) as { id: string };
        queueMicrotask(() =>
          listeners.forEach((listener) =>
            listener({
              data: JSON.stringify({
                id: message.id,
                ok: true,
                result: { platform: "android", connect: true },
              }),
            }),
          ),
        );
      },
    };
    const open = vi.fn();
    vi.stubGlobal("open", open);
    const navigate = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => {});
    await act(async () =>
      root.render(<AccountAuth onAuthenticated={vi.fn()} />),
    );
    await flush();
    await act(async () =>
      host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
    );
    await click("Continue with Apple");
    await flush();
    expect(open).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Update the Sales XRay app to sign in with Apple",
    );
  });

  it("explains an email that already has an account, and a provider that shared none", async () => {
    for (const [result, provider, words] of [
      [
        "account_exists",
        "facebook",
        "This email already has an Authority Closers account",
      ],
      ["no_email", "facebook", "Facebook didn’t share your email address"],
      ["no_email", "apple", "Apple didn’t share your email address"],
    ] as const) {
      window.sessionStorage.setItem(
        "sx.signIn.result",
        JSON.stringify({ result, provider, at: Date.now() }),
      );
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json(everything)),
      );
      await act(async () =>
        root.render(
          <AccountAuth key={result + provider} onAuthenticated={vi.fn()} />,
        ),
      );
      await flush();
      expect(host.querySelector('[role="alert"]')?.textContent).toContain(
        words,
      );
      // Staff never get email codes, so the card names no sign-in method.
      if (result === "account_exists")
        expect(host.querySelector('[role="alert"]')?.textContent).not.toContain(
          "email code",
        );
    }
  });
});

it("keeps a full-page sign-in result through React's double effect run in development", async () => {
  window.sessionStorage.setItem(
    "sx.signIn.result",
    JSON.stringify({ result: "failed", provider: "google", at: Date.now() }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(config)),
  );
  await act(async () =>
    root.render(
      <StrictMode>
        <AccountAuth onAuthenticated={vi.fn()} />
      </StrictMode>,
    ),
  );
  await flush();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Google sign-in could not be completed",
  );
  expect(window.sessionStorage.getItem("sx.signIn.result")).toBeNull();
});

describe("inside the Sales XRay phone app", () => {
  afterEach(() => document.documentElement.removeAttribute(IN_APP_ATTRIBUTE));

  type PhoneMessage = {
    id: string;
    method: string;
    args: Record<string, unknown>;
  };
  type PhoneReply = { ok: boolean; result?: unknown; error?: string };

  function phoneApp(
    signIn: (args: Record<string, unknown>) => PhoneReply | undefined,
  ) {
    const listeners: ((event: { data: unknown }) => void)[] = [];
    const asked: PhoneMessage[] = [];
    const reply = (id: string, answer: PhoneReply) =>
      listeners.forEach((listener) =>
        listener({ data: JSON.stringify({ id, ...answer }) }),
      );
    vi.stubGlobal("SXPhone", {
      addEventListener: (
        _: string,
        listener: (event: { data: unknown }) => void,
      ) => listeners.push(listener),
      postMessage: (data: string) => {
        const message = JSON.parse(data) as PhoneMessage;
        asked.push(message);
        const answer =
          message.method === "status"
            ? {
                ok: true,
                result: { signIn: true, nativeSignIn: ["google", "facebook"] },
              }
            : signIn(message.args);
        if (answer) queueMicrotask(() => reply(message.id, answer));
      },
    });
    return { asked, reply };
  }

  const STATE = "s".repeat(43);
  const GOOGLE_SHEET_NOT_OPENED =
    "Google sign-in didn't open on this phone. Try again, or use an email code.";

  function server(start: Response | (() => Response), result = "success") {
    let returnPath = "";
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/config"))
        return Response.json({ ...config, facebook_enabled: true });
      if (url.endsWith("/native/start")) {
        returnPath = JSON.parse(String(init?.body)).return_path;
        return typeof start === "function" ? start() : start.clone();
      }
      if (url.endsWith("/native/finish"))
        return Response.json({
          completion_url: `${returnPath}&auth_result=${result}`,
        });
      if (url === "/v1/auth/google/completion")
        return Response.json({ matched: true });
      if (url === "/v1/me/workspaces") return Response.json(session);
      if (url === "/v1/auth/native/diagnostic")
        return new Response(null, { status: 204 });
      throw new Error(`Unexpected ${url} ${init?.method}`);
    });
    vi.stubGlobal("fetch", fetcher);
    return fetcher;
  }

  function diagnostics(fetcher: ReturnType<typeof server>) {
    return fetcher.mock.calls
      .filter(([url]) => url === "/v1/auth/native/diagnostic")
      .map(([, init]) => JSON.parse(String(init?.body)));
  }

  async function signIn(provider: "Google" | "Facebook") {
    const onAuthenticated = vi.fn();
    await act(async () =>
      root.render(<AccountAuth onAuthenticated={onAuthenticated} />),
    );
    await flush();
    await act(async () =>
      host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
    );
    await click(`Continue with ${provider}`);
    await flush();
    return onAuthenticated;
  }

  it("signs in with the phone's own Google sheet and posts its token, never a browser", async () => {
    const fetcher = server(
      Response.json({
        state: STATE,
        nonce: "nonce-1",
        client_id: "web-client-id",
      }),
    );
    const { asked } = phoneApp(() => ({
      ok: true,
      result: { token: "id.token.value" },
    }));
    const open = vi.fn();
    vi.stubGlobal("open", open);
    const navigate = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => {});
    const onAuthenticated = await signIn("Google");

    expect(open).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    const [url, init] = fetcher.mock.calls.find(([called]) =>
      called.includes("/native/start"),
    )!;
    expect(url).toBe("/v1/auth/google/native/start");
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      action: "authenticate",
      consent: true,
      age_attested: true,
      consent_version: "terms-v1",
    });
    const flow = new URLSearchParams(body.return_path.split("?")[1]).get(
      "flow",
    );
    expect(
      asked.find((message) => message.method === "nativeSignIn")?.args,
    ).toEqual({
      provider: "google",
      nonce: "nonce-1",
      clientId: "web-client-id",
    });
    const finish = fetcher.mock.calls.find(
      ([called]) => called === "/v1/auth/google/native/finish",
    );
    expect(finish?.[1]?.method).toBe("POST");
    expect(Object.fromEntries(finish?.[1]?.body as URLSearchParams)).toEqual({
      state: STATE,
      token: "id.token.value",
    });
    expect(fetcher).toHaveBeenCalledWith(
      "/v1/auth/google/completion",
      expect.objectContaining({ body: JSON.stringify({ flow_id: flow }) }),
    );
    expect(onAuthenticated).toHaveBeenCalledOnce();
    expect(diagnostics(fetcher)).toEqual([]);
  });

  it("starts the Facebook SDK with this environment's app id and client token", async () => {
    const fetcher = server(
      Response.json({
        state: STATE,
        nonce: "nonce-2",
        app_id: "1514054053884522",
        client_token: "client-token",
      }),
    );
    const { asked } = phoneApp(() => ({
      ok: true,
      result: { token: "EAAG-token" },
    }));
    const onAuthenticated = await signIn("Facebook");

    expect(
      asked.find((message) => message.method === "nativeSignIn")?.args,
    ).toEqual({
      provider: "facebook",
      nonce: "nonce-2",
      appId: "1514054053884522",
      clientToken: "client-token",
    });
    expect(fetcher).toHaveBeenCalledWith(
      "/v1/auth/facebook/native/finish",
      expect.anything(),
    );
    expect(onAuthenticated).toHaveBeenCalledOnce();
  });

  it("a closed sheet just lets the person choose again, with no message", async () => {
    const fetcher = server(
      Response.json({ state: STATE, nonce: "n", client_id: "c" }),
    );
    const { asked } = phoneApp(() => ({ ok: false, error: "cancelled" }));

    await signIn("Google");

    expect(
      asked.filter(({ method }) => method === "nativeSignIn"),
    ).toHaveLength(1);
    expect(
      fetcher.mock.calls.some(([url]) => url.endsWith("/native/finish")),
    ).toBe(false);
    expect(diagnostics(fetcher)).toEqual([
      {
        provider: "google",
        stage: "sheet",
        code: "cancelled",
        app_version: "unknown",
      },
    ]);
    expect(host.querySelector('[role="alert"]')?.textContent ?? "").toBe("");
    const google = Array.from(host.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Continue with Google"),
    )!;
    expect(google.disabled).toBe(false);
  });

  it("says what to do when the phone has no Google account", async () => {
    const fetcher = server(
      Response.json({ state: STATE, nonce: "n", client_id: "c" }),
    );
    const { asked } = phoneApp(() => ({ ok: false, error: "no_account" }));

    await signIn("Google");

    expect(host.textContent).toContain("Add a Google account to this phone");
    expect(
      asked.filter(({ method }) => method === "nativeSignIn"),
    ).toHaveLength(1);
    expect(diagnostics(fetcher)).toEqual([
      {
        provider: "google",
        stage: "sheet",
        code: "no_account",
        app_version: "unknown",
      },
    ]);
  });

  // Owner via the orchestrator, 24 Oct 2026: Facebook never jumps to Chrome.
  it("says Facebook isn't ready on this phone, and never opens the browser, when the server can't start it", async () => {
    server(() => new Response(null, { status: 503 }));
    const { asked } = phoneApp(() => ({
      ok: true,
      result: { token: "unused" },
    }));
    const navigate = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => {});
    const open = vi.fn();
    vi.stubGlobal("open", open);

    await signIn("Facebook");

    expect(navigate).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(asked.some((message) => message.method === "nativeSignIn")).toBe(
      false,
    );
    expect(host.textContent).toContain(FACEBOOK_NOT_READY);
    const facebook = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Continue with Facebook"),
    )!;
    expect(facebook.disabled).toBe(false);
  });

  it("says the same when the Facebook SDK can't start on the phone", async () => {
    server(
      Response.json({
        state: STATE,
        nonce: "n",
        app_id: "1514054053884522",
        client_token: "client-token",
      }),
    );
    phoneApp(() => ({ ok: false, error: "unavailable" }));
    const navigate = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => {});

    await signIn("Facebook");

    expect(navigate).not.toHaveBeenCalled();
    expect(host.textContent).toContain(FACEBOOK_NOT_READY);
  });

  it.each(["unavailable", "no_phone_app", "failed"])(
    "retries a %s Google sheet once with a fresh start, then offers Try again",
    async (error) => {
      let attempt = 0;
      const fetcher = server(() => {
        const id = String(++attempt);
        return Response.json({
          state: id.repeat(43),
          nonce: `nonce-${id}`,
          client_id: "c",
        });
      });
      const { asked } = phoneApp(({ nonce }) =>
        nonce === "nonce-3"
          ? { ok: true, result: { token: "native-token" } }
          : { ok: false, error },
      );
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
        "Android SalesXrayApp/1.0.194",
      );
      const open = vi.fn();
      vi.stubGlobal("open", open);
      const navigate = vi
        .spyOn(window.location, "assign")
        .mockImplementation(() => {});

      const onAuthenticated = await signIn("Google");

      expect(
        asked
          .filter(({ method }) => method === "nativeSignIn")
          .map(({ args }) => args.nonce),
      ).toEqual(["nonce-1", "nonce-2"]);
      expect(open).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
      expect(host.querySelector('[role="alert"]')?.textContent).toContain(
        GOOGLE_SHEET_NOT_OPENED,
      );
      expect(diagnostics(fetcher)).toEqual(
        Array.from({ length: 2 }, () => ({
          provider: "google",
          stage: "sheet",
          code: error,
          app_version: "1.0.194",
        })),
      );
      expect(fetcher).toHaveBeenCalledWith(
        "/v1/auth/native/diagnostic",
        expect.objectContaining({ credentials: "omit" }),
      );

      await click("Try again");
      await flush();
      const finish = fetcher.mock.calls.find(([url]) =>
        url.endsWith("/native/finish"),
      );
      expect(Object.fromEntries(finish?.[1]?.body as URLSearchParams)).toEqual({
        state: "3".repeat(43),
        token: "native-token",
      });
      expect(onAuthenticated).toHaveBeenCalledOnce();
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it.each(["app user agent", "app page marker"])(
    "keeps Google native when only the %s is present",
    async (source) => {
      if (source === "app user agent") {
        vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
          "Android SalesXrayApp/1.0.194",
        );
      } else {
        document.documentElement.setAttribute(IN_APP_ATTRIBUTE, "");
      }
      const fetcher = server(
        Response.json({ state: STATE, nonce: "n", client_id: "c" }),
      );
      const navigate = vi
        .spyOn(window.location, "assign")
        .mockImplementation(() => {});
      const open = vi.fn();
      vi.stubGlobal("open", open);

      await signIn("Google");

      expect(open).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
      expect(host.textContent).toContain(GOOGLE_SHEET_NOT_OPENED);
      expect(diagnostics(fetcher)).toEqual(
        Array.from({ length: 2 }, () => ({
          provider: "google",
          stage: "sheet",
          code: "no_phone_app",
          app_version: source === "app user agent" ? "1.0.194" : "unknown",
        })),
      );
    },
  );

  it("finishes automatically when the second Google sheet succeeds", async () => {
    let attempts = 0;
    const fetcher = server(() => {
      const id = String(++attempts);
      return Response.json({ state: id.repeat(43), nonce: id, client_id: "c" });
    });
    phoneApp(({ nonce }) =>
      nonce === "1"
        ? { ok: false, error: "unavailable" }
        : { ok: true, result: { token: "second-token" } },
    );
    const navigate = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => {});

    const onAuthenticated = await signIn("Google");
    await flush();

    expect(navigate).not.toHaveBeenCalled();
    expect(attempts).toBe(2);
    expect(onAuthenticated).toHaveBeenCalledOnce();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    const finish = fetcher.mock.calls.find(([url]) =>
      url.endsWith("/native/finish"),
    );
    expect(Object.fromEntries(finish?.[1]?.body as URLSearchParams)).toEqual({
      state: "2".repeat(43),
      token: "second-token",
    });
    expect(diagnostics(fetcher)).toEqual([
      {
        provider: "google",
        stage: "sheet",
        code: "unavailable",
        app_version: "unknown",
      },
    ]);
  });

  it("reports failed native starts and stops without a browser", async () => {
    const fetcher = server(new Response(null, { status: 503 }));
    const { asked } = phoneApp(() => undefined);
    const navigate = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => {});

    await signIn("Google");

    expect(navigate).not.toHaveBeenCalled();
    expect(asked.some(({ method }) => method === "nativeSignIn")).toBe(false);
    expect(host.textContent).toContain(GOOGLE_SHEET_NOT_OPENED);
    expect(diagnostics(fetcher)).toEqual(
      Array.from({ length: 2 }, () => ({
        provider: "google",
        stage: "start",
        code: "unavailable",
        app_version: "unknown",
      })),
    );
  });

  it("releases a stuck Google sheet at 45 seconds and ignores a late token", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const fetcher = server(
        Response.json({ state: STATE, nonce: "n", client_id: "c" }),
      );
      const { asked, reply } = phoneApp(() => undefined);
      const navigate = vi
        .spyOn(window.location, "assign")
        .mockImplementation(() => {});
      const onAuthenticated = await signIn("Google");
      const google = host.querySelector<HTMLButtonElement>(
        'button[data-provider="google"]',
      )!;
      const sheet = asked.find(({ method }) => method === "nativeSignIn")!;

      await act(async () => vi.advanceTimersByTimeAsync(44_999));
      expect(google.disabled).toBe(true);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(google.disabled).toBe(false);
      expect(host.textContent).toContain(GOOGLE_SHEET_NOT_OPENED);
      expect(diagnostics(fetcher)).toEqual([
        {
          provider: "google",
          stage: "sheet",
          code: "timeout",
          app_version: "unknown",
        },
      ]);
      expect(
        asked.filter(({ method }) => method === "nativeSignIn"),
      ).toHaveLength(1);

      reply(sheet.id, { ok: true, result: { token: "late-token" } });
      await flush();
      expect(navigate).not.toHaveBeenCalled();
      expect(onAuthenticated).not.toHaveBeenCalled();
      expect(
        fetcher.mock.calls.some(([url]) => url.endsWith("/native/finish")),
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports rejected native finishes without sending token, state or flow in diagnostics", async () => {
    const fetcher = server(
      Response.json({ state: STATE, nonce: "n", client_id: "c" }),
      "unavailable",
    );
    phoneApp(() => ({ ok: true, result: { token: "id.token.value" } }));

    const onAuthenticated = await signIn("Google");

    expect(onAuthenticated).not.toHaveBeenCalled();
    expect(host.textContent).toContain(
      "Google sign-in is unavailable right now",
    );
    expect(diagnostics(fetcher)).toEqual([
      {
        provider: "google",
        stage: "finish",
        code: "unavailable",
        app_version: "unknown",
      },
    ]);
  });
});

// App Store 4.8 (iOS QA, 18 Nov 2026): the iPhone app offers Google, Facebook
// and Pulse only beside Sign in with Apple; email code and password stay.
describe("inside the iPhone app", () => {
  const IPHONE_APP =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 SalesXrayApp/0.3";
  const ANDROID_APP =
    "Mozilla/5.0 (Linux; Android 14) Chrome/141.0 Mobile Safari/537.36 SalesXrayApp/0.3";
  const WEBSITE =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141.0 Safari/537.36";
  const noApple = { ...config, facebook_enabled: true, pulse_enabled: true };

  afterEach(() => {
    delete (globalThis as { Capacitor?: unknown }).Capacitor;
  });

  async function signInButtons(userAgent: string, served: object) {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(userAgent);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(served)),
    );
    await act(async () =>
      root.render(<AccountAuth onAuthenticated={vi.fn()} />),
    );
    await flush();
    return Array.from(host.querySelectorAll("button"))
      .map((button) => button.textContent?.trim() ?? "")
      .filter((text) => text.startsWith("Continue with"));
  }

  it("hides Google, Facebook and Pulse while Sign in with Apple is off, and keeps email", async () => {
    expect(await signInButtons(IPHONE_APP, noApple)).toEqual([]);
    expect(host.querySelector("#account-email")).not.toBeNull();
    expect(host.textContent).toContain("Send sign-in code");
    // The only way beside the password: its field is open already.
    expect(host.querySelector<HTMLFormElement>("form")!.hidden).toBe(false);
    expect(host.textContent).not.toContain("Email me a code");
  });

  it("knows the iPhone app by Capacitor's platform too", async () => {
    vi.stubGlobal("Capacitor", { getPlatform: () => "ios" });
    expect(
      await signInButtons(
        "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Mobile/15E148",
        noApple,
      ),
    ).toEqual([]);
  });

  it("offers them all once Sign in with Apple is on", async () => {
    expect(
      await signInButtons(IPHONE_APP, { ...noApple, apple_enabled: true }),
    ).toEqual([
      "Continue with Google",
      "Continue with Apple",
      "Continue with Facebook",
      "Continue with Vitals OS",
    ]);
  });

  it("leaves the Android app and the website as they are", async () => {
    for (const userAgent of [ANDROID_APP, WEBSITE]) {
      expect(await signInButtons(userAgent, noApple)).toEqual([
        "Continue with Google",
        "Continue with Facebook",
        "Continue with Vitals OS",
      ]);
      await act(async () => root.unmount());
      root = createRoot(host);
    }
  });
});

it("shows the password way on arrival, once, with no tick before it (Play review, 21 Dec 2026)", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("/config")) return Response.json(config);
      throw new Error(`Unexpected ${url}`);
    }),
  );
  await act(async () => root.render(<AccountAuth onAuthenticated={vi.fn()} />));
  await flush();
  const ways = host.querySelectorAll(
    '[data-sx-feature="signin_account_auth_use_my_existing_password"]',
  );
  expect(ways).toHaveLength(1);
  const way = ways[0];
  const consent = host.querySelector(
    '[data-sx-feature="signin_account_auth_consent"]',
  )!;
  expect(
    way.compareDocumentPosition(consent) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // It needs no consent tick: an existing account signs in with its password.
  await click("Use my existing password");
  expect(host.querySelector("#account-password")).not.toBeNull();
});

it("opens on the password form when asked to (startWith)", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("/config")) return Response.json(config);
      throw new Error(`Unexpected ${url}`);
    }),
  );
  await act(async () =>
    root.render(<AccountAuth startWith="password" onAuthenticated={vi.fn()} />),
  );
  await flush();
  expect(host.querySelector("#account-password")).not.toBeNull();
  await click("Other sign-in options");
  expect(host.querySelector("#account-email")).not.toBeNull();
  expect(host.querySelector("#account-password")).toBeNull();
});

describe("one page, one tap", () => {
  async function open(served: object = config) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("/config")) return Response.json(served);
        throw new Error(`Unexpected ${url}`);
      }),
    );
    await act(async () =>
      root.render(<AccountAuth onAuthenticated={vi.fn()} />),
    );
    await flush();
  }
  const tick = () =>
    act(async () =>
      host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
    );

  it("opens the email field where the button stood, ready to type in", async () => {
    await open();
    const form = host.querySelector<HTMLFormElement>("#account-email-form")!;
    expect(form.hidden).toBe(true);
    await click("Email me a code");
    expect(form.hidden).toBe(false);
    expect(document.activeElement).toBe(host.querySelector("#account-email"));
    expect(host.textContent).not.toContain("Email me a code");
    expect(host.textContent).toContain("Continue with Google");
  });

  it("goes on with the way that was pressed once the box is ticked", async () => {
    await open();
    const assign = vi.fn();
    const opened = vi
      .fn()
      .mockReturnValue({ close: vi.fn(), closed: false, location: { assign } });
    vi.stubGlobal("open", opened);
    await click("Continue with Google");
    expect(opened).not.toHaveBeenCalled();
    await tick();
    await flush();
    expect(opened).toHaveBeenCalledOnce();
    expect(String(assign.mock.calls[0][0])).toContain("/v1/auth/google/start");
  });

  it("a tick after turning to the email field opens no other way", async () => {
    await open();
    const opened = vi.fn();
    vi.stubGlobal("open", opened);
    await click("Continue with Google");
    await click("Email me a code");
    await tick();
    await flush();
    expect(opened).not.toHaveBeenCalled();
  });

  it("a tick with nothing pressed only ticks", async () => {
    await open();
    const opened = vi.fn();
    vi.stubGlobal("open", opened);
    await tick();
    await flush();
    expect(opened).not.toHaveBeenCalled();
  });

  it("offers the password before the server has said which ways there are", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    await act(async () =>
      root.render(<AccountAuth onAuthenticated={vi.fn()} />),
    );
    expect(host.textContent).not.toContain("Continue with");
    await click("Use my existing password");
    expect(host.querySelector("#account-password")).not.toBeNull();
  });
});

it("goes back one step for each press of the browser's Back", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("/config")) return Response.json(config);
      if (url.includes("/email-code/request"))
        return Response.json({
          accepted: true,
          expires_in_seconds: 600,
          resend_after_seconds: 60,
        });
      throw new Error(`Unexpected ${url}`);
    }),
  );
  window.history.replaceState(null, "", "/login");
  const steps: unknown[] = [];
  const push = vi
    .spyOn(window.history, "pushState")
    .mockImplementation((state) => {
      steps.push(state);
      window.history.replaceState(state, "");
    });
  const go = vi.spyOn(window.history, "go").mockImplementation(() => {});
  const back = async (state: unknown) => {
    await act(async () => {
      window.dispatchEvent(new PopStateEvent("popstate", { state }));
    });
    await flush();
  };
  await act(async () => root.render(<AccountAuth onAuthenticated={vi.fn()} />));
  await flush();
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  await click("Email me a code");
  await changeInput("#account-email", "first@example.test");
  await submit("#account-email-form");
  expect(host.querySelector("#account-code")).not.toBeNull();
  expect(push).toHaveBeenCalledTimes(1);
  await back({ sxSignIn: ["email"] });
  expect(host.querySelector("#account-code")).toBeNull();
  expect(host.querySelector<HTMLInputElement>("#account-email")?.value).toBe(
    "first@example.test",
  );
  // An entry that is not a step of this page changes nothing.
  await back(null);
  expect(host.textContent).toContain("Continue with Google");

  // The page's own way back leaves no second copy of the page behind.
  window.history.replaceState({ sxSignIn: ["email"] }, "");
  await click("Use my existing password");
  expect(host.querySelector("#account-password")).not.toBeNull();
  await click("Other sign-in options");
  expect(go).toHaveBeenCalledExactlyOnceWith(-1);
  expect(host.querySelector("#account-password")).toBeNull();
  window.history.replaceState(null, "");
});
