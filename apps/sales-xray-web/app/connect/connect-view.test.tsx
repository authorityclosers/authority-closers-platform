import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ConnectView, readAsk } from "./connect-view";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const QUERY =
  "?client_id=sxc_abc&redirect_uri=https%3A%2F%2Fpartner.example.test%2Fcb&scope=leads%3Aread" +
  "&code_challenge=" +
  "a".repeat(43) +
  "&code_challenge_method=S256&response_type=code&state=s1&extra=ignored";

let root: Root;
let host: HTMLDivElement;
const posts: Array<{ url: string; body: unknown }> = [];

beforeEach(() => {
  posts.length = 0;
  window.history.replaceState(null, "", `/connect${QUERY}`);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

async function flush() {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
}

function stub(check: { status: number; body: unknown }) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      posts.push({ url, body: JSON.parse(String(init?.body ?? "null")) });
      if (url.endsWith("/check"))
        return new Response(JSON.stringify(check.body), {
          status: check.status,
        });
      return new Response(JSON.stringify({ redirect: "#left" }), {
        status: 200,
      });
    }),
  );
}

it("reads only the OAuth fields from the address", () => {
  expect(readAsk(QUERY)).toEqual({
    client_id: "sxc_abc",
    redirect_uri: "https://partner.example.test/cb",
    scope: "leads:read",
    code_challenge: "a".repeat(43),
    code_challenge_method: "S256",
    response_type: "code",
    state: "s1",
  });
});

it("shows the app, the organisation and what it may do", async () => {
  stub({
    status: 200,
    body: {
      app: { name: "Partner CRM", client_id: "sxc_abc" },
      returns_to: "partner.example.test",
      organisation: { id: "t1", name: "Fictional Solar Co" },
      scopes: [{ key: "leads:read", label: "Read leads" }],
    },
  });
  await act(async () => root.render(<ConnectView />));
  await flush();
  expect(host.textContent).toContain("Connect Partner CRM to Sales XRay?");
  expect(host.textContent).toContain("Fictional Solar Co");
  expect(host.textContent).toContain("Read leads");
  expect(host.textContent).toContain("partner.example.test");
  // Where Apps with access stands today.
  expect(host.textContent).toContain("Settings → Developers");
  const cancel = [...host.querySelectorAll("button")].find(
    (b) => b.textContent === "Cancel",
  );
  await act(async () => cancel?.click());
  await flush();
  expect(posts.at(-1)).toMatchObject({
    url: "/v1/oauth/authorize/decision",
    body: { client_id: "sxc_abc", state: "s1", approve: false },
  });
});

it("never redirects for an unknown app", async () => {
  stub({
    status: 400,
    body: { detail: "This app is not registered with Sales XRay." },
  });
  await act(async () => root.render(<ConnectView />));
  await flush();
  expect(host.textContent).toContain("This link can't be used");
  expect(host.textContent).toContain("not registered");
  expect(host.querySelector("button")).toBeNull();
});

it("asks a person to connect a checked app to their own account", async () => {
  stub({
    status: 200,
    body: {
      app: {
        name: "Pulse",
        client_id: "sxc_abc",
        verified: true,
        maker: "Fictional Maker",
        self_registered: false,
      },
      reach: "person",
      returns_to: "pulse.example.test",
      organisation: { id: "t1", name: "Fictional Solar Co" },
      workspace: {
        id: "t1",
        kind: "organisation",
        name: "Fictional Solar Co",
        role: "member",
      },
      scopes: [{ key: "calls:read", label: "Read calls and their status" }],
    },
  });
  await act(async () => root.render(<ConnectView />));
  await flush();
  expect(host.textContent).toContain(
    "Connect Pulse to your Sales XRay account?",
  );
  expect(host.textContent).toContain("Made by Fictional Maker");
  expect(host.textContent).toContain("Fictional Solar Co· member");
  expect(host.textContent).toContain("It will see what you see");
  expect(host.textContent).not.toContain("hasn't checked");
  const allow = [...host.querySelectorAll("button")].find(
    (b) => b.textContent === "Allow",
  );
  await act(async () => allow?.click());
  await flush();
  expect(posts[0]).toMatchObject({
    url: "/v1/oauth/authorize/check",
    body: { client_id: "sxc_abc" },
  });
  expect(posts.at(-1)).toMatchObject({
    url: "/v1/oauth/authorize/decision",
    body: { client_id: "sxc_abc", approve: true },
  });
});

it("warns before connecting an app nobody checked", async () => {
  stub({
    status: 200,
    body: {
      app: { name: "Fictional Host", client_id: "sxc_abc", verified: false },
      reach: "person",
      returns_to: "host.example.test",
      organisation: { id: "t1", name: "Personal" },
      workspace: { id: "t1", kind: "personal", name: "Personal", role: null },
      scopes: [{ key: "calls:read", label: "Read calls and their status" }],
    },
  });
  await act(async () => root.render(<ConnectView />));
  await flush();
  expect(host.textContent).toContain("Sales XRay hasn't checked this app");
  expect(host.textContent).toContain("host.example.test");
  expect(host.textContent).toContain("Personal");
});

it("sends a person without a workspace to open one", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({ detail: "Open your Personal workspace." }),
          { status: 403, headers: { "x-connect-reach": "person" } },
        ),
    ),
  );
  await act(async () => root.render(<ConnectView />));
  await flush();
  expect(host.textContent).toContain("Choose a workspace");
  expect(host.querySelector('a[href="/dashboard"]')?.textContent).toBe(
    "Open Sales XRay",
  );
});

it("says what the plan left out, by plan name and never a price", async () => {
  stub({
    status: 200,
    body: {
      app: { name: "ChatGPT", client_id: "sxc_abc", verified: false },
      reach: "person",
      returns_to: "chatgpt.com",
      organisation: { id: "t1", name: "Fictional Solar Co" },
      workspace: {
        id: "t1",
        kind: "organisation",
        name: "Fictional Solar Co",
        role: "admin",
      },
      scopes: [{ key: "leads:read", label: "Read leads" }],
      not_included: [
        {
          key: "leads:notes",
          label: "Add notes to leads",
          comes_with: "Organisation",
        },
      ],
    },
  });
  await act(async () => root.render(<ConnectView />));
  await flush();
  expect(host.textContent).toContain(
    "Not in this plan: Add notes to leads (comes with Organisation).",
  );
  expect(host.textContent).not.toMatch(/₹|price/i);
});
