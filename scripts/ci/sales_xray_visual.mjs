import { createRequire } from "node:module";
import { readFile, writeFile, mkdir, rename, access } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createConnection } from "node:net";
import { get as httpGet } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import {
  EMPTY_FIELDS,
  runPhoneChecks,
  runTextScale,
} from "./sales_xray_dom_checks.mjs";

// The two desktop and phone sizes of the first renders, then the phone sizes the framework scores (v3.1,
// section 5): 360 light and 393 dark, as a touch phone, with the DOM checks and the text scale 2.0 pass.
// Then the desktop switch sizes (desktop_calm, BUILD-PLAN S0): 1280, 1093 (1366 at 125%) and the
// 768 tablet of the phone zero set.
export const viewports = [
  { width: 390, height: 844 },
  { width: 360, height: 780, scheme: "light", touch: true },
  { width: 393, height: 851, scheme: "dark", touch: true },
  { width: 1280, height: 800 },
  { width: 1093, height: 614 },
  { width: 768, height: 1024 },
];
// Every frame renders the first four; only the desktop switch frames render all seven, so the
// older frames keep their run time and their baselines.
export const baseViewports = viewports.slice(0, 4);
export const viewportsFor = (item) => item.viewports ?? baseViewports;
export const sizeOf = ({ width, height }) => ({ width, height });
const shell = "/review-fixture/shell";
const frame = (id, route, ready, group, tab, extra = {}) => ({
  id,
  route,
  ready,
  group,
  tab,
  ...extra,
});
// The desktop switch frames: existing fictional screens, each with the switch off (ui=classic)
// and on (ui=calm). The pass rule (BUILD-PLAN §2.2): phone frames changed 0, classic desktop
// changed 0, calm frames only planned.
export const desktopFixtures = [
  "home",
  "leads",
  "hub",
  "settings",
  "calls",
  "billing-journey",
];
const desktopReady = "#main-content, main, h1, h2";
export const frames = [
  frame("shell", shell, "[data-full-shell-fixture]", "shell"),
  ...[
    "Moments",
    "Prospect",
    "Next-call plan",
    "Sales skills",
    "Call signals",
    "Transcript",
    "Raw data",
  ].map((tab) =>
    frame(
      `report-${tab.toLowerCase().replaceAll(" ", "-")}`,
      shell,
      "[data-full-shell-fixture]",
      "report",
      tab,
    ),
  ),
  frame(
    "report-overview",
    "/review-fixture/report",
    "[data-synthetic-report]",
    "report",
  ),
  frame("document", "/review-fixture/document", "main h1", "report"),
  frame("plans", "/review-fixture/plans", "main", "plans"),
  frame("billing", "/review-fixture/plans?view=billing", "main", "plans"),
  ...[
    "auth.email",
    "auth.code",
    "auth.error",
    "upload.selected",
    "processing.report",
    "processing.failed",
  ].map((id) =>
    frame(
      id.replaceAll(".", "-"),
      `/?new=1&sx-fixture=${id}`,
      "[data-fixture]",
      "acquisition",
    ),
  ),
  ...desktopFixtures.flatMap((name) =>
    ["classic", "calm"].map((ui) =>
      frame(
        `desk-${name}-${ui}`,
        `/review-fixture/${name}?ui=${ui}`,
        desktopReady,
        "desktop",
        undefined,
        { ui, viewports },
      ),
    ),
  ),
];

/** Every (frame, viewport) pair to capture, frame by frame. */
export const capturePlan = (selected) =>
  selected.flatMap((item) =>
    viewportsFor(item).map((viewport) => ({ item, viewport })),
  );

/**
 * The renderer's own deadline: the 270 s it always had, or about 6 s per
 * round of parallel captures plus a minute of start-up when more frames run
 * (the desktop switch frames), capped at 15 min.
 */
export const renderDeadline = (count, concurrency) =>
  Math.min(
    900000,
    Math.max(270000, 60000 + Math.ceil(count / concurrency) * 6000),
  );

// PHONE REPORT GATE (sx-ship): call-report screens only, full page, phone sizes.
export const GATE_FRAMES = [
  frame("gate-shell-reading", "/review-fixture/shell?call=00000000-0000-4000-8000-000000000002&view=reading", "[data-full-shell-fixture]", "report"),
  frame("gate-shell-document", "/review-fixture/shell?call=00000000-0000-4000-8000-000000000002&view=document", "[data-full-shell-fixture]", "report"),
  frame("gate-shell-tabs-overview", "/review-fixture/shell?call=00000000-0000-4000-8000-000000000002&view=tabs&section=overview", "[data-full-shell-fixture]", "report"),
  frame("gate-shell-tabs-moments", "/review-fixture/shell?call=00000000-0000-4000-8000-000000000002&view=tabs&section=moments", "[data-full-shell-fixture]", "report"),
  frame("gate-shell-tabs-transcript", "/review-fixture/shell?call=00000000-0000-4000-8000-000000000002&view=tabs&section=transcript", "[data-full-shell-fixture]", "report"),
  frame("gate-shell-tabs-analysis", "/review-fixture/shell?call=00000000-0000-4000-8000-000000000002&view=tabs&section=analysis", "[data-full-shell-fixture]", "report"),
  frame("gate-shell-tabs-coaching", "/review-fixture/shell?call=00000000-0000-4000-8000-000000000002&view=tabs&section=coaching", "[data-full-shell-fixture]", "report"),
  frame("gate-report", "/review-fixture/report", "main", "report"),
  frame("gate-report-coaching", "/review-fixture/report/coaching", "main", "report"),
  frame("gate-report-legacy", "/review-fixture/report/legacy", "main", "report"),
  frame("gate-report-outcomes", "/review-fixture/report/outcomes", "main", "report"),
  frame("gate-report-pillars", "/review-fixture/report/pillars", "main", "report"),
  frame("gate-report-real-format", "/review-fixture/report/real-format", "main", "report"),
  frame("gate-report-story", "/review-fixture/report/story", "main", "report"),
  frame("gate-report-visuals", "/review-fixture/report/visuals", "main", "report"),
  frame("gate-report-review", "/review-fixture/report-review", "body", "report"),
  frame("gate-document", "/review-fixture/document", "main", "report"),
  frame("gate-call-facts", "/review-fixture/call-facts", "main", "report"),
  frame("gate-call-ai", "/review-fixture/call-ai", "body", "report"),
];

// Broad component changes select every existing fictional frame. Route-specific
// changes select their family. The shell always runs, including backend-only PRs.
export function selectFrames(paths, all = false) {
  return GATE_FRAMES;
  if (all) return frames;
  const groups = new Set(["shell"]);
  for (const path of paths) {
    if (path.startsWith("packages/typescript/ui/")) return frames;
    if (!path.startsWith("apps/sales-xray-web/")) continue;
    if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(path)) continue;
    if (
      /\/((review-fixture\/)?plans|billing|account\/billing)(\/|\.)/.test(path)
    )
      groups.add("plans");
    else if (
      /report|transcript|prospect|coaching|dipak|call-(map|signals)|key-facts|overview|next-call|sales-skills/.test(
        path,
      )
    )
      groups.add("report");
    else if (
      /auth|login|profile|upload|processing|new-analysis|analysis\/new/.test(
        path,
      )
    )
      groups.add("acquisition");
    else return frames;
  }
  return frames.filter((item) => groups.has(item.group));
}

export function allowedRequest(request, origin, routes) {
  const url = new URL(request.url());
  const params = new URLSearchParams(url.search);
  params.delete("_rsc");
  const query = params.toString();
  const normalized = url.pathname + (query ? `?${query}` : "");
  const shellNavigation =
    routes.has(shell) &&
    url.pathname === shell &&
    [...params.keys()].every(
      (key) =>
        ["call", "view", "section"].includes(key) &&
        params.getAll(key).length === 1,
    ) &&
    (!params.has("call") ||
      params.get("call") === "00000000-0000-4000-8000-000000000002") &&
    (!params.has("view") ||
      ["reading", "tabs", "document"].includes(params.get("view"))) &&
    (!params.has("section") ||
      ["overview", "moments", "transcript", "analysis", "coaching"].includes(
        params.get("section"),
      ));
  return (
    url.origin === origin &&
    request.method() === "GET" &&
    (url.pathname.startsWith("/_next/static/") ||
      routes.has(normalized) ||
      shellNavigation ||
      /^\/(brand|brands|fonts|lightbox|experience-kit|media)\//.test(
        url.pathname,
      ) ||
      url.pathname === "/favicon.ico")
  );
}

/** A dropped connection worth another try: the dev server reset it, often mid-compile. A timeout is not. */
export function transientNetworkError(error) {
  return /\b(ECONNRESET|ETIMEDOUT)\b|socket hang up/i.test(
    String(error?.message ?? error),
  );
}

/**
 * route.fetch, tried up to twice more after a transient network error (0.5 s,
 * then 1.5 s apart), each retry logged. A run on a commit with no UI change
 * failed on one `read ECONNRESET` (27 Oct 2026).
 */
export async function fetchWithRetry(
  route,
  options,
  {
    tries = 3,
    pause = (ms) => new Promise((done) => setTimeout(done, ms)),
    log = (line) => console.warn(line),
  } = {},
) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await route.fetch(options);
    } catch (error) {
      if (attempt >= tries || !transientNetworkError(error)) throw error;
      const delay = 500 * 3 ** (attempt - 1);
      const request = route.request();
      log(
        `sales_xray_visual: ${request.method()} ${new URL(request.url()).pathname} failed ` +
          `(${String(error?.message ?? error).slice(0, 80)}); retry ${attempt} of ${tries - 1} in ${delay} ms`,
      );
      await pause(delay);
    }
  }
}

export async function routeFixtureRequest(route, origin, routes) {
  const request = route.request();
  const url = new URL(request.url());
  // Existing acquisition fixtures require the read-only review capability.
  // Supply only that fixed fictional flag; no health/API request reaches Next.
  if (
    url.origin === origin &&
    url.pathname === "/health" &&
    !url.search &&
    request.method() === "GET"
  ) {
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: '{"analysis_read_only":true}',
    });
  }
  if (!allowedRequest(request, origin, routes)) return route.abort();
  if (route.request().resourceType() !== "document") return route.continue();
  // Native HMR is required for Turbopack hydration. CSP blocks external sockets,
  // frames and workers without replacing the browser WebSocket constructor.
  const local = new URL(origin);
  const response = await fetchWithRetry(route, {
    maxRedirects: 0,
    timeout: 35000,
  });
  await route.fulfill({
    response,
    headers: {
      ...response.headers(),
      "content-security-policy": `connect-src ${origin} ws://${local.host}/_next/hmr; worker-src 'none'; frame-src 'none'`,
    },
  });
}

export function unavailable(item, viewport) {
  return {
    id: `${item.id}-${viewport.width}x${viewport.height}`,
    route: item.route,
    state: item.tab ?? item.id,
    viewport: sizeOf(viewport),
    scheme: viewport.scheme ?? "light",
    ui: item.ui ?? null,
    screenshot: null,
    capture_status: "unavailable",
    overflow_count: null,
    overflow_px: null,
    console_error_count: null,
    uncaught_exception_count: null,
    axe_critical_count: null,
    axe_incomplete_count: null,
    failure_stage: "not_started",
    ...EMPTY_FIELDS,
  };
}

export async function waitForFixtureServer(url, alive = () => true) {
  const parsed = new URL(url);
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.pathname !== "/review-fixture/shell"
  )
    throw new Error();
  const readyDeadline = Date.now() + 15000;
  while (true) {
    try {
      await new Promise((done, reject) => {
        const request = httpGet(parsed, { timeout: 60000 }, (response) => {
          response.on("error", () => {});
          response.resume();
          if (response.statusCode === 200) done();
          else reject(new Error());
        });
        request.once("error", reject);
        request.once("timeout", () => request.destroy(new Error()));
      });
      return;
    } catch (error) {
      if (
        error?.code !== "ECONNREFUSED" ||
        Date.now() >= readyDeadline ||
        !alive()
      )
        throw error;
      await new Promise((done) => setTimeout(done, 250));
    }
  }
}

export async function capture(
  page,
  item,
  viewport,
  output,
  axePath,
  origin = "http://127.0.0.1:18216",
) {
  const row = unavailable(item, viewport);
  let consoleErrors = 0;
  let uncaught = 0;
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors++;
  });
  page.on("pageerror", () => {
    uncaught++;
  });
  try {
    row.failure_stage = "navigation";
    await page.clock.setFixedTime(new Date("2026-10-03T12:00:00Z"));
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) return row;
    const response = await page.goto(`${origin}${item.route}`, {
      waitUntil: "networkidle",
      timeout: 35000,
    });
    if (!response?.ok()) {
      row.failure_stage = `http_${response?.status() ?? "unavailable"}`;
      return row;
    }
    row.failure_stage = "fixture_ready";
    await page.locator(item.ready).first().waitFor({ timeout: 8000 });
    await page.addStyleTag({
      content:
        "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}audio{visibility:hidden!important}",
    });
    await page.waitForTimeout(1500);
    if (item.tab) {
      row.failure_stage = "section_selection";
      await page
        .getByRole("button", { name: "Tabbed view", exact: true })
        .click({ timeout: 5000 });
      await page
        .getByRole("tab", { name: item.tab, exact: true })
        .click({ timeout: 5000 });
    }
    row.failure_stage = "fonts_and_images";
    await page.evaluate(async () => {
      await Promise.race([
        Promise.all([
          document.fonts.ready,
          ...[...document.images].map((image) =>
            image.decode().catch(() => {}),
          ),
        ]),
        new Promise((_, reject) => setTimeout(() => reject(new Error()), 8000)),
      ]);
    });
    const overflow = await page.evaluate(() => {
      const width = document.documentElement.clientWidth;
      const visible = [...document.querySelectorAll("body *")].filter(
        (element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          // Children inside intentionally clipped/scrollable panels do not cause
          // page overflow. document.scrollWidth remains the primary measurement.
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            style.visibility !== "hidden" &&
            (rect.right > width + 1 || rect.left < -1)
          );
        },
      );
      const px = Math.max(
        0,
        document.documentElement.scrollWidth - width,
        document.body.scrollWidth - width,
      );
      return { px, count: px > 1 ? visible.length : 0 };
    });
    row.overflow_count = overflow.count;
    row.overflow_px = overflow.px;
    try {
      await page.addScriptTag({ path: axePath });
      const result = await page.evaluate(async () => {
        const results = await Promise.race([
          window.axe.run(document, {
            resultTypes: ["violations", "incomplete"],
          }),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error()), 8000),
          ),
        ]);
        return {
          critical: results.violations.filter((v) => v.impact === "critical")
            .length,
          incomplete: results.incomplete.length,
        };
      });
      row.axe_critical_count = result.critical;
      row.axe_incomplete_count = result.incomplete;
    } catch {
      /* Failed measurements remain null. Never save axe DOM excerpts. */
    }
    // Report-only checks on the phone renders: the robot's design rules, targets, hero contrast, raw values.
    if (viewport.touch) await runPhoneChecks(page, row);
    row.failure_stage = "capture_settle";
    await page.evaluate(async () => {
      await Promise.race([
        (async () => {
          await document.fonts.ready;
          await new Promise((ready) =>
            requestAnimationFrame(() => requestAnimationFrame(ready)),
          );
        })(),
        new Promise((_, reject) => setTimeout(() => reject(new Error()), 8000)),
      ]);
    });
    row.failure_stage = "screenshot";
    await page.screenshot({
      fullPage: true,
      path: resolve(output, `${row.id}.png`),
      animations: "disabled",
      caret: "hide",
      timeout: 8000,
    });
    row.screenshot = `${row.id}.png`;
    // Changes the page (every text twice its size), so it runs after the screenshot.
    if (viewport.touch) await runTextScale(page, row);
    row.capture_status = "measured";
    row.console_error_count = consoleErrors;
    row.uncaught_exception_count = uncaught;
    row.failure_stage = null;
  } catch {
    /* Save only availability, never exception content or request URLs. */
  }
  return row;
}

async function main() {
  const [output, selectionPath] = process.argv.slice(2);
  await mkdir(output, { recursive: true });
  const selection = JSON.parse(await readFile(selectionPath, "utf8"));
  const selected = selectFrames(selection.paths, selection.all);
  const plan = capturePlan(selected);
  const rows = plan.map(({ item, viewport }) => unavailable(item, viewport));
  // Parallel captures stay on the hosted Actions runner. Local use remains
  // one context at a time because this VPS also serves production.
  const concurrency = process.env.GITHUB_ACTIONS === "true" ? 2 : 1;
  const receipt = {
    schema: "ac-sales-xray-visual/1",
    advisory: true,
    source_sha: selection.source_sha,
    run_id: selection.run_id,
    rows,
    elapsed_seconds: null,
    renderer_status: "unavailable",
    setup_stage: "dependencies",
    started_at: new Date().toISOString(),
  };
  const started = Date.now();
  // Persist unavailable rows before launching: dependency/server/deadline failures
  // still yield a truthful advisory receipt.
  let saving = Promise.resolve();
  const save = () => {
    const data = JSON.stringify(receipt, null, 2);
    saving = saving.then(async () => {
      await writeFile(resolve(output, "receipt.pending"), data);
      await rename(
        resolve(output, "receipt.pending"),
        resolve(output, "receipt.json"),
      );
    });
    return saving;
  };
  await save();
  let server;
  let browser;
  const deadline = setTimeout(
    () => process.emit("SIGTERM"),
    renderDeadline(rows.length, concurrency),
  );
  const stop = async () => {
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {}
      if (server.exitCode === null)
        await new Promise((done) => {
          const timer = setTimeout(() => {
            try {
              process.kill(-server.pid, "SIGKILL");
            } catch {}
            done();
          }, 3000);
          server.once("exit", () => {
            clearTimeout(timer);
            done();
          });
        });
    }
  };
  process.once("SIGTERM", async () => {
    receipt.renderer_status = "partial";
    receipt.elapsed_seconds = Math.round((Date.now() - started) / 1000);
    await save();
    await browser?.close();
    await stop();
    process.exit(0);
  });
  try {
    const require = createRequire(import.meta.url);
    if (require("playwright/package.json").version !== "1.58.2")
      throw new Error();
    const nextRequire = createRequire(
      require.resolve("eslint-config-next", {
        paths: [resolve("apps/sales-xray-web")],
      }),
    );
    const axeRequire = createRequire(
      nextRequire.resolve("eslint-plugin-jsx-a11y"),
    );
    const axePath = axeRequire.resolve("axe-core");
    receipt.axe_version = axeRequire("axe-core/package.json").version;
    receipt.playwright_version = "1.58.2";
    receipt.setup_stage = "env_file_check";
    for (const name of [
      ".env",
      ".env.local",
      ".env.development",
      ".env.development.local",
    ]) {
      try {
        await access(resolve("apps/sales-xray-web", name));
        throw new Error("env_file_present");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    receipt.setup_stage = "port_check";
    const occupied = await new Promise((done) => {
      const socket = createConnection({ host: "127.0.0.1", port: 18216 });
      socket.once("connect", () => {
        socket.destroy();
        done(true);
      });
      socket.once("error", () => {
        socket.destroy();
        done(false);
      });
      socket.setTimeout(1000, () => {
        socket.destroy();
        done(true);
      });
    });
    if (occupied) {
      receipt.setup_stage = "port_occupied";
      throw new Error();
    }
    // No credentials inherited by the app process, and no configured API origin.
    const env = Object.fromEntries(
      ["PATH", "HOME", "TMPDIR", "PLAYWRIGHT_BROWSERS_PATH"]
        .filter((key) => process.env[key])
        .map((key) => [key, process.env[key]]),
    );
    receipt.setup_stage = "server_start";
    server = spawn(
      process.execPath,
      [
        resolve("apps/sales-xray-web/node_modules/next/dist/bin/next"),
        "dev",
        "--turbopack",
        "--hostname",
        "127.0.0.1",
        "--port",
        "18216",
      ],
      {
        cwd: resolve("apps/sales-xray-web"),
        detached: true,
        stdio: "ignore",
        env: {
          ...env,
          AC_SALES_XRAY_REVIEW: "1",
          NEXT_TELEMETRY_DISABLED: "1",
          NODE_OPTIONS: "--max-old-space-size=1024",
          UV_THREADPOOL_SIZE: "2",
        },
      },
    );
    // Avoid accepting an unrelated listener on the test port.
    server.on("error", () => {
      void stop();
    });
    await new Promise((resolveReady) => setTimeout(resolveReady, 1500));
    if (server.exitCode !== null) throw new Error();
    // Compile the common shell once before timed browser captures. No API is
    // configured and this is the same fictional route used in every selection.
    receipt.setup_stage = "server_warmup";
    await waitForFixtureServer(
      "http://127.0.0.1:18216/review-fixture/shell",
      () => server.exitCode === null,
    );
    receipt.setup_stage = "browser_launch";
    browser = await chromium.launch({
      args: [
        "--disable-lcd-text",
        "--font-render-hinting=none",
        "--force-color-profile=srgb",
        "--disable-gpu",
        "--disable-gpu-rasterization",
        "--disable-skia-runtime-opts",
        "--disable-threaded-compositing",
      ],
    });
    receipt.browser_version = browser.version();
    receipt.setup_stage = "capturing";
    const routes = new Set(selected.map((item) => item.route));
    receipt.capture_concurrency = concurrency;
    for (
      let startIndex = 0;
      startIndex < rows.length;
      startIndex += concurrency
    ) {
      await Promise.all(
        Array.from(
          { length: Math.min(concurrency, rows.length - startIndex) },
          (_, offset) => startIndex + offset,
        ).map(async (index) => {
          const { item, viewport } = plan[index];
          const context = await browser.newContext({
            viewport: sizeOf(viewport),
            deviceScaleFactor: 1,
            locale: "en-GB",
            timezoneId: "UTC",
            colorScheme: viewport.scheme ?? "light",
            hasTouch: Boolean(viewport.touch),
            isMobile: Boolean(viewport.touch),
            reducedMotion: "reduce",
            serviceWorkers: "block",
            acceptDownloads: false,
          });
          try {
            // The app is dark by its own key, not by the browser setting.
            if (viewport.scheme === "dark")
              await context.addInitScript(() => {
                try {
                  localStorage.setItem("sales-xray:theme", "dark");
                } catch {}
              });
            await context.route("**/*", (route) =>
              routeFixtureRequest(route, "http://127.0.0.1:18216", routes),
            );
            const page = await context.newPage();
            page.setDefaultTimeout(8000);
            rows[index] = await capture(page, item, viewport, output, axePath);
          } finally {
            await context.close();
          }
        }),
      );
      receipt.elapsed_seconds = Math.round((Date.now() - started) / 1000);
      await save();
    }
    receipt.renderer_status = rows.every(
      (row) => row.capture_status === "measured",
    )
      ? "measured"
      : "partial";
  } catch (error) {
    receipt.setup_failure_class = [
      "Error",
      "TypeError",
      "TimeoutError",
      "AbortError",
    ].includes(error?.name)
      ? error.name
      : "unavailable";
    receipt.setup_failure_code = [
      "ECONNREFUSED",
      "ECONNRESET",
      "UND_ERR_SOCKET",
      "ETIMEDOUT",
    ].includes(error?.cause?.code)
      ? error.cause.code
      : null;
    receipt.renderer_status = "unavailable";
  } finally {
    receipt.elapsed_seconds = Math.round((Date.now() - started) / 1000);
    clearTimeout(deadline);
    await browser?.close();
    await stop();
    await save();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main();
