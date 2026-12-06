// Isolated runner proof. Reuses the existing fixture server and rejects all API traffic.
// Called by the retained wb-ci request adapter, never by the application.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { routeFixtureRequest } from "../../scripts/ci/sales_xray_visual.mjs";

export async function captureReportRecovery(origin, output) {
  const routes = new Set([
    "/review-fixture/reports?failed=1",
    "/review-fixture/reports?calls=1&loading=1",
    "/review-fixture/reports?calls=1",
  ]);
  const browser = await chromium.launch();
  const receipts = [];
  try {
    for (const width of [390, 360, 1440]) {
      for (const scheme of ["light", "dark"]) {
        const context = await browser.newContext({
          viewport: { width, height: width === 1440 ? 900 : 844 },
          colorScheme: scheme,
          reducedMotion: "reduce",
          serviceWorkers: "block",
        });
        const blocked = [];
        await context.route("**/*", (route) => {
          if (route.request().url().includes("/api/"))
            blocked.push("API request");
          return routeFixtureRequest(route, origin, routes);
        });
        if (scheme === "dark")
          await context.addInitScript(() =>
            localStorage.setItem("sales-xray:theme", "dark"),
          );
        const page = await context.newPage();
        const exceptions = [];
        page.on("pageerror", (error) => exceptions.push(error.name));
        const prefix = `recovery-${width}-${scheme}`;
        const shot = async (state) => {
          await page.evaluate(() => document.fonts.ready);
          await page.screenshot({
            path: resolve(output, `${prefix}-${state}.png`),
            fullPage: true,
          });
        };
        const measure = () =>
          page.evaluate(() => ({
            overflow: Math.max(
              0,
              document.documentElement.scrollWidth - innerWidth,
            ),
            panelHeight:
              document
                .querySelector("section[data-panel]")
                ?.getBoundingClientRect().height ?? null,
            rowHeight:
              document
                .querySelector('ul[aria-label*="seller"] li')
                ?.getBoundingClientRect().height ?? null,
          }));
        await page.goto(`${origin}/review-fixture/reports?failed=1`, {
          waitUntil: "networkidle",
        });
        const retry = page.getByRole("button", {
          name: "Try again",
          exact: true,
        });
        await retry.waitFor();
        assert.match(await page.locator("main").innerText(), /couldn't load/);
        await shot("results-before");
        await page.waitForTimeout(1300);
        await page
          .getByRole("heading", { name: "Reports", exact: true })
          .click();
        const folded = page.getByRole("button", {
          name: "Some reports didn't load",
          exact: true,
        });
        await folded.waitFor();
        assert.equal(await folded.getAttribute("aria-expanded"), "false");
        await shot("results-folded");
        await retry.click();
        await page.getByText(/19 reports ready/).waitFor();
        assert.doesNotMatch(
          await page.locator("main").innerText(),
          /couldn't load/,
        );
        assert.equal(await retry.count(), 0);
        await shot("results-after");
        const results = await measure();
        await page.goto(`${origin}/review-fixture/reports?calls=1&loading=1`, {
          waitUntil: "networkidle",
        });
        await page.locator('[aria-busy="true"]').waitFor();
        await shot("calls-loading");
        const loading = await measure();
        await page.goto(`${origin}/review-fixture/reports?calls=1`, {
          waitUntil: "networkidle",
        });
        await page.getByRole("button", { name: "CSV", exact: true }).waitFor();
        await page.waitForFunction(
          () => !document.querySelector("button[disabled]"),
        );
        await shot("calls-ready");
        const ready = await measure();
        assert.ok(
          loading.panelHeight > 0 && ready.panelHeight > 0,
          "panel must be measured",
        );
        if (width < 760) {
          assert.ok(
            loading.rowHeight > 0 && ready.rowHeight > 0,
            "phone row must be measured",
          );
          assert.ok(
            Math.abs(loading.panelHeight - ready.panelHeight) <= 1,
            "phone panel must stay stable",
          );
          assert.ok(
            Math.abs(loading.rowHeight - ready.rowHeight) <= 1,
            "phone outline must match seller row",
          );
        }
        assert.deepEqual(blocked, []);
        assert.deepEqual(exceptions, []);
        for (const state of [results, loading, ready])
          assert.equal(state.overflow, 0);
        receipts.push({
          width,
          scheme,
          results,
          loading,
          ready,
          blocked_api_requests: blocked.length,
          exceptions,
        });
        await context.close();
      }
    }
  } finally {
    await browser.close();
    await writeFile(
      resolve(output, "recovery-receipt.json"),
      JSON.stringify(receipts, null, 2),
    );
  }
  return receipts;
}
