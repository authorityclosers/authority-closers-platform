// Run against a compiled Next.js app on loopback. The browser must start all
// three boot reads while every JavaScript chunk is held. Hydration starts
// while those reads are still pending, and the app takes the same answers.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const origin = new URL(process.env.ORIGIN ?? "http://127.0.0.1:3193").origin;
assert.match(origin, /^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
const config = "/v1/app/config";
const identity = "/v1/me/workspaces";
const directory = "/v1/me/sales-xray-workspaces";
const tenant = "00000000-0000-4000-8000-000000000004";
const histories = "/v1/sales-xray/ask-dipak/conversations";

const responses = {
  [config]: {
    min_app_version: { android: "0.0.0", ios: "0.0.0", desktop: "0.0.0" },
    recommended_app_version: {
      android: "0.0.0",
      ios: "0.0.0",
      desktop: "0.0.0",
    },
    features_off: [],
  },
  [identity]: {
    person_id: "00000000-0000-4000-8000-000000000001",
    session_id: "00000000-0000-4000-8000-000000000002",
    selected_tenant_id: tenant,
    workspaces: [{ tenant_id: tenant, name: "Fictional speed workspace" }],
  },
  [directory]: {
    selected_tenant_id: tenant,
    workspaces: [
      {
        tenant_id: tenant,
        kind: "personal",
        name: "Fictional speed workspace",
        role: "owner",
        sales_xray_enabled: true,
      },
    ],
  },
  [histories]: { conversations: [] },
  [`${histories}/saved`]: { conversations: [] },
};

const browser = await chromium.launch({
  executablePath: process.env.SX_GATE_CHROME,
  args: ["--no-sandbox"],
});
try {
  for (const [path, expected] of [
    ["/ask-dipak", [config, identity, directory]],
    ["/login", [config]],
  ]) {
    const context = await browser.newContext({
      viewport: { width: 393, height: 851 },
      isMobile: true,
      hasTouch: true,
      serviceWorkers: "block",
    });
    const scripts = Promise.withResolvers();
    const boot = Promise.withResolvers();
    const started = new Map();
    let firstChunk;
    let receivedChunk;
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await page.addInitScript(() => {
      window.SXPhone = {
        postMessage(raw) {
          if (JSON.parse(raw).id === "web-ready") window.__testHydrated = true;
        },
      };
    });
    await context.addCookies([
      { name: "speed_fixture", value: "fictional", url: origin },
    ]);
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.resourceType() === "script") {
        firstChunk ??= performance.now();
        await scripts.promise;
        return route.continue();
      }
      if (!url.pathname.startsWith("/v1/")) return route.continue();
      if (request.method() !== "GET") return route.abort();
      if ([config, identity, directory].includes(url.pathname)) {
        const calls = started.get(url.pathname) ?? [];
        calls.push({
          time: performance.now(),
          cookie: Boolean(
            (await request.allHeaders()).cookie?.includes("speed_fixture="),
          ),
        });
        started.set(url.pathname, calls);
        await boot.promise;
      }
      const json = responses[url.pathname];
      await route.fulfill({ status: json ? 200 : 404, json: json ?? {} });
    });
    try {
      await page.goto(`${origin}${path}`, { waitUntil: "commit" });
      await page.waitForFunction(() => {
        const read = window.__sxEarly;
        return read && Object.hasOwn(read, "/v1/app/config");
      });
      const waitForBoot = async () => {
        const deadline = performance.now() + 15_000;
        while (!firstChunk || !expected.every((key) => started.has(key))) {
          assert.ok(
            performance.now() < deadline,
            "HTML did not start every expected read",
          );
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      };
      await waitForBoot();
      const firstResponse = page.waitForResponse(
        (response) =>
          response.request().resourceType() === "script" && response.ok(),
      );
      scripts.resolve();
      await firstResponse;
      receivedChunk = performance.now();
      // Keep the HTML requests in flight past the script release so the
      // hydrated shell exercises promise reuse rather than HTTP caching.
      await page.waitForFunction(() => window.__testHydrated);
      boot.resolve();
      if (path === "/ask-dipak")
        await page.waitForFunction(() =>
          document.querySelector(
            'button[aria-label="New chat"]:not(:disabled)',
          ),
        );
      else await page.locator("#account-auth-heading").waitFor();
      await page.waitForTimeout(150);
      assert.deepEqual([...started.keys()].sort(), [...expected].sort());
      const starts = Object.fromEntries(
        expected.map((route) => {
          const [call, ...duplicates] = started.get(route);
          assert.equal(
            duplicates.length,
            0,
            `${route} was sent more than once`,
          );
          assert.ok(call.time < receivedChunk, `${route} waited for JS`);
          assert.equal(call.cookie, route !== config, `${route} cookie policy`);
          return [route, Math.round(receivedChunk - call.time)];
        }),
      );
      console.log(JSON.stringify({ path, msBeforeFirstJsResponse: starts }));
    } finally {
      scripts.resolve();
      boot.resolve();
      await context.close();
    }
  }
} finally {
  await browser.close();
}
