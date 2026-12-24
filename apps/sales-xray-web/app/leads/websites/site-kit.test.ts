import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

import { expect, it } from "vitest";

const ROOT = process.cwd();
const load = (path: string) => import(/* @vite-ignore */ join(ROOT, path));
const KEY = "sxw_MadeUpKey_0123456789abcd";

it("serves exactly what site-kit holds: rebuild with scripts/build-site-kit.mjs", async () => {
  const { build } = await load("scripts/build-site-kit.mjs");
  const made = Object.entries(build()) as [string, Buffer][];
  expect(made).toHaveLength(2);
  for (const [path, data] of made)
    expect(readFileSync(join(ROOT, path)).equals(data), path).toBe(true);
  const tar = gunzipSync(
    readFileSync(join(ROOT, "public/developers/connect-website.tgz")),
  ).toString("latin1");
  expect(tar.startsWith("package/connect.mjs")).toBe(true);
  expect(tar).toContain("package/package.json");
});

it("puts the line in once, where every page gets it, and replaces an older one", async () => {
  const { withLine } = await load("site-kit/npx/connect.mjs");
  const page =
    "<html>\n  <head>\n    <title>Made up</title>\n  </head>\n  <body></body>\n</html>\n";
  const once = withLine(page, "index.html", KEY);
  expect(once).toContain(
    `    <script src="https://app.salesxray.in/sx.js" data-key="${KEY}" async></script>\n  </head>`,
  );
  expect(withLine(once, "index.html", KEY)).toBe(once);
  const other = withLine(once, "index.html", `${KEY}X`);
  expect(other.match(/sx\.js/g)).toHaveLength(1);
  expect(other).toContain(`${KEY}X`);

  const layout =
    "export default function Layout({ children }) {\n  return (\n    <html>\n      <body>{children}</body>\n    </html>\n  );\n}\n";
  const jsx = withLine(layout, "app/layout.tsx", KEY);
  expect(jsx).toContain(
    `{children}<script src="https://app.salesxray.in/sx.js" data-key="${KEY}" async /></body>`,
  );
  expect(withLine(jsx, "app/layout.tsx", KEY)).toBe(jsx);
  expect(withLine("no page here", "index.html", KEY)).toBeNull();
});

it("a new key keeps what the site's own line says about consent and forms", async () => {
  const { withLine } = await load("site-kit/npx/connect.mjs");
  const line = (key: string) =>
    `<script src="https://app.salesxray.in/sx.js" data-key="${key}" data-consent="wait" data-forms="marked" async></script>`;
  const page = (key: string) => `<head>\n  ${line(key)}\n</head>\n`;
  expect(withLine(page(KEY), "index.html", `${KEY}X`)).toBe(page(`${KEY}X`));
  // A line without a key of its own is not one we know: ours takes its place.
  expect(
    withLine(
      '<head><script src="https://app.salesxray.in/sx.js"></script></head>',
      "index.html",
      KEY,
    ),
  ).toContain(`data-key="${KEY}"`);
});

it("writes nothing without a key, a yes or a file of this folder", async () => {
  const { main } = await load("site-kit/npx/connect.mjs");
  const said: string[] = [];
  const run = (args: string[], answer = "n") =>
    main(args, {
      folder: join(ROOT, "site-kit"),
      ask: async () => answer,
      say: (text: string) => said.push(text),
    });
  expect(await run(["nothing"])).toBe(1);
  expect(await run([KEY])).toBe(1);
  expect(await run([KEY, "--yes", "--file", "../package.json"])).toBe(1);
  expect(await run([KEY, "--yes", "--src", "http://bad.example/x.js"])).toBe(1);
  expect(said.join("\n")).toContain("No shared page found here");
});

it("the WordPress plugin prints one escaped line and keeps only a key", () => {
  const php = readFileSync(
    join(ROOT, "site-kit/wordpress/sales-xray/sales-xray.php"),
    "utf8",
  );
  expect(php).toContain("esc_attr( $key )");
  expect(php).toContain("sxw_[A-Za-z0-9_-]{20,64}");
  expect(php).toContain("current_user_can( 'manage_options' )");
  expect(php).toContain("settings_fields( 'sales_xray' )");
  expect(php).not.toMatch(/eval|base64|wp_remote|file_get_contents/);
});
