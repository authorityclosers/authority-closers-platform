// Fictional refresh conflicts only; every API/provider request stays blocked.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { routeFixtureRequest } from "../../scripts/ci/sales_xray_visual.mjs";

export async function capturePolicyRefresh(origin, output) {
  const base = "/review-fixture/whatsapp-dispatch?state=refresh";
  const routes = new Set([base, `${base}&theme=light`, `${base}&theme=dark`]);
  const browser = await chromium.launch();
  const receipts = [];
  try {
    for (const width of [390, 360, 1440]) {
      for (const scheme of ["light", "dark"]) {
        const context = await browser.newContext({
          viewport: { width, height: width === 1440 ? 900 : 844 },
          reducedMotion: "reduce",
          colorScheme: scheme,
          serviceWorkers: "block",
        });
        const requests = [];
        await context.route("**/*", (route) => {
          if (new URL(route.request().url()).pathname.startsWith("/v1/"))
            requests.push({
              method: route.request().method(),
              path: new URL(route.request().url()).pathname,
            });
          return routeFixtureRequest(route, origin, routes);
        });
        const page = await context.newPage();
        const exceptions = [];
        page.on("pageerror", (error) => exceptions.push(error.name));
        const shots = [];
        const shot = async (state) => {
          await page.evaluate(() => document.fonts.ready);
          const overflow = await page.evaluate(() =>
            Math.max(0, document.documentElement.scrollWidth - innerWidth),
          );
          assert.equal(overflow, 0);
          const filename = `policy-${width}-${scheme}-${state}.png`;
          await page.screenshot({
            path: resolve(output, filename),
            fullPage: true,
          });
          shots.push({ state, filename, overflow });
        };
        try {
          await page.goto(
            `${origin}/review-fixture/whatsapp-dispatch?state=refresh&theme=${scheme}`,
            { waitUntil: "networkidle" },
          );
          const pause = page.getByRole("switch", { name: "Pause this number" });
          const refresh = page.getByRole("button", {
            name: "Review: refresh controls",
            exact: true,
          });
          await pause.waitFor();
          await shot("before");
          await refresh.click();
          assert.equal(await pause.isChecked(), true);
          assert.equal(
            await page
              .getByRole("button", { name: "Save controls", exact: true })
              .count(),
            0,
          );
          await shot("pristine-refreshed");
          await page.getByRole("combobox").first().selectOption("LIVE");
          await pause.uncheck();
          const confirm = page.getByRole("switch", {
            name: "Allow live sends",
          });
          await confirm.check();
          const save = page.getByRole("button", {
            name: "Save controls",
            exact: true,
          });
          assert.equal(await save.isEnabled(), true);
          await refresh.click();
          assert.equal(await save.isDisabled(), true);
          assert.equal(await pause.isChecked(), false);
          assert.equal(
            await page.getByRole("combobox").first().inputValue(),
            "LIVE",
          );
          await shot("conflict");
          await page
            .getByRole("button", { name: "Load latest controls", exact: true })
            .click();
          assert.equal(await pause.isChecked(), true);
          assert.equal(
            await page.getByRole("combobox").first().inputValue(),
            "ALLOWLIST_ONLY",
          );
          assert.equal(await save.count(), 0);
          await shot("latest-loaded");
          assert.deepEqual(exceptions, []);
          assert.deepEqual(
            requests.filter(
              (request) =>
                request.method !== "GET" || request.path !== "/v1/app/config",
            ),
            [],
            "only the root compatibility provider may attempt its blocked config read",
          );
          receipts.push({
            width,
            scheme,
            shots,
            exceptions,
            blocked_shell_requests: requests,
          });
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
  return receipts;
}
