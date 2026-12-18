// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({
  desk: false,
  trips: [] as string[],
  notices: [] as { title?: string }[],
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));
vi.mock("../notice-center", () => ({
  notify: (notice: { title?: string }) => seen.notices.push(notice),
}));
vi.mock("../ui/desk", () => ({ useDesk: () => seen.desk }));
vi.mock("../sign-in-connect", () => ({
  goToProvider: (url: string) => seen.trips.push(url),
}));
vi.mock("../ui/brand-tile", () => ({ BrandTile: () => null }));
vi.mock("../report-entities", () => ({ BrandMark: () => null }));

import { AppScreen } from "./app-screens";
import { forgetApps } from "./apps-store";
import { SUB_SCREENS, subScreenAt } from "./settings-subscreens";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const NUMBER = "6b7c0f4e-0000-4000-8000-000000000001";
const NOW = new Date().toISOString();
const whatsapp = () => ({
  configured: true,
  numbers: [
    {
      id: NUMBER,
      displayNumber: "+91 90000 00000",
      autoReplies: {
        firstReply: {
          on: true,
          template: "lead_welcome",
          language: "en",
          who: "every_lead",
          agreed: true,
        },
        outOfHours: { on: false, text: "" },
      },
      dispatchPolicy: {
        mode: "ALLOWLIST_ONLY",
        allowlist: ["+919000000001"],
        paused: false,
        revision: 3,
        enforced: true,
        globalStop: false,
      },
    },
  ],
  templates: [
    {
      name: "lead_welcome",
      language: "en",
      category: "UTILITY",
      status: "APPROVED",
      text: "Hi {{1}}, thank you.",
      parts: 1,
    },
    {
      name: "fees_note",
      language: "en",
      category: "MARKETING",
      status: "REJECTED",
      text: "Pay today",
      parts: 0,
      rejectedReason: "PROMOTIONAL",
    },
  ],
});
const health = {
  checkedAt: NOW,
  apps: [
    {
      app: "whatsapp",
      name: "WhatsApp",
      state: "problem",
      words: "1 number connected.",
      configured: true,
      connect: { method: "GET", path: "/v1/lead-desk/whatsapp/start" },
      connections: [
        {
          id: NUMBER,
          label: "+91 90000 00000",
          state: "problem",
          disconnect: {
            method: "POST",
            path: `/v1/lead-desk/whatsapp/numbers/${NUMBER}/disconnect`,
          },
        },
      ],
      lastError: { at: NOW, words: "Meta says the token expired." },
      tests: [
        { kind: "send_test", label: "Send a test message", needs: ["to"] },
      ],
    },
    {
      app: "google_ads",
      name: "Google Ads lead forms",
      state: "not_connected",
      words: "Not connected.",
      configured: true,
      connect: { method: "GET", path: "/v1/lead-desk/google/connect" },
      tests: [],
    },
  ],
};

let host: HTMLElement;
let root: Root;
let sent: { path: string; method: string; body: unknown }[];
let refuse = 0;

beforeEach(() => {
  forgetApps();
  Object.assign(seen, { desk: false, trips: [], notices: [] });
  sent = [];
  refuse = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input).replace("/v1/lead-desk", "").split("?")[0];
      const method = init.method ?? "GET";
      if (refuse) return Response.json({ detail: "No" }, { status: refuse });
      if (method !== "GET")
        sent.push({
          path,
          method,
          body: init.body ? JSON.parse(String(init.body)) : null,
        });
      if (path === "/integrations/health") return Response.json(health);
      return Response.json(whatsapp());
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const show = async (slug: string) => {
  await act(async () => root.render(<AppScreen slug={slug} />));
  await act(async () => undefined);
};
const button = (words: string) =>
  [...host.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(words),
  );
const tap = (element: Element | null | undefined) =>
  act(async () => {
    (element as HTMLElement).click();
  });
const hrefs = () =>
  [...host.querySelectorAll("a")].map((link) => link.getAttribute("href"));

it("says what is wrong once, with one button, and a row for each part", async () => {
  await show("whatsapp");
  expect(host.textContent).toContain("+91 90000 00000");
  expect(host.textContent).toContain("Meta says the token expired.");
  expect(button("Connect again")).toBeTruthy();
  for (const part of ["replies", "templates", "test", "sending", "not-leads"]) {
    const href = `/settings/apps/whatsapp/${part}`;
    expect(hrefs()).toContain(href);
    // Every row leads to a screen that exists.
    expect(subScreenAt(href)).not.toBeNull();
  }
});

it("offers Connect, and nothing to disconnect, before an app is connected", async () => {
  await show("google-ads");
  expect(button("Connect")).toBeTruthy();
  expect(host.textContent).not.toContain("Disconnect");
});

it("asks again before it disconnects, then disconnects that number", async () => {
  await show("whatsapp");
  await tap(button("Disconnect"));
  expect(sent).toEqual([]);
  await tap(button("Disconnect now"));
  expect(sent[0]).toMatchObject({
    path: `/whatsapp/numbers/${NUMBER}/disconnect`,
    method: "POST",
  });
});

it("saves the automatic replies only once something changed", async () => {
  await show("whatsapp/replies");
  expect(button("Save")).toBeUndefined();
  await tap(host.querySelector('[aria-label="Reply outside your work hours"]'));
  await tap(button("Save"));
  expect(sent[0]).toMatchObject({
    path: `/whatsapp/numbers/${NUMBER}/auto-replies`,
    method: "PUT",
    body: { firstReply: { on: true }, outOfHours: { on: true } },
  });
});

it("never opens sending to real leads without the second yes", async () => {
  await show("whatsapp/sending");
  await tap(button("Every lead"));
  expect(button("Save")?.disabled).toBe(true);
  await tap(host.querySelector('[aria-label="Send to real leads"]'));
  expect(button("Save")?.disabled).toBe(false);
  await tap(button("Save"));
  expect(sent[0]).toMatchObject({
    path: `/whatsapp/numbers/${NUMBER}/dispatch-policy`,
    body: { mode: "LIVE", confirmLive: true, revision: 3 },
  });
});

it("shows each template's words, where it stands and why Meta said no", async () => {
  await show("whatsapp/templates");
  expect(host.textContent).toContain("Lead welcome");
  expect(host.textContent).toContain("Meta said: PROMOTIONAL");
  await tap(button("Check with Meta"));
  expect(sent[0].path).toBe(`/whatsapp/numbers/${NUMBER}/templates/sync`);
});

it("tells a member that owners and admins connect apps", async () => {
  refuse = 403;
  await show("whatsapp");
  expect(host.textContent).toContain("Owners and admins connect apps");
});

it("knows a screen whose address ends in a slash", () => {
  expect(subScreenAt("/settings/apps/whatsapp/")?.title).toBe("WhatsApp");
  expect(subScreenAt("/settings/apps/whatsapp/replies/")?.slug).toBe(
    "whatsapp/replies",
  );
  expect(subScreenAt("/settings/apps/")).toBeNull();
});

it("gives every screen's address one title", () => {
  const paths = SUB_SCREENS.map(
    (screen) => `/settings/${screen.section}/${screen.slug}`,
  );
  expect(new Set(paths).size).toBe(paths.length);
  for (const path of paths) expect(subScreenAt(path)?.title).toBeTruthy();
});
