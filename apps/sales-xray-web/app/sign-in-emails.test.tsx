// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ notices: [] as unknown[] }));
vi.mock("./notice-center", () => ({
  notify: (notice: unknown) => seen.notices.push(notice),
}));
vi.mock("./ui/brand-tile", () => ({ BrandTile: () => null }));

import {
  parseEmailAddresses,
  SignInEmails,
  type EmailAddress,
} from "./sign-in-emails";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const MAIN: EmailAddress = {
  id: null,
  email: "ankita@example.test",
  main: true,
  signsIn: true,
  pending: false,
  addedAt: null,
  lastUsedAt: null,
  removable: false,
};

async function flush() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

function button(text: string) {
  return Array.from(host.querySelectorAll("button")).find(
    (item) => item.textContent === text,
  );
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit(form: HTMLFormElement) {
  await act(async () => {
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  });
  await flush();
}

function render(emails: EmailAddress[], onChanged = vi.fn()) {
  act(() =>
    root.render(
      <SignInEmails
        emails={emails}
        maxEmails={5}
        freshMinutes={10}
        onChanged={onChanged}
      />,
    ),
  );
  return onChanged;
}

beforeEach(() => {
  seen.notices = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("reads the account's emails and never lets the main one be removed", () => {
  const rows = parseEmailAddresses([
    { id: null, email: "main@example.test", main: true, removable: true },
    {
      id: "e1",
      email: "work@example.test",
      main: false,
      signs_in: true,
      pending: false,
      added_at: "2026-12-12T10:00:00+00:00",
      removable: true,
    },
    { email: "not-an-email" },
    null,
  ]);
  expect(rows.map((row) => [row.email, row.removable, row.signsIn])).toEqual([
    ["main@example.test", false, false],
    ["work@example.test", true, true],
  ]);
  expect(parseEmailAddresses("x")).toEqual([]);
});

it("adds an email only after the code sent to it is typed back", async () => {
  const calls: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        url,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (url.endsWith("/emails/add"))
        return new Response(JSON.stringify({ pending: "hr@example.test" }), {
          status: 202,
        });
      return new Response(JSON.stringify({ added: "hr@example.test" }), {
        status: 200,
      });
    }),
  );
  const onChanged = render([MAIN]);
  expect(host.textContent).toContain("Add an email");
  await act(async () => button("Add")?.click());
  const email = host.querySelector<HTMLInputElement>('input[type="email"]');
  expect(email).not.toBeNull();
  await type(email!, "HR@example.test");
  await submit(host.querySelector("form")!);
  expect(calls[0]).toEqual({
    url: "/v1/me/sign-in-methods/emails/add",
    body: { email: "HR@example.test" },
  });
  expect(host.textContent).toContain("Code sent to hr@example.test");
  const code = host.querySelector<HTMLInputElement>(
    'input[autocomplete="one-time-code"]',
  );
  await type(code!, "12a3456");
  await submit(host.querySelector("form")!);
  expect(calls[1]).toEqual({
    url: "/v1/me/sign-in-methods/emails/confirm",
    body: { email: "hr@example.test", code: "123456" },
  });
  expect(onChanged).toHaveBeenCalledTimes(2);
  expect(host.querySelector("form")).toBeNull();
  expect(JSON.stringify(seen.notices)).toContain("Email added");
});

it("says plainly when the email belongs to another account", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            detail: {
              code: "in_use",
              message:
                "That email already belongs to another Sales XRay account. Sign in with it to use that account, or ask us to join the two.",
            },
          }),
          { status: 409 },
        ),
    ),
  );
  render([MAIN]);
  await act(async () => button("Add")?.click());
  await type(
    host.querySelector<HTMLInputElement>('input[type="email"]')!,
    "taken@example.test",
  );
  await submit(host.querySelector("form")!);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "already belongs to another Sales XRay account",
  );
  expect(host.textContent).not.toContain("Code sent to");
});

it("asks before removing a working email, and cancels a pending one at once", async () => {
  const urls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ removed: "x" }), { status: 200 });
    }),
  );
  render([
    MAIN,
    {
      ...MAIN,
      id: "work",
      email: "work@example.test",
      main: false,
      removable: true,
    },
    {
      ...MAIN,
      id: "waiting",
      email: "waiting@example.test",
      main: false,
      signsIn: false,
      pending: true,
      removable: true,
    },
  ]);
  expect(host.textContent).toContain("Waiting for the code we emailed to it.");
  await act(async () => button("Remove")?.click());
  expect(urls).toEqual([]);
  expect(button("Remove this email?")).toBeDefined();
  await act(async () => button("Remove this email?")?.click());
  await flush();
  await act(async () => button("Cancel")?.click());
  await flush();
  expect(urls).toEqual([
    "/v1/me/sign-in-methods/emails/work/remove",
    "/v1/me/sign-in-methods/emails/waiting/remove",
  ]);
});

it("adds and removes an email from a phone's rows with the same calls", async () => {
  // A phone: happy-dom's own window is a computer's width.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  const calls: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        url,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(
        JSON.stringify({ pending: "hr@example.test", removed: "x" }),
        { status: 200 },
      );
    }),
  );
  act(() =>
    root.render(
      <SignInEmails
        emails={[
          MAIN,
          {
            ...MAIN,
            id: "work",
            email: "work@example.test",
            main: false,
            removable: true,
          },
        ]}
        maxEmails={5}
        freshMinutes={10}
        onChanged={vi.fn()}
        phone
      />,
    ),
  );
  expect(host.textContent).toContain("Email codework@example.test");
  // The address may break after its "@" and nowhere inside a word.
  expect(
    [...host.querySelectorAll("li small [class*=part]")].map(
      (part) => part.textContent,
    ),
  ).toEqual(["work@", "example.test"]);
  await act(async () => button("Remove")?.click());
  expect(calls).toEqual([]);
  await act(async () => button("Remove?")?.click());
  await flush();
  const add = Array.from(host.querySelectorAll("button")).find((item) =>
    item.textContent?.startsWith("Add an email"),
  );
  await act(async () => add?.click());
  await type(
    host.querySelector<HTMLInputElement>('input[type="email"]')!,
    "hr@example.test",
  );
  await submit(host.querySelector("form")!);
  expect(calls).toEqual([
    { url: "/v1/me/sign-in-methods/emails/work/remove", body: null },
    {
      url: "/v1/me/sign-in-methods/emails/add",
      body: { email: "hr@example.test" },
    },
  ]);
  expect(host.textContent).toContain("Code sent to hr@example.test");
});
