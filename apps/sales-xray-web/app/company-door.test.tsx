// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { AccountAuth } from "./account-auth";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
const host = document.createElement("div");
afterEach(async () => {
  await act(async () => root.unmount());
  document.documentElement.removeAttribute("data-sx-company");
  document.documentElement.removeAttribute("data-sx-app");
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mount(device: string, failFirst = false) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    device + " SalesXrayApp/2 SalesXrayCompany/1",
  );
  document.body.append(host);
  root = createRoot(host);
  const done = vi.fn();
  const request = vi.fn(async (url: string, init: RequestInit) => {
    if (failFirst) {
      failFirst = false;
      return new Response(null, { status: 503 });
    }
    if (url.startsWith("/v1/auth/email-code/config"))
      return Response.json({
        enabled: true,
        google_enabled: true,
        apple_enabled: true,
        facebook_enabled: true,
        consent_version: "v1",
        expires_in_seconds: 600,
        resend_after_seconds: 60,
      });
    if (url === "/v1/auth/password/login")
      return JSON.parse(String(init.body)).new_password
        ? Response.json({ authenticated: true })
        : new Response(null, { status: 409 });
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("fetch", request);
  await act(async () => root.render(<AccountAuth onAuthenticated={done} />));
  return { done, request };
}

it.each(["Android", "iPhone"])("shows company access on %s", async (device) => {
  await mount(device);
  expect(host.querySelector("h1")?.textContent).toBe(
    "Sign in with your company's Sales XRay account",
  );
  const brand = host.querySelector('[role=img][aria-label="Sales XRay"]');
  expect(brand?.textContent).toBe("Sales XRay");
  expect(brand?.querySelectorAll("svg")).toHaveLength(1);
  expect(host.textContent).toContain("Keep calls and leads together.");
  expect(host.textContent).not.toMatch(/call history|logging|automatically/i);
  expect(host.textContent).toContain("No login yet? Ask your administrator.");
  expect(host.textContent).not.toMatch(
    /trial|price|plan|sign up|create|code|Facebook|Pulse|personal/i,
  );
  expect(host.querySelector("a")).toBeNull();
  expect(host.textContent).toContain("Continue with Google");
  expect(host.textContent?.includes("Sign in with Apple")).toBe(
    device === "iPhone",
  );
  expect(host.querySelector("input")?.autocomplete).toBe("username");
  expect(host.querySelector("#company-password")?.getAttribute("type")).toBe(
    "password",
  );
});

it("says in its own short words how much a short password still needs", async () => {
  const { done, request } = await mount("Android");
  const submit = () =>
    act(async () => {
      host
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
  host.querySelector<HTMLInputElement>("#company-login")!.value = "seller";
  host.querySelector<HTMLInputElement>("#company-password")!.value =
    crypto.randomUUID();
  await submit();
  const sent = request.mock.calls.length;
  const own = host.querySelector<HTMLInputElement>("#own-password")!;
  // The browser's own long box never comes.
  expect(host.querySelector("form")!.noValidate).toBe(true);
  own.value = "a1b2c";
  await submit();
  const said = () => host.querySelector("#own-password-short")?.textContent;
  expect(said()).toBe("7 more letters or numbers");
  expect(request.mock.calls.length).toBe(sent);
  expect(done).not.toHaveBeenCalled();
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(own, "a1b2c3d4e5f6");
    own.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  expect(said()).toBe("");
  await submit();
  expect(done).toHaveBeenCalledOnce();
});

it("says who gives a new password, the same for every login, and asks the server nothing", async () => {
  const { request } = await mount("Android");
  const asked = request.mock.calls.length;
  const words = async (login: string) => {
    host.querySelector<HTMLInputElement>("#company-login")!.value = login;
    const button = [...host.querySelectorAll("button")].find(
      (item) => item.textContent === "Forgot password?",
    )!;
    expect(
      host.querySelector("#company-password")!.compareDocumentPosition(button) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await act(async () => button.click());
    const said = host.querySelector("#company-forgot")?.textContent;
    await act(async () => button.click());
    return said;
  };
  const known = await words("seller");
  expect(known).toContain("Ask your company’s administrator");
  expect(await words("nobody-by-this-name")).toBe(known);
  expect(request.mock.calls.length).toBe(asked);
});

it("exchanges a start password only with a new password and asks for no code", async () => {
  const { done, request } = await mount("Android");
  const submit = () =>
    act(async () => {
      host
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
  host.querySelector<HTMLInputElement>("#company-login")!.value = "seller";
  host.querySelector<HTMLInputElement>("#company-password")!.value =
    crypto.randomUUID();
  await submit();
  expect(done).not.toHaveBeenCalled();
  const field = host.querySelector<HTMLInputElement>("#own-password")!;
  expect(field.autocomplete).toBe("new-password");
  expect(
    host.querySelector("#company-login")?.closest("[hidden]"),
  ).toBeTruthy();
  expect(host.textContent).toContain(
    "Your administrator gave you a start password. Now choose your own.",
  );
  expect(host.textContent).toContain("Save and open Home");
  field.value =
    host.querySelector<HTMLInputElement>("#company-password")!.value;
  await submit();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Don’t reuse",
  );
  field.value = crypto.randomUUID();
  await submit();
  expect(done).toHaveBeenCalledOnce();
  expect(
    request.mock.calls.filter(([url]) => url === "/v1/auth/password/login"),
  ).toHaveLength(2);
});

it("disables both iPhone providers and password submission offline and clears the fields on leaving", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await mount("iPhone");
  expect(host.textContent).toContain("You’re offline");
  expect(
    host.querySelectorAll("fieldset[disabled] button[data-provider]"),
  ).toHaveLength(2);
  expect(
    host.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled,
  ).toBe(true);
  const password = host.querySelector<HTMLInputElement>("#company-password")!;
  password.value = crypto.randomUUID();
  online.mockReturnValue(true);
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  expect(host.querySelector("fieldset[disabled]")).toBeNull();
  await act(async () => {
    window.dispatchEvent(new Event("pagehide"));
  });
  expect(password.value.length).toBe(0);
});

it("keeps account creation off the opening phone sign-in frame", async () => {
  const { DoorGround } = await import("./door/door-frame");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<DoorGround />));
  expect(host.querySelector("h1")?.textContent).toBe("Sign in to Sales XRay");
  expect(host.textContent).not.toMatch(/create your account/i);
});

const pauseWords = "Call logging is off. Sign in to turn it on.";

it("shows one Android sign-in action on session expiry and removes it on recovery", async () => {
  let state = "paused_signed_out";
  const health = vi.fn(() => JSON.stringify({ v: 1, state, waiting: 9 }));
  vi.stubGlobal("SXPhone", { callLogHealth: health });
  await mount("Android");
  await act(async () => {
    window.dispatchEvent(new Event("sx:call-log-health"));
    window.dispatchEvent(new Event("pageshow"));
  });
  const button = () =>
    host.querySelector<HTMLButtonElement>(
      '[data-sx-feature="company_resume_sign_in"]',
    );
  expect(button()?.textContent).toBe(pauseWords);
  expect(host.textContent?.split(pauseWords)).toHaveLength(2);
  button()!.click();
  expect(document.activeElement?.id).toBe("company-login");
  host.querySelector<HTMLInputElement>("#company-login")!.value = "seller";
  button()!.click();
  expect(document.activeElement?.id).toBe("company-password");
  state = "on";
  await act(async () => {
    window.dispatchEvent(new Event("sx:call-log-health"));
  });
  expect(button()).toBeNull();
  expect(host.textContent).toContain("Save calls to leads automatically.");
});

it("uses the Android message channel and ignores a late pause after an explicit stop", async () => {
  const replies = new EventTarget();
  const pending: string[] = [];
  vi.stubGlobal("SXPhone", {
    addEventListener: replies.addEventListener.bind(replies),
    postMessage: (raw: string) => {
      const { id, method } = JSON.parse(raw);
      if (method === "callLogHealth") pending.push(id);
    },
  });
  const answer = (id: string, state: string) =>
    replies.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ id, ok: true, result: { v: 1, state } }),
      }),
    );
  await mount("Android");
  expect(pending).toHaveLength(1);
  await act(async () => {
    answer(pending[0], "paused_signed_out");
  });
  expect(host.textContent).toContain(pauseWords);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("sx:call-log-health"));
    answer(pending[2], "off");
    answer(pending[1], "paused_signed_out");
  });
  expect(host.textContent).not.toContain(pauseWords);
});

it("never asks for call logging on iPhone", async () => {
  const health = vi.fn(() => ({ v: 1, state: "paused_signed_out" }));
  vi.stubGlobal("SXPhone", { callLogHealth: health });
  await mount("iPhone");
  expect(health).not.toHaveBeenCalled();
  expect(host.textContent).not.toMatch(/logging|automatically/);
});

it.each(["off", "unsupported", "paused_permission", "paused_other_company"])(
  "does not show a sign-in pause for %s",
  async (state) => {
    vi.stubGlobal("SXPhone", { callLogHealth: () => ({ v: 1, state }) });
    await mount("Android");
    expect(host.textContent).not.toContain(pauseWords);
    expect(host.textContent).toContain("Keep calls and leads together.");
    expect(host.textContent).not.toMatch(/call history|logging|automatically/i);
  },
);

it("lets a former member request deletion without a session or account email", async () => {
  const { request } = await mount("Android");
  const before = request.mock.calls.length;
  const button = host.querySelector<HTMLButtonElement>(
    '[data-sx-feature="company_delete_help"]',
  )!;
  await act(async () => button.click());
  expect(host.textContent).toContain("Your company keeps calls on its leads.");
  expect(host.textContent).toContain("Never include a password");
  expect(host.querySelector('a[href^="mailto:"]')?.textContent).toContain(
    "Request deletion",
  );
  expect(request).toHaveBeenCalledTimes(before);
});

it.each(["Android", "iPhone"])(
  "opens email sign-in separately from password entry on %s",
  async (device) => {
    await mount(device);
    const open = host.querySelector<HTMLButtonElement>(
      '[data-sx-feature="company_email"]',
    )!;
    expect(open.textContent).toContain("Continue with email");
    await act(async () => open.click());
    expect(host.querySelector("#account-email")).not.toBeNull();
    expect(host.textContent).toContain("Send sign-in code");
    expect(host.querySelector("#company-password")).toBeNull();
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>(
          '[data-sx-feature="company_email_back"]',
        )!
        .click(),
    );
    expect(host.querySelector("#company-password")).not.toBeNull();
  },
);

it("only offers a retry when sign-in options fail to load", async () => {
  await mount("Android", true);
  const retry = host.querySelector<HTMLButtonElement>(
    '[data-sx-feature="company_retry_methods"]',
  )!;
  expect(retry.textContent).toContain("Check sign-in options again");
  expect(retry.className).toBeTruthy();
  await act(async () => retry.click());
  expect(host.textContent).not.toContain("Check sign-in options again");
  expect(host.textContent).toContain("Continue with Google");
});
