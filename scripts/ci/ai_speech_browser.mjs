// Worker-only hosted proof of the changed speech choices. Every API response is mocked.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { chromium } from "playwright";
import { allowedRequest, routeFixtureRequest } from "./sales_xray_visual.mjs";
import { textZoom } from "./wb_matrix_lib.mjs";

assert.equal(process.env.CI, "true", "Hosted execution only");
const [output, requestPath] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const request = JSON.parse(await readFile(requestPath, "utf8"));
const origin = "http://127.0.0.1:18216";
const fixture = "/review-fixture/ai-providers";
const receipt = { source_sha: request.source_sha, scope: "Speech browser controls with mocked API; no provider/staging proof", status: "running", actions: [], frames: [], fontProbes: [], console: [], failed: [], blocked: [], uncaught: [] };
const env = Object.fromEntries(["PATH", "HOME", "TMPDIR", "PLAYWRIGHT_BROWSERS_PATH"].filter(k => process.env[k]).map(k => [k, process.env[k]]));
const server = spawn(process.execPath, [resolve("apps/admin-web/node_modules/next/dist/bin/next"), "dev", "--turbopack", "--hostname", "127.0.0.1", "--port", "18216"], { cwd: resolve("apps/admin-web"), detached: true, stdio: "ignore", env: { ...env, AC_ADMIN_LOCAL_PREVIEW: "1", NEXT_TELEMETRY_DISABLED: "1" } });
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
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce", serviceWorkers: "block", acceptDownloads: false });
  await context.route("**/*", async route => {
    const req = route.request(), url = new URL(req.url());
    const action = url.pathname.match(/^\/v1\/admin\/providers\/control\/(test|save)$/)?.[1];
    if (url.origin === origin && req.method() === "POST" && action) {
      const body = req.postDataJSON();
      assert.ok(["deepgram", "elevenlabs"].includes(body.kind));
      assert.equal(body.provider, body.kind);
      assert.equal(body.key, "fictional-speech-browser-key");
      assert.equal(body.model, body.kind === "deepgram" ? "nova-3" : "scribe_v2");
      if (action === "save") assert.equal(body.receipt, "speech-proof");
      receipt.actions.push({ action, kind: body.kind, model: body.model });
      await new Promise(resolve => setTimeout(resolve, 100));
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(action === "test" ? { receipt: "speech-proof" } : { ok: true }) });
    }
    if (url.origin === origin && req.method() === "GET" && url.pathname === "/__nextjs_font/geist-latin.woff2" && !url.search) return route.continue();
    if (!allowedRequest(req, origin, new Set([fixture]))) receipt.blocked.push({ method: req.method(), path: url.pathname, origin: url.origin });
    return routeFixtureRequest(route, origin, new Set([fixture]));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("console", m => { if (m.type() === "error") receipt.console.push(m.text().slice(0, 500)); });
  page.on("pageerror", e => receipt.uncaught.push(String(e).slice(0, 500)));
  page.on("requestfailed", req => { const u = new URL(req.url()); receipt.failed.push({ path: u.pathname, type: req.resourceType(), error: req.failure()?.errorText }); });
  await page.goto(origin + fixture, { waitUntil: "networkidle" });
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important}" });
  const key = page.getByLabel("API key", { exact: true });
  const model = page.getByLabel("Model", { exact: true });
  const test = page.getByRole("button", { name: "Test connection", exact: true });
  const save = page.getByRole("button", { name: "Save key", exact: true });
  for (const kind of ["deepgram", "elevenlabs"]) {
    await page.locator("select").first().selectOption(kind);
    assert.equal(await model.inputValue(), kind === "deepgram" ? "nova-3" : "scribe_v2");
    assert.equal(await key.inputValue(), "");
    assert.ok(await save.isDisabled());
    for (const [width, height, theme] of [[390, 844, "light"], [390, 844, "dark"], [360, 780, "light"], [1440, 900, "light"]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(theme => document.documentElement.setAttribute("data-theme", theme), theme);
      await page.waitForTimeout(150);
      const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - innerWidth));
      assert.equal(overflow, 0);
      const name = `${kind}-${width}-${theme}.png`;
      await page.screenshot({ path: resolve(output, name), fullPage: true });
      receipt.frames.push({ name, width, height, theme, overflow });
    }
    await page.setViewportSize({ width: 360, height: 780 });
    await page.evaluate(async () => { await document.fonts.ready; if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
    const beforeFont = await key.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    await page.evaluate(textZoom, 1.3);
    await page.waitForTimeout(200);
    const font = await key.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    receipt.fontProbes.push({ kind, beforeFont, font });
    assert.ok(Math.abs(font - 20.8) < 0.1);
    await key.fill("fictional-speech-browser-key");
    await test.click();
    await page.getByText("Connection works. Save this key within five minutes.", { exact: true }).waitFor();
    assert.ok(await save.isEnabled());
    await save.click();
    await page.getByText("Key saved. Only its last four characters are kept on this page.", { exact: true }).waitFor();
    assert.equal(await key.inputValue(), "");
    assert.ok(await save.isDisabled());
    assert.equal((await page.locator("body").innerText()).includes("fictional-speech-browser-key"), false);
    await page.getByRole("button", { name: "Dismiss notice", exact: true }).click();
    const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - innerWidth));
    assert.equal(overflow, 0);
    const name = `${kind}-360-130-after.png`;
    await page.screenshot({ path: resolve(output, name), fullPage: true });
    receipt.frames.push({ name, width: 360, font, overflow });
    // Return to 100% before recording the second provider's standard-size set.
    await page.reload({ waitUntil: "networkidle" });
  }
  receipt.expectedAbortedRefreshes = receipt.failed.filter(r => r.path === fixture && r.type === "fetch" && r.error === "net::ERR_ABORTED");
  assert.equal(receipt.failed.length - receipt.expectedAbortedRefreshes.length, 0);
  assert.equal(receipt.console.length, 0);
  assert.equal(receipt.blocked.length, 0);
  assert.equal(receipt.uncaught.length, 0);
  receipt.status = "pass";
} catch (error) {
  receipt.status = "fail";
  receipt.failure = String(error).slice(0, 1800);
} finally {
  await writeFile(resolve(output, "receipt.json"), JSON.stringify(receipt, null, 2));
  await browser?.close(); stop(); clearTimeout(deadline);
}
process.exit(receipt.status === "pass" ? 0 : 1);
