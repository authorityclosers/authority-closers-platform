// CI-only single-page browser diagnostic. Product UI is unchanged; every API command is mocked.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { chromium } from "playwright";
import { allowedRequest, routeFixtureRequest } from "./sales_xray_visual.mjs";
import { textZoom } from "./wb_matrix_lib.mjs";

const [output, requestPath] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const request = JSON.parse(await readFile(requestPath, "utf8"));
const origin = "http://127.0.0.1:18216";
const fixture = "/review-fixture/ai-providers";
const receipt = {
  schema: "ai-provider-browser-diagnostic/1", source_sha: request.source_sha,
  scope: "Mocked browser commands; no provider/API integration or staging",
  viewport: { width: 360, height: 780 }, status: "running",
  console: [], failedRequests: [], blockedRequests: [], uncaught: [], actions: [],
};
const env = Object.fromEntries(["PATH", "HOME", "TMPDIR", "PLAYWRIGHT_BROWSERS_PATH"].filter(k => process.env[k]).map(k => [k, process.env[k]]));
const server = spawn(process.execPath, [resolve("apps/admin-web/node_modules/next/dist/bin/next"), "dev", "--turbopack", "--hostname", "127.0.0.1", "--port", "18216"], {
  cwd: resolve("apps/admin-web"), detached: true, stdio: "ignore",
  env: { ...env, AC_ADMIN_LOCAL_PREVIEW: "1", NEXT_TELEMETRY_DISABLED: "1" },
});
let browser;
const stop = () => { try { process.kill(-server.pid, "SIGTERM"); } catch {} };
const deadline = setTimeout(() => { stop(); process.exit(1); }, 300000);
try {
  let ready = false;
  for (let i = 0; i < 90 && server.exitCode === null; i++) {
    try { if ((await fetch(origin + fixture, { signal: AbortSignal.timeout(10000) })).status === 200) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.ok(ready);
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: receipt.viewport, isMobile: true, hasTouch: true, reducedMotion: "reduce", serviceWorkers: "block", acceptDownloads: false });
  let failNextTest = true;
  await context.route("**/*", async route => {
    const req = route.request(), url = new URL(req.url());
    const action = url.pathname.match(/^\/v1\/admin\/providers\/control\/(discover|test|save|remove)$/)?.[1];
    if (url.origin === origin && req.method() === "POST" && action) {
      const body = req.postDataJSON();
      if (action !== "remove") assert.equal(body.key, "fictional-browser-only-key");
      if (action === "save") assert.equal(body.receipt, "fictional-browser-receipt");
      receipt.actions.push(action);
      await new Promise(resolve => setTimeout(resolve, 150));
      const failed = action === "test" && failNextTest;
      if (action === "test") failNextTest = false;
      return route.fulfill({ status: failed ? 422 : 200, contentType: "application/json", body: JSON.stringify(failed ? { detail: "Synthetic test refused" } : action === "discover" ? { models: ["fictional-browser-model"] } : action === "test" ? { receipt: "fictional-browser-receipt" } : { ok: true }) });
    }
    if (url.origin === origin && req.method() === "GET" && url.pathname === "/__nextjs_font/geist-latin.woff2" && !url.search) return route.continue();
    if (!allowedRequest(req, origin, new Set([fixture])) && url.pathname !== "/health") receipt.blockedRequests.push({ method: req.method(), path: url.pathname, origin: url.origin });
    return routeFixtureRequest(route, origin, new Set([fixture]));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("console", message => { if (message.type() === "error") receipt.console.push({ text: message.text().slice(0, 500), location: message.location() }); });
  page.on("pageerror", error => receipt.uncaught.push(String(error).slice(0, 500)));
  page.on("requestfailed", req => { const url = new URL(req.url()); receipt.failedRequests.push({ method: req.method(), path: url.pathname, origin: url.origin, rsc: url.searchParams.has("_rsc"), type: req.resourceType(), error: req.failure()?.errorText }); });
  await page.goto(origin + fixture, { waitUntil: "networkidle" });
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.locator("select").first().selectOption("openai_compatible");
  await page.getByLabel("Connection name", { exact: true }).waitFor();
  await page.locator("select").first().selectOption("anthropic");
  await page.getByLabel("Connection name", { exact: true }).waitFor({ state: "hidden" });
  await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important}" });
  await page.waitForTimeout(1000);
  const key = page.getByLabel("API key", { exact: true });
  receipt.beforeFont = await key.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  assert.equal(receipt.beforeFont, 16);
  await page.evaluate(textZoom, 1.3);
  await page.waitForFunction(() => Math.abs(parseFloat(getComputedStyle(document.querySelector('input[type="password"]')).fontSize) - 20.8) < 0.1, null, { timeout: 5000 });
  receipt.afterFont = await key.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  receipt.initialConsole = [...receipt.console];
  assert.equal(receipt.initialConsole.length, 0);
  await page.screenshot({ path: resolve(output, "before-360-130.png"), fullPage: true });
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
  assert.equal(receipt.actions.includes("remove"), false);
  await page.getByRole("button", { name: "Disable", exact: true }).click();
  await page.getByRole("button", { name: "Disable key", exact: true }).click();
  await page.getByText("Key disabled. Routes using it will stop until updated.", { exact: true }).waitFor();
  await page.waitForTimeout(300);
  receipt.interactions = "pass";
  receipt.cancelledFixtureRefreshes = receipt.failedRequests.filter(req => req.origin === origin && req.path === fixture && req.type === "fetch" && req.method === "GET" && req.error === "net::ERR_ABORTED");
  receipt.unexpectedFailedRequests = receipt.failedRequests.filter(req => !receipt.cancelledFixtureRefreshes.includes(req));
  assert.equal(receipt.unexpectedFailedRequests.length, 0);
  assert.equal(receipt.uncaught.length, 0);
  assert.equal(receipt.blockedRequests.length, 0);
  receipt.fontAfterInteractions = await key.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  assert.ok(Math.abs(receipt.fontAfterInteractions - 20.8) < 0.1);
  receipt.overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - innerWidth));
  assert.equal(receipt.overflow, 0);
  await page.screenshot({ path: resolve(output, "after-notice-360-130.png"), fullPage: true });
  await page.getByRole("button", { name: "Dismiss notice", exact: true }).click();
  await page.screenshot({ path: resolve(output, "after-360-130.png"), fullPage: true });
  receipt.status = "pass";
} catch (error) {
  receipt.status = "fail";
  receipt.failure = String(error).slice(0, 1800);
} finally {
  await writeFile(resolve(output, "receipt.json"), JSON.stringify(receipt, null, 2));
  await browser?.close();
  stop();
  clearTimeout(deadline);
}
process.exit(receipt.status === "pass" ? 0 : 1);
