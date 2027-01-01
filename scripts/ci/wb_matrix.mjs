// The visual test matrix on a GitHub-hosted runner (`wb-ci --matrix [screen|route ...]`; owner via the orchestrator,
// 25 Oct 2026). Review fixtures (fictional data, no API origin, no credentials) at 7 phone and tablet sizes, font
// scale 85/100/115/130% and light and dark, measured in the page (wb_matrix_lib.mjs). The output is one small folder:
// report.md (also the step summary), matrix.json (every state's numbers) and one JPEG contact sheet per screen.
//
//   node scripts/ci/wb_matrix.mjs <output-dir> [.wb-ci/request.json]
//
// The bug radar (wb_radar.mjs) reuses the fixture server, the same-origin guard and the taps from here.
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { waitForFixtureServer } from "./sales_xray_visual.mjs";
import {
  DESKTOP_SIZES,
  SIZES,
  statesFor,
  measure,
  onSheet,
  pickScreens,
  report,
  states,
  tagOf,
  textZoom,
  viewportOf,
  zoomOf,
} from "./wb_matrix_lib.mjs";

export const origin = "http://127.0.0.1:18216";
const WORKERS = 3;

/** Same-origin reads only; nothing leaves the runner. The acquisition fixtures read one fixed review flag. */
export async function local(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin !== origin || request.method() !== "GET") return route.abort();
  if (url.pathname === "/health" && !url.search)
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: '{"analysis_read_only":true}',
    });
  return route.continue();
}

/** Let the app frame's inner scroller run to its full height, for one whole-page shot. */
export function unclip() {
  let tallest = null;
  for (const el of document.querySelectorAll("body *")) {
    const style = getComputedStyle(el);
    if (!/(auto|scroll)/.test(style.overflowY)) continue;
    const extra = el.scrollHeight - el.clientHeight;
    if (extra > 10 && (!tallest || extra > tallest.extra))
      tallest = { el, extra };
  }
  if (!tallest) return;
  for (
    let el = tallest.el;
    el && el !== document.documentElement;
    el = el.parentElement
  ) {
    el.style.setProperty("height", "auto", "important");
    el.style.setProperty("max-height", "none", "important");
    el.style.setProperty("overflow", "visible", "important");
  }
  for (const el of [document.documentElement, document.body]) {
    el.style.setProperty("height", "auto", "important");
    el.style.setProperty("overflow", "visible", "important");
  }
}

export async function step(page, item) {
  if (item.click) {
    const target = page.locator(item.click).first();
    if (item.optional && !(await target.count())) return;
    await target.click({ timeout: 10000 });
  }
  if (item.wait) await page.waitForSelector(item.wait, { timeout: 20000 });
  await page.waitForTimeout(250);
}

async function sheet(browser, output, key, shots) {
  const columns = [
    ["100% light", (s) => s.scale === 1 && s.theme === "light"],
    ["130% app", (s) => s.scale === 1.3 && s.mode === "app"],
    ["130% text", (s) => s.scale === 1.3 && s.mode === "text"],
    ["100% dark", (s) => s.scale === 1 && s.theme === "dark"],
  ];
  const cells = [];
  for (const size of [...SIZES, ...DESKTOP_SIZES]) {
    // Computer rows only for the screens that measured them.
    if (!shots.some((item) => item.state.label === size.label)) continue;
    for (const [label, test] of columns) {
      const shot = shots.find(
        (item) => item.state.label === size.label && test(item.state),
      );
      const data = shot ? (await readFile(shot.path)).toString("base64") : null;
      cells.push(
        `<figure>${data ? `<img src="data:image/jpeg;base64,${data}">` : "<div class=none>failed</div>"}` +
          `<figcaption>${size.label} · ${label}</figcaption></figure>`,
      );
    }
  }
  const page = await browser.newPage({
    viewport: { width: 4 * 200 + 40, height: 600 },
  });
  await page.setContent(
    `<style>body{margin:16px;font:12px system-ui;background:#fff;color:#111}h1{font-size:16px;margin:0 0 12px}` +
      `main{display:grid;grid-template-columns:repeat(4,192px);gap:8px}figure{margin:0}` +
      `img{display:block;width:192px;border:1px solid #ccc}.none{height:120px;border:1px dashed #c00}` +
      `figcaption{padding:2px 0 6px;color:#555}</style><h1>${key}</h1><main>${cells.join("")}</main>`,
  );
  await page.screenshot({
    path: resolve(output, `sheet-${key}.jpg`),
    type: "jpeg",
    quality: 70,
    fullPage: true,
  });
  await page.close();
}

/** The review fixtures' dev server on the runner (fictional data, no API origin, no credentials). */
export async function fixtureServer() {
  const env = Object.fromEntries(
    ["PATH", "HOME", "TMPDIR", "PLAYWRIGHT_BROWSERS_PATH"]
      .filter((key) => process.env[key])
      .map((key) => [key, process.env[key]]),
  );
  const server = spawn(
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
      env: { ...env, AC_SALES_XRAY_REVIEW: "1", NEXT_TELEMETRY_DISABLED: "1" },
    },
  );
  const stop = () => {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {}
  };
  try {
    await waitForFixtureServer(
      `${origin}/review-fixture/shell`,
      () => server.exitCode === null,
    );
  } catch (error) {
    stop();
    throw error;
  }
  return { stop };
}

// SX supplemental layout measurements only. Readiness via visible fixture content and fonts.
// Record networkidle independently. This is not the unmodified matrix or the host release gate.
async function main() {
  const [output, requestPath = ".wb-ci/request.json"] = process.argv.slice(2);
  const shotsDir = resolve(output, "shots");
  await mkdir(shotsDir, { recursive: true });
  let request = {};
  try {
    request = JSON.parse(await readFile(requestPath, "utf8"));
  } catch {}
  const screens = pickScreens(request.routes ?? []);
  const combinations = screens.flatMap(([key, screen]) =>
    statesFor(screen).map((state) => ({ key, screen, state })),
  );
  // Separate stability probe. Repeat just the six previously differing states with fresh contexts.
  const differing = new Set(["review-fixture-report-story-example-api-clean-1 360x640 100% app light", "review-fixture-report-story-example-api-clean-1 390x844 100% app light", "review-fixture-report-story-example-api-clean-1 390x844 100% app dark", "review-fixture-report-story-example-api-clean-1 430x932 100% app dark", "review-fixture-report-story-example-api-clean-1 768x1024 100% app dark", "review-fixture-report-story-example-api-clean-1 768x1024 115% app light"]);
  const selected = combinations.filter(({ key, state }) => differing.has(tagOf(key, state)));
  if(selected.length !== 6) throw Error("Expected six differing report states");
  const jobs = [1,2,3].flatMap(attempt => selected.map(job => ({ ...job, attempt })));
  let stop = () => {};
  const started = Date.now();
  const deadline = setTimeout(
    () => {
      stop();
      process.exit(1);
    },
    25 * 60 * 1000,
  );
  const rows = [];
  const shots = [];
  let browser;
  try {
    ({ stop } = await fixtureServer());
    browser = await chromium.launch();
    // Compile each route once, so the first measured state isn't the compile.
    console.log("Diagnostic matrix, screens", screens.length, "states", jobs.length);
    const warm = await browser.newPage();
    await warm.route("**/*", local);
    for (const [, screen] of screens)
      await warm
        .goto(origin + screen.path, {
          waitUntil: "load",
          timeout: 180000,
        })
        .catch(() => undefined);
    await warm.close();
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const { key, screen, state, attempt } = jobs[next++];
        const tag = tagOf(key, state);
        const zoom = zoomOf(state);
        const context = await browser.newContext({
          viewport: viewportOf(state),
          deviceScaleFactor: zoom,
          colorScheme: state.theme,
          isMobile: state.width < 768,
          hasTouch: !state.desktop,
          locale: "en-GB",
          reducedMotion: "reduce",
          serviceWorkers: "block",
          acceptDownloads: false,
        });
        const errors = [];
        try {
          // The app's own theme choice, as a person would pick it in Settings.
          await context.addInitScript((theme) => {
            try {
              window.localStorage.setItem("sales-xray:theme", theme);
            } catch {
              /* storage blocked: the page stays on its default */
            }
          }, state.theme);
          await context.route("**/*", local);
          const page = await context.newPage();
          page.on("console", (message) => {
            if (message.type() === "error")
              errors.push(message.text().slice(0, 160));
          });
          await page.clock.setFixedTime(new Date("2026-10-03T12:00:00Z"));
          const response = await page.goto(origin + screen.path, {
            waitUntil: "load",
            timeout: 90000,
          });
          if (!response?.ok()) throw Error("Fixture failed " + response?.status());
          const marker = {
            home: /connected|call now|next action|needs you now|done today/i,
            "sign-in": screen.path.includes("places-many") ? /where do you|neelmoti/i : /use another account/i,
            "product-use": /asha fictional|ravi sample/i,
            money: /joshi dairy/i,
            commission: /who earns|what did these cost/i,
            products: /the quiet habit/i,
            map: /maharashtra|open leads in/i,
            story: /overview|detailed call analysis|final call outcome/i,
          }[screen.path.split("?")[0].split("/").pop()];
          if (!marker) throw Error("Missing fixture marker");
          await page.getByText(marker).filter({visible:true}).first().waitFor({timeout:15000});
          await page.locator('[data-stage="report"][data-full-shell-fixture]').first().waitFor({timeout:15000});
          await page.addStyleTag({content:"*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}nextjs-portal{display:none!important}"});
          await page.evaluate(async () => {
            await document.fonts.ready;
            await Promise.all([...document.images].map(im => im.decode().catch(() => undefined)));
          });
          const idle = await page.waitForLoadState("networkidle", {timeout:1500}).then(() => true, () => false);
          await page.waitForTimeout(400);
          for (const item of screen.steps ?? []) await step(page, item);
          if (state.mode === "text" && state.scale !== 1)
            await page.evaluate(textZoom, state.scale);
          await page.waitForTimeout(150);
          const facts = await page.evaluate(measure);
          let bytes;
          const shot = async () => createHash("sha256").update(bytes = await page.screenshot({
            animations:"disabled",caret:"hide",type:"png",timeout:15000,
          })).digest("hex");
          facts.png = await shot();
          facts.stable = false;
          for(let i=0; i<5; i++) {
            await page.waitForTimeout(400);
            const next = await shot();
            if(next === facts.png) { facts.stable = true; break; }
            facts.png = next;
          }
          facts.pngBytes = bytes.toString("base64");
          facts.repeat = attempt;
          if (onSheet(state)) {
            const path = resolve(
              shotsDir,
              `${tag.replace(/[^a-z0-9]+/gi, "-")}-${attempt}.jpg`,
            );
            await page.screenshot({
              path,
              type: "jpeg",
              quality: 60,
              scale: "css",
            });
            shots.push({ key, state, path });
          }
          // One whole page per screen, phone size (and 1440 for a computer
          // screen): the slice's before and after shot.
          if (
            (state.width === 390 || state.width === 1440) &&
            state.scale === 1 &&
            state.mode === "app" &&
            state.theme === "light"
          ) {
            await page.evaluate(unclip);
            await page.waitForTimeout(150);
            await page.screenshot({
              path: resolve(
                output,
                `page-${key}-${attempt}${state.width === 1440 ? "-desktop" : ""}.jpg`,
              ),
              type: "jpeg",
              quality: 70,
              fullPage: true,
              scale: "css",
            });
          }
          rows.push({ key, tag, ...state, ...facts, idle, errors: [...errors] });
          if (rows.length % 12 === 1) console.log("measured", rows.length, tag, "networkidle", idle);
        } catch (error) {
          console.log("Failed",tag,String(error?.message ?? error).split("\n")[0]);
          rows.push({
            key,
            tag,
            ...state,
            failed: String(error?.message ?? error)
              .split("\n")[0]
              .slice(0, 200),
          });
        } finally {
          await context.close();
        }
      }
    };
    await Promise.all(Array.from({ length: WORKERS }, worker));
    for (const [key] of screens)
      await sheet(
        browser,
        output,
        key,
        shots.filter((shot) => shot.key === key),
      );
  } finally {
    clearTimeout(deadline);
    await browser?.close();
    stop();
    await rm(shotsDir, { recursive: true, force: true });
  }
  const order = new Map(
    jobs.map((job, index) => [tagOf(job.key, job.state), index]),
  );
  rows.sort((a, b) => order.get(a.tag) - order.get(b.tag));
  const text = report(rows, request.source_sha ?? null);
  await writeFile(resolve(output, "report.md"), text);
  await writeFile(
    resolve(output, "matrix.json"),
    JSON.stringify(
      {
        schema: "wb-ci-matrix/1",
        source_sha: request.source_sha ?? null,
        elapsed_seconds: Math.round((Date.now() - started) / 1000),
        rows,
      },
      null,
      1,
    ),
  );
  if (process.env.GITHUB_STEP_SUMMARY)
    await writeFile(process.env.GITHUB_STEP_SUMMARY, text, { flag: "a" });
  console.log(text);
  // Supplemental diagnostics only. Require every requested measurement.
  const failed = rows.filter((row) => row.failed).length;
  process.exit(failed || rows.length !== jobs.length ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
