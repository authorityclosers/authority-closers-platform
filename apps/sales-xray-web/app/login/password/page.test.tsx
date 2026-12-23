// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import PasswordLoginPage from "./page";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const session = {
  person_id: "eaed7960-d4d0-4675-bd34-5b6a7d9c598d",
  session_id: "6d5be9d7-bce6-49c0-9f67-3e68e5de9b45",
  selected_tenant_id: null,
  workspaces: [],
};
let host: HTMLDivElement;
let root: Root;
let assign: ReturnType<typeof vi.spyOn>;

async function flush() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

beforeEach(() => {
  window.history.replaceState(null, "", "/login/password?next=%2Fdashboard");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("is drawn on the password form from the first paint (no email step first)", () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  );
  const html = renderToString(<PasswordLoginPage />);
  expect(html).toContain('id="account-password"');
  expect(html).toContain('id="account-password-email"');
  expect(html).not.toContain('id="account-email"');
  expect(html).toContain("Welcome back.");
});

it("signs in with the password and opens the page it came from", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.includes("/config")) return new Response(null, { status: 503 });
      if (url === "/v1/auth/password/login")
        return Response.json({ authenticated: true });
      if (url === "/v1/me/workspaces") return Response.json(session);
      throw new Error(`Unexpected ${url}`);
    }),
  );
  await act(async () => root.render(<PasswordLoginPage />));
  await flush();
  const email = host.querySelector<HTMLInputElement>(
    "#account-password-email",
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(email, "existing@example.test");
    email.dispatchEvent(new Event("input", { bubbles: true }));
    email.dispatchEvent(new Event("change", { bubbles: true }));
  });
  host.querySelector<HTMLInputElement>("#account-password")!.value =
    "synthetic-password";
  await act(async () =>
    host
      .querySelector<HTMLFormElement>("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  await flush();
  expect(calls).toContain("/v1/auth/password/login");
  await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/dashboard"));
});
