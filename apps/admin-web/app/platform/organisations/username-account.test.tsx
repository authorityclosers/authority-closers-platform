// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  CreateUsernameAccount,
  OneTimePassword,
  ReissuePassword,
  USERNAME_PATTERN,
} from "./username-account";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const TENANT = "69340372-2ad6-4e08-a61e-43b11cc97801";
let host: HTMLDivElement;
let root: Root;
const fetcher = vi.fn();
beforeEach(() => {
  fetcher.mockReset();
  vi.stubGlobal("fetch", fetcher);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const issued = {
  person_id: "p1",
  username: "vijay.rajpurohit",
  email: null,
  display_name: "Fictional Person",
  expires_at: "2026-10-18T00:00:00Z",
  temporary_password: "fictional-temp-123",
  replayed: false,
};

it("accepts only the API's username shape", () => {
  for (const ok of ["ria", "vijay.rajpurohit", "a_b-c9"])
    expect(USERNAME_PATTERN.test(ok)).toBe(true);
  for (const bad of ["ab", ".ria", "ria.", "Ria", "r i a", "x".repeat(61)])
    expect(USERNAME_PATTERN.test(bad)).toBe(false);
});

it("creates an account with a UUID idempotency key and hands back the issued account", async () => {
  fetcher.mockResolvedValue(Response.json(issued, { status: 201 }));
  const onIssued = vi.fn();
  await act(async () =>
    root.render(
      <CreateUsernameAccount
        tenantId={TENANT}
        onIssued={onIssued}
        onCancel={vi.fn()}
      />,
    ),
  );
  const inputs = host.querySelectorAll<HTMLInputElement>("input");
  await type(inputs[0]!, "Vijay.Rajpurohit");
  await type(inputs[1]!, "Fictional Person");
  await type(inputs[3]!, "AUT-1694 owner-approved username account");
  await act(async () =>
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  const [url, init] = fetcher.mock.calls[0]!;
  expect(url).toBe(`/v1/platform/organisations/${TENANT}/accounts`);
  expect(JSON.parse(init.body)).toEqual({
    username: "vijay.rajpurohit",
    display_name: "Fictional Person",
    reason: "AUT-1694 owner-approved username account",
  });
  expect(new Headers(init.headers).get("idempotency-key")).toMatch(
    /^[0-9a-f-]{36}$/,
  );
  expect(onIssued).toHaveBeenCalledWith(issued);
});

it("shows the password once and forgets it on close; a replay never shows one", async () => {
  const onClose = vi.fn();
  await act(async () =>
    root.render(<OneTimePassword account={issued} onClose={onClose} />),
  );
  expect(host.textContent).toContain("fictional-temp-123");
  expect(host.textContent).toContain("Shown once");
  await act(async () =>
    [...host.querySelectorAll("button")]
      .find((b) => b.textContent?.includes("close"))!
      .click(),
  );
  expect(onClose).toHaveBeenCalled();
  expect(host.textContent).not.toContain("fictional-temp-123");
  await act(async () =>
    root.render(
      <OneTimePassword
        account={{ ...issued, temporary_password: null, replayed: true }}
        onClose={vi.fn()}
      />,
    ),
  );
  expect(host.textContent).toContain("can't be shown again");
  expect(host.querySelector("code")).toBeNull();
});

it("reissues through the temporary-password route and shows the API's refusal", async () => {
  fetcher.mockResolvedValue(
    Response.json(
      { detail: "This account already chose its own password." },
      { status: 409 },
    ),
  );
  await act(async () =>
    root.render(
      <ReissuePassword
        tenantId={TENANT}
        personId="p1"
        name="Fictional Person"
        onIssued={vi.fn()}
        onCancel={vi.fn()}
      />,
    ),
  );
  await type(host.querySelector("input")!, "Lost first message");
  await act(async () =>
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(fetcher.mock.calls[0]![0]).toBe(
    `/v1/platform/organisations/${TENANT}/accounts/p1/temporary-password`,
  );
  expect(host.textContent).toContain("already chose its own password");
});
