// Same-head isolated ReportLibrary/real-shell/NoticeCenter recovery proof.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { routeFixtureRequest } from "../../scripts/ci/sales_xray_visual.mjs";

export async function captureLibraryRecovery(origin, output) {
  const routes = new Set(
    ["failed", "initial", "loading", "empty"].map(
      (state) => `/review-fixture/report-library?state=${state}`,
    ),
  );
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
          locale: "en-GB",
          timezoneId: "UTC",
        });
        const requests = [];
        await context.route("**/*", (route) => {
          const request = route.request();
          if (new URL(request.url()).pathname.startsWith("/v1/"))
            requests.push({
              method: request.method(),
              path: new URL(request.url()).pathname,
              library_reader:
                new URL(request.url()).searchParams.has("include_kind") &&
                new URL(request.url()).searchParams.has("include_saved"),
            });
          return routeFixtureRequest(route, origin, routes);
        });
        if (scheme === "dark")
          await context.addInitScript(() =>
            localStorage.setItem("sales-xray:theme", "dark"),
          );
        const page = await context.newPage();
        await page.clock.setFixedTime(new Date("2026-10-03T12:00:00Z"));
        const exceptions = [];
        page.on("pageerror", (error) => exceptions.push(error.name));
        const prefix = `library-${width}-${scheme}`;
        const rows = page.locator("[data-report-card]");
        const shots = [];
        const shot = async (state) => {
          await page.evaluate(() => document.fonts.ready);
          const overflow = await page.evaluate(() =>
            Math.max(0, document.documentElement.scrollWidth - innerWidth),
          );
          assert.equal(overflow, 0);
          const filename = `${prefix}-${state}.png`;
          await page.screenshot({
            path: resolve(output, filename),
            fullPage: false,
          });
          shots.push({ state, filename, rows: await rows.count(), overflow });
        };
        try {
          await page.goto(
            `${origin}/review-fixture/report-library?state=failed`,
            { waitUntil: "networkidle" },
          );
          await page
            .getByText(
              "Some calls couldn't load. The calls shown are still available.",
            )
            .waitFor();
          assert.equal(await rows.count(), 4);
          await shot("failed");
          const footer = page.getByText(
            "Some calls couldn't load. The calls shown are still available.",
          );
          await footer.scrollIntoViewIfNeeded();
          await shot("failed-footer");
          await page.waitForTimeout(1300);
          await page.evaluate(() =>
            document.dispatchEvent(new Event("scroll")),
          );
          const folded = page.getByRole("button", {
            name: "Some calls didn't load",
            exact: true,
          });
          await folded.waitFor();
          assert.equal(await folded.getAttribute("aria-expanded"), "false");
          await shot("folded");
          // A standard library pill opens the card; then its real retry starts the read.
          await folded.click();
          await page
            .getByRole("button", { name: "Try again", exact: true })
            .click();
          await page
            .getByText("Loading older calls…", { exact: true })
            .waitFor();
          assert.equal(await rows.count(), 4);
          await shot("retry-pending");
          await page.evaluate(() =>
            window.dispatchEvent(new Event("sx:fixture-library-release")),
          );
          await page.waitForFunction(
            () => document.querySelectorAll("[data-report-card]").length === 6,
          );
          assert.equal(
            await page
              .getByText("Loading older calls…", { exact: true })
              .count(),
            0,
          );
          assert.equal(
            await page
              .getByRole("button", {
                name: "Some calls didn't load",
                exact: true,
              })
              .count(),
            0,
          );
          await shot("recovered");
          for (const state of ["initial", "loading", "empty"]) {
            await page.goto(
              `${origin}/review-fixture/report-library?state=${state}`,
              { waitUntil: "networkidle" },
            );
            if (state === "initial")
              await page
                .getByRole("heading", { name: "Your calls didn't load" })
                .waitFor();
            if (state === "loading")
              await page.getByLabel("Loading calls", { exact: true }).waitFor();
            if (state === "empty")
              await page
                .getByText(
                  "No calls yet. Analyse a call and its report shows here.",
                  { exact: true },
                )
                .waitFor();
            assert.equal(await rows.count(), 0);
            await shot(state);
          }
          assert.deepEqual(exceptions, []);
          assert.equal(
            requests.filter((request) => request.library_reader).length,
            0,
            "injected library reader must not call its submissions API",
          );
          // All other API requests from the real shell are blocked by the shared route guard.
          receipts.push({
            width,
            scheme,
            shots,
            exceptions,
            blocked_shell_requests: requests,
          });
        } catch (error) {
          console.error("Library proof failed", {
            path: new URL(page.url()).pathname,
            rows: await rows.count(),
            completed_states: shots.map((shot) => shot.state),
          });
          await page
            .screenshot({
              path: resolve(output, `${prefix}-failure.png`),
              fullPage: false,
            })
            .catch(() => {});
          throw error;
        }
        await context.close();
      }
    }
  } finally {
    await browser.close();
    await writeFile(
      resolve(output, "library-recovery-receipt.json"),
      JSON.stringify(receipts, null, 2),
    );
  }
  return receipts;
}
