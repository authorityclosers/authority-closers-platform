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

async function mount(device: string) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    device + " SalesXrayApp/2 SalesXrayCompany/1",
  );
  document.body.append(host);
  root = createRoot(host);
  const done = vi.fn();
  const request = vi.fn(async (url: string, init: RequestInit) => {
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
  expect(host.textContent).toContain("No login yet? Ask your administrator.");
  expect(host.textContent).not.toMatch(
    /trial|price|plan|sign up|create|code|Facebook|Pulse|personal/i,
  );
  expect(host.querySelector("a")).toBeNull();
  expect(host.textContent).toContain("Continue with Google");
  expect(host.textContent?.includes("Continue with Apple")).toBe(
    device === "iPhone",
  );
  expect(host.querySelector("input")?.autocomplete).toBe("username");
  expect(host.querySelector("#company-password")?.getAttribute("type")).toBe(
    "password",
  );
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
  field.value = crypto.randomUUID();
  await submit();
  expect(done).toHaveBeenCalledOnce();
  expect(
    request.mock.calls.filter(([url]) => url === "/v1/auth/password/login"),
  ).toHaveLength(2);
});
