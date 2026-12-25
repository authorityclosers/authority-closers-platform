import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { expect, it } from "vitest";

// The website's image is built from this app and packages/typescript alone
// (infra/sales-xray-web/Dockerfile), and its build checks the types of the tests
// too. A file imported from anywhere else is there on every computer and missing
// in that build, after the release is merged. Read such a file with readFileSync.
const APP = join(__dirname, "..");
const ROOT = join(APP, "../..");
const HERE = ["apps/sales-xray-web/", "packages/typescript/"];
const IMPORT =
  /(?:\bfrom|\bimport|\bimport\s*\(|\brequire\s*\()\s*["'](\.[^"']+)["']/g;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return ["node_modules", ".next", "out"].includes(entry.name)
        ? []
        : sources(path);
    return /\.(?:ts|tsx|mts)$/.test(entry.name) ? [path] : [];
  });
}

const outside = (file: string, text: string) =>
  [...text.matchAll(IMPORT)]
    .map(([, to]) => relative(ROOT, join(dirname(file), to)))
    .map((to) => to.split(sep).join("/"))
    .filter((to) => !HERE.some((start) => to.startsWith(start)));

it("imports nothing the website's build doesn't have", () => {
  const files = sources(APP);
  expect(files.length).toBeGreaterThan(1000);
  expect(
    files.flatMap((file) => outside(file, readFileSync(file, "utf8"))),
  ).toEqual([]);
});

it("sees an import that leaves the app", () => {
  const file = join(APP, "app/chats/some.test.ts");
  const from = ["../../../../tests/fixtures/a.json", "./b", "../leads/c"];
  expect(
    outside(file, from.map((to) => `import x from "${to}";`).join("\n")),
  ).toEqual(["tests/fixtures/a.json"]);
});
