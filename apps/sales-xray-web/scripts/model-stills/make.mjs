/**
 * Makes the still pictures of the sign-up's model world from its own scene:
 *   node scripts/model-stills/make.mjs [--draft] [--png <folder>] [name...]
 * Names: empty, plate, flag, tile-<trade>, <trade>-chosen, <trade>-ready.
 * Without a name it makes all. Needs Google Chrome, `playwright` (or its
 * folder in SX_PLAYWRIGHT) and `cwebp`. After a change raise PICTURES_VERSION
 * in app/welcome/model/trades.ts.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const web = join(here, "../..");
const args = process.argv.slice(2);
const draft = args.includes("--draft");
const pngAt = args.includes("--png") ? args[args.indexOf("--png") + 1] : null;
const asked = args.filter((a) => !a.startsWith("--") && a !== pngAt);
const only = args.find((a) => a.startsWith("--extra="))?.slice(8);

// The bundler that vitest brings along; nothing new is installed.
const fromVitest = createRequire(
  createRequire(join(web, "package.json")).resolve("vitest/package.json"),
);
const fromVite = createRequire(fromVitest.resolve("vite/package.json"));
const { rolldown } = await import(fromVite.resolve("rolldown"));
const { chromium } = await import(process.env.SX_PLAYWRIGHT ?? "playwright");

const bundle = await rolldown({ input: join(here, "page.ts"), cwd: web });
const { output } = await bundle.generate({ format: "esm" });
const font = readFileSync(
  createRequire(join(web, "package.json")).resolve(
    "@fontsource-variable/plus-jakarta-sans/files/plus-jakarta-sans-latin-wght-normal.woff2",
  ),
);

const TRADES =
  "property coaching insurance loans solar software marketing clinic factory".split(
    " ",
  );
const WORLDS = [...TRADES, "neutral"];
const STILL = { width: 900, height: 775 };
const rounds = draft ? 16 : 140;
const shots = [
  ...["dark", "light"].flatMap((theme) => [
    { name: "empty", theme, kind: "still", world: null, stage: "nothing" },
    ...["plate", "flag"].map((piece) => ({
      name: piece,
      theme,
      kind: "still",
      world: "neutral",
      stage: "path",
      only: piece,
    })),
    ...WORLDS.flatMap((world) =>
      ["chosen", "ready"].map((stage) => ({
        name: `${world}-${stage}`,
        theme,
        kind: "still",
        world,
        stage,
      })),
    ),
  ]),
  ...TRADES.map((world) => ({
    name: `tile-${world}`,
    theme: "light",
    kind: "tile",
    world,
    width: 264,
    height: 228,
  })),
  ...(only ? JSON.parse(readFileSync(only, "utf8")) : []),
].filter(({ name }) => !asked.length || asked.includes(name));

const out = join(web, "public/welcome/model");
mkdirSync(out, { recursive: true });
if (pngAt) mkdirSync(pngAt, { recursive: true });
const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"],
});
try {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.log(String(error).slice(0, 600)));
  page.on("console", (message) => {
    if (/error|warn/.test(message.type()))
      console.log(message.text().slice(0, 400));
  });
  await page.route("http://model.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/font")
      return route.fulfill({ contentType: "font/woff2", body: font });
    if (path === "/page.js")
      return route.fulfill({
        contentType: "text/javascript",
        body: output[0].code,
      });
    return route.fulfill({
      contentType: "text/html",
      body: `<style>@font-face{font-family:Jakarta;src:url(/font);font-weight:200 800}</style><script type=module src=/page.js></script>`,
    });
  });
  await page.goto("http://model.test/");
  await page.waitForFunction(() => "shoot" in window);
  for (const { name, ...shot } of shots) {
    const url = await page.evaluate((one) => window.shoot(one), {
      ...STILL,
      rounds,
      ...shot,
    });
    const file = shot.kind === "tile" ? name : `${name}-${shot.theme}`;
    const png = join(pngAt ?? tmpdir(), `${file}.png`);
    writeFileSync(png, Buffer.from(url.split(",")[1], "base64"));
    if (draft || shot.company !== undefined) continue;
    const webp = join(out, `${file}.webp`);
    const quality = shot.kind === "tile" ? "82" : "74";
    execFileSync("cwebp", [
      ..."-quiet -m 6 -sharp_yuv -alpha_q 80 -q".split(" "),
      quality,
      png,
      "-o",
      webp,
    ]);
    console.log(file, Math.round(statSync(webp).size / 1024), "KB");
  }
} finally {
  await browser.close();
}
