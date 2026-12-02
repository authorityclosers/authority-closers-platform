// Worker-only investigation; run on a hosted runner with locked repo dependencies.
// No application, scanner, baseline or release settings are changed.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
function argument(key) {
  const index = args.indexOf(key);
  return index < 0 ? undefined : args[index + 1];
}
const root = resolve(argument("--repo") ?? ".");
const source = argument("--source");
const output = resolve(argument("--output") ?? "chats-brand-diagnostic");
const modes = ["settled", "delayed", "failed"];
const originalCases = [
  { width: 360, height: 780, variant: "plain", state: "360 light 100%" },
  { width: 360, height: 780, variant: "long", state: "360 light 100%" },
  { width: 1280, height: 800, variant: "long", state: "1280 light" },
];
const supplementalCases = [360, 390, 1440].flatMap(width =>
  ["light", "dark"].flatMap(theme => [1, 1.3].flatMap(scale =>
    ["plain", "long"].map(variant => ({
      width, height: width === 1440 ? 900 : width === 390 ? 844 : 780,
      theme, scale, variant, supplemental: true,
      state: `${width} ${theme} ${Math.round(scale * 100)}%`,
      baselineState: width < 768 ? (theme === "dark" ? "360 dark 130%" : "360 light 100%") : `1280 ${theme}`,
    }))
  ))
).filter(c => !(c.width === 360 && c.theme === "light" && c.scale === 1));
const cases = [...originalCases, ...supplementalCases];
const expectedCaptures = originalCases.length * 12 + supplementalCases.length * 4;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const git = (...parameters) =>
  execFileSync("git", ["-C", root, ...parameters], { encoding: "utf8" }).trim();
if (!/^[0-9a-f]{40}$/.test(source ?? ""))
  throw new Error(
    "--source must be the exact 40-character checkout commit SHA",
  );
if (git("rev-parse", "HEAD") !== source)
  throw new Error(
    "Checkout HEAD differs from --source; refusing ambiguous evidence",
  );
git("diff", "--quiet", "HEAD", "--");

const inputs = [
  "scripts/ci/wb_readability.mjs",
  "scripts/ci/wb_readability_lib.mjs",
  "scripts/ci/wb_radar_lib.mjs",
  "scripts/ci/wb_overlap_lib.mjs",
  "scripts/ci/wb_contrast_lib.mjs",
  "scripts/ci/wb_matrix.mjs",
  "scripts/ci/wb_matrix_lib.mjs",
  "scripts/ci/wb-readability-baseline.json",
  "apps/sales-xray-web/app/chats/channel-mark.tsx",
  "apps/sales-xray-web/app/chats/chats.module.css",
  "apps/sales-xray-web/app/brands/brand-icons.ts",
  "apps/sales-xray-web/app/report-entities.tsx",
  "apps/sales-xray-web/app/report-entities.module.css",
];
const hashes = Object.fromEntries(
  await Promise.all(
    inputs.map(async (path) => [
      path,
      sha256(await readFile(resolve(root, path))),
    ]),
  ),
);
const provenance = {
  schema: "askdipak.chats-brand-diagnostic/1",
  checkout_sha: source,
  helper_sha256: sha256(await readFile(new URL(import.meta.url))),
  input_sha256: hashes,
  cases,
  modes,
  passes: { original: 3, supplemental: 1 },
  expectedCaptures,
  scope:
    "Radar findings only, fictional Chats fixture; not a Readability Gate or release verdict",
};
if (args.includes("--describe")) {
  console.log(JSON.stringify(provenance, null, 2));
  process.exit(0);
}
if (process.env.GITHUB_ACTIONS !== "true")
  throw new Error(
    "Browser investigation must run on a hosted runner; use --describe for local inspection",
  );
// Resolve packages and trusted repository helpers from the pinned checkout,
// allowing this script to stay outside the product repository.
process.chdir(root);
const require = createRequire(resolve(root, "package.json"));
const { chromium } = require("playwright");
const fromRepo = (path) => import(pathToFileURL(resolve(root, path)).href);
const { helperScript, radarScan } = await fromRepo(
  "scripts/ci/wb_radar_lib.mjs",
);
const { textZoom } = await fromRepo("scripts/ci/wb_matrix_lib.mjs");
const { nameOf, stressScript, stressDomInPage } = await fromRepo(
  "scripts/ci/wb_readability_lib.mjs",
);
const { fixtureServer, origin } = await fromRepo("scripts/ci/wb_matrix.mjs");
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
  throw new Error(
    "Only the repository's local, unauthenticated fixture server is allowed",
  );
const baseline = JSON.parse(
  await readFile(resolve(root, "scripts/ci/wb-readability-baseline.json")),
).cells;
if (!baseline)
  throw new Error(
    "Missing existing baseline; refusing to silently record a new one",
  );
for (const sample of cases)
  if (!Array.isArray(baseline[`chats | ${sample.variant} | ${sample.baselineState ?? sample.state}`]))
    throw new Error(
      "The existing baseline does not cover an investigation case",
    );

// Serialized into the fixture. Do not retain cookies, storage or external URLs.
function snapshot() {
  const rect = (value) =>
    Object.fromEntries(
      ["x", "y", "width", "height", "top", "right", "bottom", "left"].map(
        (key) => [key, value[key]],
      ),
    );
  const properties = [
    "display",
    "position",
    "width",
    "height",
    "font-size",
    "font-family",
    "font-weight",
    "line-height",
    "overflow",
    "overflow-x",
    "overflow-y",
    "white-space",
    "text-overflow",
    "padding",
    "border-width",
    "box-sizing",
    "align-items",
    "justify-items",
    "color",
    "background-color",
  ];
  const inspect = (element) => {
    const style = getComputedStyle(element);
    const range = document.createRange();
    range.selectNodeContents(element);
    return {
      tag: element.tagName,
      class: element.getAttribute("class"),
      text: element.textContent?.trim().slice(0, 100),
      rect: rect(element.getBoundingClientRect()),
      text_rect: rect(range.getBoundingClientRect()),
      scroll_width: element.scrollWidth,
      client_width: element.clientWidth,
      styles: Object.fromEntries(
        properties.map((key) => [key, style.getPropertyValue(key)]),
      ),
    };
  };
  return [
    ...document.querySelectorAll('main [data-channel][class*="channelMark"]'),
  ]
    .filter((element) => {
      const r = element.getBoundingClientRect();
      return r.width && r.height && r.bottom > 0 && r.top < innerHeight;
    })
    .map((element) => {
      const parents = [];
      for (
        let p = element.parentElement;
        p && parents.length < 3;
        p = p.parentElement
      )
        parents.push(inspect(p));
      return {
        channel: element.getAttribute("data-channel"),
        mark: inspect(element),
        child: element.firstElementChild
          ? inspect(element.firstElementChild)
          : null,
        svg: Boolean(element.querySelector("svg")),
        parents,
      };
    });
}

// DOM and radar findings are read in the same synchronous JS task. The
// Delayed assets stay held through the screenshot. A second snapshot rejects
// evidence if target geometry or fallback content changed during capture.
const scanWithDom = `({phone}) => {
  const snapshot = (${snapshot.toString()});
  const before = snapshot();
  const radar = (${radarScan.toString()})({phone});
  return {before, after: snapshot(), radar, dom: document.documentElement.outerHTML};
}`;
const allMarksAreSvg = () => {
  const marks = [
    ...document.querySelectorAll('main [data-channel][class*="channelMark"]'),
  ].filter(
    (el) =>
      el.getBoundingClientRect().width && el.getBoundingClientRect().height,
  );
  return marks.length > 0 && marks.every((el) => el.querySelector("svg"));
};

await mkdir(output, { recursive: true });
await writeFile(
  resolve(output, "provenance.json"),
  JSON.stringify(provenance, null, 2) + "\n",
);
const rows = [];
let stop = () => {};
let browser;
const deadline = setTimeout(
  () => {
    stop();
    process.exit(2);
  },
  20 * 60 * 1000,
);

async function run(sample, mode, pass) {
  const phone = sample.width < 768;
  const context = await browser.newContext({
    viewport: { width: sample.width, height: sample.height },
    colorScheme: sample.theme ?? "light",
    isMobile: phone,
    hasTouch: phone,
    locale: "en-GB",
    reducedMotion: "reduce",
    serviceWorkers: "block",
    acceptDownloads: false,
  });
  const requests = [];
  let release;
  const held = new Promise((resolveHeld) => {
    release = resolveHeld;
  });
  const tag = `${sample.width}-${sample.theme ?? "light"}-${sample.scale ?? 1}-${sample.variant}-${mode}-${pass}`;
  let page;
  async function capture(phase) {
    const measuredAt = new Date().toISOString();
    // String expressions are evaluated as expressions, not invoked like function arguments.
    const measured = await page.evaluate(
      `(${scanWithDom})(${JSON.stringify({ phone })})`,
    );
    if (!measured || !Array.isArray(measured.before) || !measured.radar)
      throw new Error("Page evaluation returned no measurement");
    if (!measured.before.length)
      throw new Error("No visible channel marks measured");
    if (
      mode !== "settled" &&
      phase === "initial" &&
      !measured.after.some((mark) => !mark.svg)
    )
      throw new Error(
        "Controlled fallback state was not present at measurement",
      );
    const shot = `${tag}-${phase}.png`;
    const dom = `${tag}-${phase}.html`;
    await writeFile(resolve(output, dom), measured.dom);
    await page.screenshot({
      path: resolve(output, shot),
      animations: "disabled",
    });
    const afterShot = await page.evaluate(snapshot);
    const stable =
      JSON.stringify(measured.before) === JSON.stringify(measured.after) &&
      JSON.stringify(measured.after) === JSON.stringify(afterShot);
    const cell = `chats | ${sample.variant} | ${sample.state}`;
    const known = new Set(baseline[`chats | ${sample.variant} | ${sample.baselineState ?? sample.state}`]);
    const findings = measured.radar.findings.map((f) => ({
      ...f,
      name: nameOf(f),
      fresh: !known.has(nameOf(f)),
    }));
    const row = {
      tag,
      phase,
      cell,
      mode,
      pass,
      stable,
      supplemental: sample.supplemental ?? false,
      markFailures: measured.after.flatMap(m => {
        if (m.svg || !m.child) return [];
        const t = m.child.text_rect, b = m.mark.rect;
        return t.left < b.left - 1 || t.right > b.right + 1 || t.top < b.top - 1 || t.bottom > b.bottom + 1
          ? [{channel: m.channel, text: m.child.text, box: b, text_rect: t}] : [];
      }),
      shot,
      dom,
      shot_sha256: sha256(await readFile(resolve(output, shot))),
      dom_sha256: sha256(measured.dom),
      measured_at_utc: measuredAt,
      marks: measured.after,
      findings,
      brand_requests: structuredClone(requests),
    };
    rows.push(row);
    await writeFile(
      resolve(output, `${tag}-${phase}.json`),
      JSON.stringify(row, null, 2) + "\n",
    );
    if (!stable)
      throw new Error(
        "Channel geometry changed between scan and screenshot; evidence is not paired",
      );
  }
  try {
    await context.addInitScript(theme =>
      localStorage.setItem("sales-xray:theme", theme), sample.theme ?? "light"
    );
    await context.addInitScript({ content: helperScript() });
    if (sample.variant === "long")
      await context.addInitScript({ content: stressScript() });
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin || request.method() !== "GET")
        return route.abort();
      if (url.pathname.startsWith("/v1/"))
        return route.fulfill({
          status: 404,
          contentType: "application/json",
          body: '{"detail":"Not Found"}',
        });
      if (!/^\/brands\/[^/]+\.json$/.test(url.pathname))
        return route.continue();
      const record = {
        path: url.pathname,
        state: "pending",
        started_at_utc: new Date().toISOString(),
      };
      requests.push(record);
      if (mode === "delayed") await held;
      if (mode === "failed") {
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: "{}",
        });
        record.state = "failed-503";
        record.status = 503;
      } else {
        try {
          const response = await route.fetch();
          record.status = response.status();
          await route.fulfill({ response });
          record.state = "completed";
        } catch {
          record.state = "request-error";
          await route.abort().catch(() => undefined);
        }
      }
    });
    page = await context.newPage();
    await page.clock.setFixedTime(new Date("2026-10-03T12:00:00Z"));
    // This request proves client hydration started. A server-rendered monogram
    // alone would not establish that delayed/failing artwork was exercised.
    const colorRequested = page
      .waitForRequest(
        (r) => new URL(r.url()).pathname === "/brands/color.json",
        { timeout: 20000 },
      )
      .then(
        () => true,
        () => false,
      );
    await page.goto(origin + "/review-fixture/chats", {
      waitUntil: "load",
      timeout: 90000,
    });
    await page.locator("main").first().waitFor({ timeout: 20000 });
    if (!(await colorRequested)) throw new Error("Brand request never started");
    await page.addStyleTag({
      content:
        "*,*::before,*::after{animation:none!important;transition:none!important}",
    });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(500); // Existing gate's wait, not a fallback workaround.
    if (sample.variant === "long") {
      await page.evaluate(stressDomInPage());
      await page.waitForTimeout(250);
    }
    if (sample.scale && sample.scale !== 1) {
      await page.evaluate(textZoom, sample.scale);
      await page.waitForTimeout(250);
    }
    if (mode === "settled")
      await page.waitForFunction(allMarksAreSvg, null, { timeout: 20000 });
    if (mode === "delayed" && !requests.some((r) => r.state === "pending"))
      throw new Error("No brand request held at delayed measurement");
    if (mode === "failed" && !requests.some((r) => r.state === "failed-503"))
      throw new Error("No failed brand response delivered");
    await capture("initial");
    if (mode === "delayed") {
      release();
      await page.waitForFunction(allMarksAreSvg, null, { timeout: 20000 });
      await capture("released");
    }
  } catch (error) {
    rows.push({
      tag,
      mode,
      pass,
      cell: `chats | ${sample.variant} | ${sample.state}`,
      error: String(error.message),
    });
  } finally {
    release();
    await context.close();
  }
}

try {
  ({ stop } = await fixtureServer());
  browser = await chromium.launch();
  const warm = await browser.newPage();
  await warm.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== "GET")
      return route.abort();
    if (url.pathname.startsWith("/v1/"))
      return route.fulfill({
        status: 404,
        contentType: "application/json",
        body: '{"detail":"Not Found"}',
      });
    return route.continue();
  });
  await warm.goto(origin + "/review-fixture/chats", {
    waitUntil: "load",
    timeout: 180000,
  });
  await warm.locator("main").first().waitFor({ timeout: 30000 });
  await warm.close();
  for (const sample of cases)
    for (const mode of modes)
      for (let pass = 1; pass <= (sample.supplemental ? 1 : 3); pass++) await run(sample, mode, pass);
} finally {
  clearTimeout(deadline);
  await browser?.close();
  stop();
  await writeFile(
    resolve(output, "diagnostic.json"),
    JSON.stringify({ provenance, rows }, null, 2) + "\n",
  );
}
const invalid =
  rows.some((row) => row.error || row.stable === false) ||
  rows.filter((row) => row.shot).length !== expectedCaptures;
const report = [
  "# Chats brand diagnostic",
  "",
  `Checkout: ${source}`,
  "",
  "Original 36-capture radar regression plus supplemental corner geometry checks; not a full Readability Gate or staging verdict. Baseline was not changed.",
  "",
  "| Case | Mode | Pass | Phase | Paired DOM/shot | Fresh radar findings |",
  "| --- | --- | --- | --- | --- | --- |",
  ...rows.map(
    (row) =>
      `| ${row.cell.replaceAll("|", "/")} | ${row.mode} | ${row.pass} | ${row.phase ?? "error"} | ${row.stable ?? "invalid"} | ${(row.error ?? row.findings.filter((f) => f.fresh).length).toString().replaceAll("|", "/")} |`,
  ),
  "",
  `Capture validity: ${invalid ? "INVALID/INCOMPLETE" : "complete"}. Findings require shared-path owner review.`,
  "",
].join("\n");
await writeFile(resolve(output, "report.md"), report);
console.log(report);
process.exitCode = invalid
  ? 2
  : rows.some((row) => row.markFailures?.length || row.findings?.some((f) =>
        row.supplemental
          ? /channelMark|chatAvatar|avatar/.test(f.selector ?? "") && /clipp|overlap|spill/.test(f.check)
          : f.fresh))
    ? 1
    : 0;
