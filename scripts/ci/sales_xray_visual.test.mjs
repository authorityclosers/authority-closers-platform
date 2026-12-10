import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { chromium } from "playwright";
import {
  allowedRequest,
  baseViewports,
  routeFixtureRequest,
  capture,
  capturePlan,
  desktopFixtures,
  fetchWithRetry,
  frames,
  renderDeadline,
  selectFrames,
  transientNetworkError,
  unavailable,
  viewports,
  viewportsFor,
  waitForFixtureServer,
} from "./sales_xray_visual.mjs";
import {
  EMPTY_FIELDS,
  runPhoneChecks,
  runTextScale,
} from "./sales_xray_dom_checks.mjs";

test("retries a fixture fetch the dev server dropped, and nothing else", async () => {
  const route = (failures) => {
    let calls = 0;
    return {
      calls: () => calls,
      request: () => ({
        method: () => "GET",
        url: () => "http://127.0.0.1:18216/review-fixture/document?x=1",
      }),
      fetch: async () => {
        calls += 1;
        if (calls <= failures.length) throw failures[calls - 1];
        return "response";
      },
    };
  };
  const pauses = [];
  const logs = [];
  const quiet = {
    pause: async (ms) => void pauses.push(ms),
    log: (line) => logs.push(line),
  };
  const reset = new Error("route.fetch: read ECONNRESET");
  const flaky = route([reset, new Error("socket hang up")]);
  assert.equal(await fetchWithRetry(flaky, {}, quiet), "response");
  assert.equal(flaky.calls(), 3);
  assert.deepEqual(pauses, [500, 1500]);
  assert.equal(logs.length, 2);
  assert.match(
    logs[0],
    /GET \/review-fixture\/document failed .*ECONNRESET.*retry 1 of 2/,
  );
  assert.doesNotMatch(logs[0], /x=1/);
  // Three resets in a row: the third is the run's error.
  const down = route([reset, reset, reset]);
  await assert.rejects(fetchWithRetry(down, {}, quiet), /ECONNRESET/);
  assert.equal(down.calls(), 3);
  // A timeout or a refused page is not retried.
  const slow = route([new Error("Timeout 35000ms exceeded")]);
  await assert.rejects(fetchWithRetry(slow, {}, quiet), /Timeout/);
  assert.equal(slow.calls(), 1);
  assert.ok(
    transientNetworkError(new Error("connect ETIMEDOUT 127.0.0.1:18216")),
  );
  assert.ok(!transientNetworkError(new Error("net::ERR_ABORTED")));
});

test("selects touched families and always includes shell", () => {
  assert.deepEqual(
    selectFrames(["packages/python/ac_platform/http/app.py"]).map((f) => f.id),
    ["shell"],
  );
  assert.deepEqual(
    new Set(
      selectFrames(["apps/sales-xray-web/app/report-modes.tsx"]).map(
        (f) => f.group,
      ),
    ),
    new Set(["shell", "report"]),
  );
  assert.deepEqual(
    new Set(
      selectFrames(["apps/sales-xray-web/app/plans/page.tsx"]).map(
        (f) => f.group,
      ),
    ),
    new Set(["shell", "plans"]),
  );
  assert.equal(
    selectFrames(["apps/sales-xray-web/app/globals.css"]).length,
    frames.length,
  );
  assert.equal(selectFrames([], true).length, frames.length);
  assert.equal(
    selectFrames(["packages/typescript/ui/src/button.tsx"]).length,
    frames.length,
  );
});

test("rejects providers, API writes/reads and off-origin requests", () => {
  const origin = "http://127.0.0.1:18216";
  const routes = new Set(["/review-fixture/shell"]);
  const allowed = (path, method = "GET") =>
    allowedRequest({ url: () => path, method: () => method }, origin, routes);
  assert.ok(allowed(`${origin}/review-fixture/shell`));
  assert.ok(
    allowed(
      `${origin}/review-fixture/shell?call=00000000-0000-4000-8000-000000000002&view=tabs&section=moments&_rsc=local`,
    ),
  );
  for (const section of ["analysis", "coaching"])
    assert.ok(
      allowed(
        `${origin}/review-fixture/shell?call=00000000-0000-4000-8000-000000000002&view=tabs&section=${section}`,
      ),
    );
  assert.ok(!allowed(`${origin}/review-fixture/shell?section=raw-data`));
  assert.ok(
    !allowed(`${origin}/review-fixture/shell?call=other-person&view=tabs`),
  );
  assert.ok(!allowed(`${origin}/review-fixture/shell?unexpected=private`));
  assert.ok(allowed(`${origin}/_next/static/test.js`));
  assert.ok(!allowed(`${origin}/v1/me/workspaces`));
  assert.ok(!allowed(`${origin}/__review/api/frames/a`));
  assert.ok(!allowed(`${origin}/review-fixture/shell`, "POST"));
  assert.ok(
    !allowed("https://salesxray-dev.authorityclosers.com/review-fixture/shell"),
  );
});

test("capture tabs cover the current fictional shell panels", async () => {
  const fixture = await readFile(
    "apps/sales-xray-web/app/analysis/sample/sample-report-view.tsx",
    "utf8",
  );
  const panelLabels = [...fixture.matchAll(/id: "[\w-]+",\s+label: "([^"]+)"/g)]
    .map((match) => match[1])
    .filter((label) => label !== "Overview");
  const captureLabels = frames
    .filter((item) => item.tab)
    .map((item) => item.tab);
  assert.deepEqual(new Set(captureLabels), new Set(panelLabels));
});

test("unavailable measurements never become zero", () => {
  const row = unavailable(frames[0], viewports[1]);
  for (const key of [
    "screenshot",
    "overflow_count",
    "console_error_count",
    "uncaught_exception_count",
    "axe_critical_count",
  ])
    assert.equal(row[key], null);
});

test("browser measures actual overflow, console, uncaught and critical axe violations without saving content", async () => {
  const directory = await mkdtemp(
    join(
      process.env.PAPERCLIP_RUN_SCRATCH_DIR ??
        process.env.RUNNER_TEMP ??
        tmpdir(),
      "visual-test-",
    ),
  );
  const serverRequests = [];
  const server = createServer((request, response) => {
    serverRequests.push(request.url);
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(
      '<!doctype html><html lang="en"><head><title>Fictional test</title></head><body><main id="fixture"><div style="width:2000px">Fictional overflow</div><button></button></main><script>console.error("fixture-private-message");throw new Error("fixture-private-exception")</script></body></html>',
    );
  });
  let browser;
  try {
    await new Promise((ready, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", ready);
    });
    browser = await chromium.launch();
    await waitForFixtureServer(
      `http://127.0.0.1:${server.address().port}/review-fixture/shell`,
    );
    const require = createRequire(import.meta.url);
    const nextRequire = createRequire(
      require.resolve("eslint-config-next", {
        paths: [resolve("apps/sales-xray-web")],
      }),
    );
    const axePath = createRequire(
      nextRequire.resolve("eslint-plugin-jsx-a11y"),
    ).resolve("axe-core");
    const origin = `http://127.0.0.1:${server.address().port}`;
    const policyContext = await browser.newContext();
    await policyContext.route("**/*", (route) =>
      routeFixtureRequest(route, origin, new Set(["/"])),
    );
    const policyPage = await policyContext.newPage();
    await policyPage.goto(origin);
    assert.deepEqual(
      await policyPage.evaluate(async () => (await fetch("/health")).json()),
      { analysis_read_only: true },
    );
    assert.ok(!serverRequests.includes("/health"));
    assert.equal(
      await policyPage.evaluate(() =>
        fetch("/health", { method: "POST" }).then(
          () => false,
          () => true,
        ),
      ),
      true,
    );
    assert.equal(
      await policyPage.evaluate(() =>
        fetch("/v1/me").then(
          () => false,
          () => true,
        ),
      ),
      true,
    );
    const blockedSocket = await policyPage.evaluate(
      () =>
        new Promise((done) => {
          const socket = new WebSocket("wss://external.invalid/socket");
          socket.onerror = () => done(true);
          socket.onopen = () => done(false);
          setTimeout(() => done(false), 1000);
        }),
    );
    assert.equal(blockedSocket, true);
    await policyContext.close();
    const page = await browser.newPage({ viewport: viewports[1] });
    const row = await capture(
      page,
      { id: "test", route: "/", ready: "#fixture" },
      viewports[1],
      directory,
      axePath,
      `http://127.0.0.1:${server.address().port}`,
    );
    assert.equal(row.capture_status, "measured");
    assert.ok(row.overflow_px > 0);
    assert.ok(row.overflow_count > 0);
    assert.ok(row.console_error_count >= 1);
    assert.equal(row.uncaught_exception_count, 1);
    assert.ok(row.axe_critical_count > 0);
    assert.ok(!JSON.stringify(row).includes("fixture-private"));
    const missingPage = await browser.newPage({ viewport: viewports[1] });
    const missing = await capture(
      missingPage,
      { id: "missing", route: "/", ready: "#absent" },
      viewports[1],
      directory,
      axePath,
      `http://127.0.0.1:${server.address().port}`,
    );
    assert.equal(missing.console_error_count, null);
    assert.equal(missing.axe_critical_count, null);
  } finally {
    await browser?.close();
    await new Promise((done) => server.close(done));
    await rm(directory, { recursive: true, force: true });
  }
});

test("the framework's phone renders are in the set: 360 light and 393 dark, as a touch phone", () => {
  const phones = viewports.filter((viewport) => viewport.touch);
  assert.deepEqual(
    phones.map(({ width, height, scheme }) => [width, height, scheme]),
    [
      [360, 780, "light"],
      [393, 851, "dark"],
    ],
  );
  const row = unavailable(frames[0], phones[0]);
  assert.equal(row.id, "shell-360x780");
  assert.deepEqual(row.viewport, { width: 360, height: 780 });
  for (const key of Object.keys(EMPTY_FIELDS)) assert.equal(row[key], null);
});

test("the phone checks find each fault, and say nothing they cannot measure", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 360, height: 780 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    await page.setContent(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>
      body{margin:0;font:16px sans-serif;background:#fff;color:#111}
      #fade{overflow-x:auto;height:60px;-webkit-mask-image:linear-gradient(90deg,transparent,#000 12%,#000 88%,transparent);mask-image:linear-gradient(90deg,transparent,#000 12%,#000 88%,transparent)}
      #fade div{width:900px;height:40px;background:#ddd}
      .stack{display:flex;flex-direction:column;gap:8px;padding:8px 16px}
      .seg{display:flex;gap:4px}
      .seg button{width:70px;height:36px}
      #lone{width:96px;height:36px}
      h2.big{font-size:26px;margin:8px 16px}
      #tiny{width:30px;height:30px;margin:8px 16px}
      #hero{font-size:40px;color:#aaa;margin:8px 16px}
      #clip{width:120px;height:24px;overflow:hidden;margin:0 16px}
    </style></head><body><main>
      <div id="fade"><div></div></div>
      <div class="stack"><div class="seg"><button>Team</button><button>Me</button></div><div><button id="lone">Controls</button></div></div>
      <h2 class="big">Today</h2><button style="margin:0 16px;height:48px;width:120px">Go</button>
      <button id="tiny" aria-label="Close"></button>
      <p id="hero">1,284</p><p id="clip">A long line of fictional text</p>
    </main></body></html>`);
    const row = { ...EMPTY_FIELDS };
    await runPhoneChecks(page, row);
    assert.ok(row.design_edge_mask_count >= 1);
    assert.ok(row.design_dead_row_count >= 1);
    assert.ok(row.design_label_heading_count >= 1);
    assert.ok(row.target_under_48_count >= 1);
    assert.equal(row.hero_contrast_fail_count, 1);
    // no type tokens on this page: the raw-value check is not judged, never guessed
    assert.equal(row.raw_value_count, null);
    assert.ok(!JSON.stringify(row.dom_findings).includes("fictional"));
    await runTextScale(page, row);
    assert.ok(row.text_scale2_clipped_count >= 1);
  } finally {
    await browser.close();
  }
});

test("desktop switch frames: each fixture classic and calm, at all seven sizes", () => {
  const desktop = frames.filter((item) => item.group === "desktop");
  assert.equal(desktop.length, desktopFixtures.length * 2);
  for (const name of [
    "home",
    "leads",
    "hub",
    "settings",
    "calls",
    "billing-journey",
  ])
    for (const ui of ["classic", "calm"]) {
      const item = desktop.find((entry) => entry.id === `desk-${name}-${ui}`);
      assert.ok(item, `${name} ${ui}`);
      assert.equal(item.route, `/review-fixture/${name}?ui=${ui}`);
      assert.equal(item.ui, ui);
      assert.equal(viewportsFor(item).length, 7);
    }
  assert.equal(new Set(frames.map((item) => item.id)).size, frames.length);
  const sizes = viewports.map(({ width, height }) => `${width}x${height}`);
  for (const size of ["1280x800", "1093x614", "768x1024"])
    assert.ok(sizes.includes(size), size);
  // The older frames keep their four sizes (and their baselines).
  for (const item of frames.filter((entry) => entry.group !== "desktop"))
    assert.deepEqual(viewportsFor(item), baseViewports);
  assert.equal(
    capturePlan(frames).length,
    (frames.length - desktop.length) * 4 + desktop.length * 7,
  );
});

test("desktop switch frames run on dispatch and on shell or calm changes, not backend ones", () => {
  const groups = (paths, all = false) =>
    new Set(selectFrames(paths, all).map((item) => item.group));
  assert.ok(groups([], true).has("desktop"));
  assert.ok(
    groups(["apps/sales-xray-web/app/shell/calm/rail.tsx"]).has("desktop"),
  );
  assert.ok(
    groups(["apps/sales-xray-web/app/shell/lightbox-shell.tsx"]).has("desktop"),
  );
  assert.ok(
    !groups(["packages/python/ac_platform/lead_desk/store.py"]).has("desktop"),
  );
  assert.ok(
    !groups(["apps/sales-xray-web/app/shell/calm/rail.test.tsx"]).has(
      "desktop",
    ),
  );
});

test("the renderer's deadline grows with the captures, within bounds", () => {
  assert.equal(renderDeadline(60, 2), 270000);
  assert.equal(renderDeadline(156, 2), 60000 + 78 * 6000);
  assert.equal(renderDeadline(10000, 1), 900000);
});

test("desktop switch routes are allowed, other ui values are not", () => {
  const origin = "http://127.0.0.1:18216";
  const routes = new Set(
    frames.filter((item) => item.group === "desktop").map((item) => item.route),
  );
  const allowed = (path) =>
    allowedRequest({ url: () => path, method: () => "GET" }, origin, routes);
  assert.ok(allowed(`${origin}/review-fixture/home?ui=calm`));
  assert.ok(allowed(`${origin}/review-fixture/leads?ui=classic`));
  assert.ok(!allowed(`${origin}/review-fixture/home?ui=other`));
  const row = unavailable(
    frames.find((item) => item.id === "desk-home-calm"),
    viewports[4],
  );
  assert.equal(row.id, "desk-home-calm-1280x800");
  assert.equal(row.ui, "calm");
  assert.equal(unavailable(frames[0], viewports[0]).ui, null);
});
