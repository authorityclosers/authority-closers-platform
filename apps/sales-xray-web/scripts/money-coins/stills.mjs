/**
 * Makes the stills of the coins in "Money in your leads" from their own scene:
 *   node scripts/money-coins/stills.mjs [name...]
 * One picture for each side, theme and pile: left-<2..8>, right-<3..14>, `none`
 * where nothing is on that side and `open` before the first coin falls. Needs
 * Google Chrome, `playwright` (or its folder in SX_PLAYWRIGHT) and `cwebp`. The
 * recordings come first (record.mjs).
 */
import { execFileSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  RIGHT_MOST,
  STAY_MOST,
} from "../../app/dashboard/money-coins-vessel.ts";

const here = dirname(fileURLToPath(import.meta.url));
const web = join(here, "../..");
const folder = join(web, "public/home-fx/coins-v1");
const asked = process.argv.slice(2);

// The bundler that vitest brings along; nothing new is installed.
const fromVitest = createRequire(
  createRequire(join(web, "package.json")).resolve("vitest/package.json"),
);
const fromVite = createRequire(fromVitest.resolve("vite/package.json"));
const { rolldown } = await import(fromVite.resolve("rolldown"));
const { chromium } = await import(process.env.SX_PLAYWRIGHT ?? "playwright");

/** As wide as the glass, twice as fine as a phone's widest. */
const STILL = { width: 800, height: 432, finer: 2 };
const count = (from, to) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
const shots = [
  { name: "left-none", side: "left" },
  { name: "left-open", side: "left", ledges: "left-2", at: 0 },
  ...count(2, STAY_MOST).map((n) => ({
    name: `left-${n}`,
    side: "left",
    ledges: `left-${n}`,
  })),
  { name: "right-none", side: "right" },
  { name: "right-open", side: "right", pile: "right-3", at: 0 },
  ...count(3, RIGHT_MOST).map((n) => ({
    name: `right-${n}`,
    side: "right",
    pile: `right-${n}`,
  })),
].filter(({ name }) => !asked.length || asked.includes(name));

const bundle = await rolldown({ input: join(here, "page.ts"), cwd: web });
const { output } = await bundle.generate({ format: "esm" });
const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"],
});
try {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.log(String(error).slice(0, 600)));
  await page.route("http://coins.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/page.js")
      return route.fulfill({
        contentType: "text/javascript",
        body: output[0].code,
      });
    if (path.startsWith("/coins/"))
      return route.fulfill({
        body: readFileSync(join(folder, path.slice("/coins/".length))),
      });
    return route.fulfill({
      contentType: "text/html",
      body: "<script type=module src=/page.js></script>",
    });
  });
  await page.goto("http://coins.test/");
  await page.waitForFunction(() => "shoot" in window);
  for (const { name, ...shot } of shots)
    for (const theme of ["dark", "light"]) {
      const { url } = await page.evaluate((one) => window.shoot(one), {
        ledges: null,
        pile: null,
        ...STILL,
        ...shot,
        theme,
      });
      const png = join(tmpdir(), `coins-${name}-${theme}.png`);
      writeFileSync(png, Buffer.from(url.split(",")[1], "base64"));
      const webp = join(folder, `${name}-${theme}.webp`);
      execFileSync("cwebp", [
        ..."-quiet -m 6 -sharp_yuv -alpha_q 90 -q 80".split(" "),
        png,
        "-o",
        webp,
      ]);
      console.log(name, theme, Math.round(statSync(webp).size / 1024), "KB");
    }
} finally {
  await browser.close();
}
