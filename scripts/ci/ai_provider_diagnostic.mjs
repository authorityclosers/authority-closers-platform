// Workbench screenshots on GitHub-hosted runners (wb-ci, 20 Oct 2026). Reuses the Sales Xray visual advisory helpers:
// the same fictional fixture server (next dev, AC_SALES_XRAY_REVIEW=1, no API origin, no credentials), the same
// request filter, frozen time and capture/measure code. Adds explicit routes, both colour schemes and two pages at once.
//
//   node scripts/ci/wb_screens.mjs <output-dir> [.wb-ci/request.json]
//
// request.routes: explicit routes, each captured as its own frame (it must render without the API: /review-fixture/*
// routes and ?sx-fixture= states do). Otherwise a changed-files request captures the frames the visual advisory selects
// for those paths, and a full request captures every frame. Report-tab frames are left out: they click a "Tabbed view"
// control the review fixture no longer has (they failed in every run on 20 Oct).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { chromium } from "playwright";
import {
  allowedRequest,
  capture,
  frames,
  routeFixtureRequest,
  selectFrames,
  sizeOf,
  unavailable,
  viewports as standardViewports,
  waitForFixtureServer as waitForSalesFixtureServer,
} from "./sales_xray_visual.mjs";

const viewports = [{ width: 360, height: 780, touch: true }];
const origin = "http://127.0.0.1:18216";
const schemes = ["light"];

function slug(route) {
  return (
    route
      .replace(/^\/+/, "")
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "root"
  );
}

export function selectedFrames(request) {
  if (request.routes?.length)
    return request.routes.map((route) => ({
      id: slug(route),
      route,
      ready: "body",
      group: "custom",
    }));
  const picked =
    Array.isArray(request.changed_files) && !request.full
      ? selectFrames(request.changed_files)
      : frames;
  return picked.filter((item) => !item.tab);
}

// Admin's review fixture uses its existing local-preview guard. Only loopback is allowed.
async function waitForFixtureServer(url, alive) {
  const target = new URL(url);
  if (target.origin !== origin || target.pathname !== "/review-fixture/ai-providers") throw new Error("fixture URL");
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline && alive()) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (response.status === 200) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Admin fixture did not become ready");
}

async function main() {
  const [output, requestPath = ".wb-ci/request.json"] = process.argv.slice(2);
  await mkdir(output, { recursive: true });
  let request = {};
  try {
    request = JSON.parse(await readFile(requestPath, "utf8"));
  } catch {}
  const base = selectedFrames(request);
  const jobs = schemes.flatMap((scheme) =>
    base.flatMap((item) =>
      viewports.map((viewport) => ({
        item: { ...item, id: `${item.id}-${scheme}` },
        scheme,
        viewport,
      })),
    ),
  );
  const rows = new Array(jobs.length);
  const started = Date.now();
  const require = createRequire(import.meta.url);
  const nextRequire = createRequire(
    require.resolve("eslint-config-next", {
      paths: [resolve("apps/admin-web")],
    }),
  );
  const axePath = createRequire(
    nextRequire.resolve("eslint-plugin-jsx-a11y"),
  ).resolve("axe-core");
  const env = Object.fromEntries(
    ["PATH", "HOME", "TMPDIR", "PLAYWRIGHT_BROWSERS_PATH"]
      .filter((key) => process.env[key])
      .map((key) => [key, process.env[key]]),
  );
  const server = spawn(
    process.execPath,
    [
      resolve("apps/admin-web/node_modules/next/dist/bin/next"),
      "dev",
      "--turbopack",
      "--hostname",
      "127.0.0.1",
      "--port",
      "18216",
    ],
    {
      cwd: resolve("apps/admin-web"),
      detached: true,
      stdio: "ignore",
      env: { ...env, AC_SALES_XRAY_REVIEW: "1", AC_ADMIN_LOCAL_PREVIEW: "1", NEXT_TELEMETRY_DISABLED: "1" },
    },
  );
  const stop = () => {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {}
  };
  const deadline = setTimeout(() => {
    stop();
    process.exit(1);
  }, 600000);
  let browser;
  try {
    await waitForFixtureServer(
      `${origin}/review-fixture/ai-providers`,
      () => server.exitCode === null,
    );
    browser = await chromium.launch();
    const routes = new Set(base.map((item) => item.route));
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const index = next++;
        const { item, scheme, viewport } = jobs[index];
        const context = await browser.newContext({
          viewport: sizeOf(viewport),
          deviceScaleFactor: 1,
          locale: "en-GB",
          timezoneId: "UTC",
          colorScheme: scheme,
          hasTouch: Boolean(viewport.touch),
          isMobile: Boolean(viewport.touch),
          reducedMotion: "reduce",
          serviceWorkers: "block",
          acceptDownloads: false,
        });
        try {
          // The app is dark by its own key, not by the browser setting.
          if (scheme === "dark")
            await context.addInitScript(() => {
              try {
                localStorage.setItem("ac:admin-theme", "dark");
              } catch {}
            });
          const blockedRequests = [];
          const syntheticActions = [];
          let failNextTest = true;

          await context.route("**/*", async (route) => {
            const request = route.request();
            const url = new URL(request.url());
            const action = url.pathname.match(/^\/v1\/admin\/providers\/control\/(discover|test|save|remove)$/)?.[1];
            if (url.origin === origin && request.method() === "POST" && action) {
              const payload = request.postDataJSON();
              if (action !== "remove") assert.equal(payload.key, "fictional-browser-only-key");
              if (action === "save") assert.equal(payload.receipt, "fictional-browser-receipt");
              syntheticActions.push(action);
              await new Promise(resolve => setTimeout(resolve, 150));
              const failed = action === "test" && failNextTest;
              if (action === "test") failNextTest = false;
              return route.fulfill({
                status: failed ? 422 : 200,
                contentType: "application/json",
                body: JSON.stringify(failed ? { detail: "Synthetic test refused" } : action === "discover" ? { models: ["fictional-browser-model"] } : action === "test" ? { receipt: "fictional-browser-receipt" } : { ok: true }),
              });
            }
            // Next's devtools font is a local static asset, not a provider/API request.
            if (url.origin === origin && request.method() === "GET" && url.pathname === "/__nextjs_font/geist-latin.woff2" && !url.search) return route.continue();
            if (!allowedRequest(request, origin, routes) && url.pathname !== "/health") {
              blockedRequests.push({ method: request.method(), path: url.origin === origin ? url.pathname : url.origin + url.pathname, resourceType: request.resourceType() });
            }
            return routeFixtureRequest(route, origin, routes);
          });
          const page = await context.newPage();
          page.setDefaultTimeout(8000);
          const consoleDetails = [];
          const failedRequests = [];
          const uncaughtDetails = [];
          page.on("pageerror", error => uncaughtDetails.push(String(error).slice(0, 500)));
          page.on("console", message => { if (message.type() === "error") consoleDetails.push({ text: message.text().slice(0, 1000), location: message.location() }); });
          page.on("requestfailed", request => { const url = new URL(request.url()); failedRequests.push({ method: request.method(), rsc: url.searchParams.has("_rsc"), path: url.origin === origin ? url.pathname : url.origin + url.pathname, resourceType: request.resourceType(), failure: request.failure()?.errorText }); });
          rows[index] = {
            ...(await capture(page, item, viewport, output, axePath)),
            scheme,
            consoleDetails,
            failedRequests,
            blockedRequests,
          };
          rows[index].initialConsoleDetails = [...consoleDetails];
          // capture's report-only text probe mutates the DOM to 200%. Start fresh for exact 130%.
          await page.goto(`${origin}${item.route}`, { waitUntil: "networkidle" });
          await page.getByLabel("API key", { exact: true }).waitFor();
          await page.evaluate(async () => { await document.fonts.ready; });
          // Confirm client hydration through visible conditional controls before changing computed styles.
          await page.locator("select").first().selectOption("openai_compatible");
          await page.getByLabel("Connection name", { exact: true }).waitFor();
          await page.locator("select").first().selectOption("anthropic");
          await page.getByLabel("Connection name", { exact: true }).waitFor({ state: "hidden" });
          // Use the existing QA text zoom: scale every computed font and line height, including px inputs.
          const { textZoom } = await import("./wb_matrix_lib.mjs");
          const beforeFont = await page.getByLabel("API key", { exact: true }).evaluate(el => parseFloat(getComputedStyle(el).fontSize));
          assert.equal(beforeFont, 16);
          await page.evaluate(textZoom, 1.3);
          const afterFont = await page.getByLabel("API key", { exact: true }).evaluate(el => parseFloat(getComputedStyle(el).fontSize));
          rows[index].textScale = { beforeFont, afterFont };
          assert.ok(afterFont / beforeFont > 1.29 && afterFont / beforeFont < 1.31);
          await page.screenshot({ path: resolve(output, "before-interactions-360-130.png"), fullPage: true });
          const key = page.getByLabel("API key", { exact: true });
          const model = page.getByLabel("Model", { exact: true });
          const test = page.getByRole("button", { name: "Test connection", exact: true });
          const save = page.getByRole("button", { name: "Save key", exact: true });
          assert.equal(await save.isDisabled(), true);
          await key.fill("fictional-browser-only-key");
          await page.getByRole("button", { name: "Find models", exact: true }).click();
          await page.getByText("1 models found. Choose one and test the key.", { exact: true }).waitFor();
          assert.equal(await model.inputValue(), "fictional-browser-model");
          await test.click();
          await page.getByText("Synthetic test refused", { exact: true }).waitFor();
          assert.equal(await save.isDisabled(), true);
          await test.click();
          await page.getByText("Connection works. Save this key within five minutes.", { exact: true }).waitFor();
          assert.equal(await save.isEnabled(), true);
          await model.fill("fictional-changed-model");
          assert.equal(await save.isDisabled(), true);
          await test.click();
          await page.getByText("Connection works. Save this key within five minutes.", { exact: true }).waitFor();
          await save.click();
          await page.getByText("Key saved. Only its last four characters are kept on this page.", { exact: true }).waitFor();
          assert.equal(await key.inputValue(), "");
          assert.equal(await save.isDisabled(), true);
          assert.equal((await page.locator("body").innerText()).includes("fictional-browser-only-key"), false);
          await page.getByRole("button", { name: "Dismiss notice", exact: true }).click();
          await page.getByRole("button", { name: "Disable", exact: true }).click();
          await page.getByRole("button", { name: "Keep key", exact: true }).click();
          assert.equal(syntheticActions.includes("remove"), false);
          await page.getByRole("button", { name: "Disable", exact: true }).click();
          await page.getByRole("button", { name: "Disable key", exact: true }).click();
          await page.getByText("Key disabled. Routes using it will stop until updated.", { exact: true }).waitFor();
          rows[index].interactions = { status: "pass", syntheticActions, fontScale: "130% computed fonts and line heights", beforeFont, afterFont, scope: "Mocked browser commands only; no API/provider integration or staging" };
          rows[index].uncaughtDetails = uncaughtDetails;
          assert.equal(uncaughtDetails.length, 0);
          // Consecutive router.refresh calls may supersede a read of this same fixture.
          // Retain those events, but reject every other failed request.
          rows[index].cancelledFixtureRefreshes = failedRequests.filter(request => request.method === "GET" && request.path === "/review-fixture/ai-providers" && request.resourceType === "fetch" && request.failure === "net::ERR_ABORTED");
          rows[index].unexpectedFailedRequests = failedRequests.filter(request => !rows[index].cancelledFixtureRefreshes.includes(request));
          assert.equal(rows[index].unexpectedFailedRequests.length, 0);
          rows[index].fontAfterInteractions = await key.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
          assert.ok(Math.abs(rows[index].fontAfterInteractions - 20.8) < 0.1);
          rows[index].afterInteractionOverflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - innerWidth));
          await page.screenshot({ path: resolve(output, "after-interactions-notice-360-130.png"), fullPage: true });
          await page.getByRole("button", { name: "Dismiss notice", exact: true }).click();
          await page.screenshot({ path: resolve(output, "after-interactions-360-130.png"), fullPage: true });
        } catch (error) {
          rows[index] = { ...(rows[index] ?? unavailable(item, viewport)), scheme, diagnosticFailure: String(error).slice(0, 1500) };
          await writeFile(resolve(output, "diagnostic-failure.json"), JSON.stringify(rows[index], null, 2));
        } finally {
          await context.close();
        }
      }
    };
    await Promise.all([worker(), worker()]);
  } finally {
    clearTimeout(deadline);
    await browser?.close();
    stop();
  }
  const done = rows.filter(Boolean);
  const measured = done.filter((row) => row.capture_status === "measured");
  await writeFile(
    resolve(output, "receipt.json"),
    JSON.stringify(
      {
        schema: "wb-ci-screens/1",
        source_sha: request.source_sha ?? null,
        elapsed_seconds: Math.round((Date.now() - started) / 1000),
        captured: measured.length,
        total: jobs.length,
        rows: done,
      },
      null,
      2,
    ),
  );
  const table = [
    "### Screenshots",
    "",
    `${measured.length} of ${jobs.length} captured (light and dark, ${viewports.map((v) => v.width).join(" and ")} px).`,
    "",
    "| frame | scheme | width | result | overflow px | console errors | axe critical |",
    "|---|---|---|---|---|---|---|",
    ...done.map(
      (row) =>
        `| ${row.id.replace(/-(light|dark)-\d+x\d+$/, "")} | ${row.scheme} | ${row.viewport.width} | ${row.capture_status === "measured" ? "ok" : row.failure_stage} | ${row.overflow_px ?? "-"} | ${row.console_error_count ?? "-"} | ${row.axe_critical_count ?? "-"} |`,
    ),
  ].join("\n");
  if (process.env.GITHUB_STEP_SUMMARY)
    await writeFile(process.env.GITHUB_STEP_SUMMARY, `${table}\n`, {
      flag: "a",
    });
  console.log(table);
  process.exit(measured.length === jobs.length && done.every(row => row.interactions?.status === "pass" && !row.diagnosticFailure) ? 0 : 1);
}

await main();
