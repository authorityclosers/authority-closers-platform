// node --test scripts/ci/page_weight_lib.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  compare,
  filesOf,
  limitsFrom,
  manifestOf,
  weigh,
} from "./page_weight_lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const builds = [];
after(() =>
  builds.forEach((build) => rmSync(build, { recursive: true, force: true })),
);

/** A made-up build. Every page loads 100 KB of script and 10 KB of style, then its own files; random bytes don't get
 *  smaller, so a file weighs what it holds. `pages`: a page's name → its route, its script and its style. */
function made(files, pages) {
  const build = mkdtempSync(join(tmpdir(), "page-weight-"));
  builds.push(build);
  const put = (path, data) => {
    mkdirSync(dirname(join(build, path)), { recursive: true });
    writeFileSync(join(build, path), data);
  };
  const sizes = { "start.js": 30, "shared.js": 70, "shared.css": 10, ...files };
  for (const [file, kb] of Object.entries(sizes))
    put(`static/${file}`, randomBytes(kb * 1024));
  put(
    "build-manifest.json",
    JSON.stringify({ rootMainFiles: ["static/start.js"] }),
  );
  const routes = { "/list/route": "/list" };
  for (const [name, { route, script = [], style = [] }] of Object.entries(
    pages,
  )) {
    routes[`${name}/page`] = route;
    const css = (path) => ({ path: `static/${path}`, inlined: false });
    const manifest = JSON.stringify({
      entryJSFiles: {
        "app/layout": ["static/shared.js"],
        "app/page": ["shared.js", ...script].map((file) => `static/${file}`),
      },
      entryCSSFiles: {
        "app/layout": [css("shared.css")],
        "app/page": ["shared.css", ...style].map(css),
      },
    });
    put(
      `server/app${name}/page_client-reference-manifest.js`,
      `globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["${name}/page"] = ${manifest};\n`,
    );
  }
  put("app-path-routes-manifest.json", JSON.stringify(routes));
  return build;
}

let build;
before(() => {
  build = made(
    { "home.js": 40, "list.js": 200, "list.css": 20 },
    {
      "/home": { route: "/home", script: ["home.js"] },
      "/(work)/list": {
        route: "/list",
        script: ["list.js"],
        style: ["list.css"],
      },
    },
  );
});
const limit = (script, style, name = "Home") => ({ name, script, style });

test("adds up what a page loads, each file once", () => {
  assert.deepEqual(filesOf(build, "/home"), {
    script: ["static/start.js", "static/shared.js", "static/home.js"],
    style: ["static/shared.css"],
  });
  assert.deepEqual(weigh(build, ["/home", "/list"]), {
    "/home": { script: 140, style: 10 },
    "/list": { script: 300, style: 30 },
  });
});

test("lets a page through up to its limit", () => {
  const weights = weigh(build, ["/home"]);
  for (const script of [140, 141, 1000])
    assert.deepEqual(compare({ "/home": limit(script, 10) }, weights), {
      lines: [
        `Home: 140 KB of script (limit ${script}), 10 KB of style (limit 10)`,
      ],
      failures: [],
    });
});

test("stops a page over its limit, and says which and by how much", () => {
  const weights = weigh(build, ["/home", "/list"]);
  const { failures } = compare(
    { "/home": limit(139, 10), "/list": limit(300, 29, "List") },
    weights,
  );
  assert.equal(failures.length, 2);
  assert.match(
    failures[0],
    /^Home loads 140 KB of script; its limit is 139 KB\./,
  );
  assert.match(failures[1], /^List loads 30 KB of style; its limit is 29 KB\./);
});

test("stops on a page the build does not have", () => {
  const pages = { "/gone": limit(1, 1, "Gone") };
  const weights = weigh(build, ["/gone"]);
  assert.equal(weights["/gone"], null);
  assert.match(
    compare(pages, weights).failures[0],
    /^The build has no page \/gone \(Gone\)\./,
  );
  // Setting the limits anew keeps its own until someone names today's page.
  assert.deepEqual(limitsFrom(pages, weights), pages);
});

test("sets the limits 15 % above today's sizes", () => {
  const pages = { "/home": limit(1, 1), "/list": limit(1, 1, "List") };
  assert.deepEqual(limitsFrom(pages, weigh(build, ["/home", "/list"])), {
    "/home": limit(161, 12),
    "/list": limit(345, 35, "List"),
  });
});

test("says so when a manifest no longer reads as it did", () => {
  const manifest = (lists) =>
    `globalThis.__RSC_MANIFEST["/home/page"] = ${JSON.stringify(lists)};`;
  for (const text of [
    "export default {}",
    manifest({ files: [] }),
    manifest({ entryJSFiles: {} }),
  ])
    assert.throws(() => manifestOf(text), /does not read as expected/);
});

// The check as CI runs it, with the limits of this repository.
const check = (files, pages) =>
  spawnSync(
    process.execPath,
    [join(here, "page_weight.mjs"), made(files, pages)],
    {
      encoding: "utf8",
    },
  );
const { pages: limits } = JSON.parse(
  readFileSync(join(here, "page-weight-limits.json"), "utf8"),
);
const every = (more = {}) =>
  Object.fromEntries(
    Object.keys(limits).map((route) => [
      route,
      { route, ...(route === "/dashboard" ? more : {}) },
    ]),
  );

test("the check ends well with every key page under its limit", () => {
  const { status, stdout, stderr } = check({}, every());
  assert.equal(stderr, "");
  assert.equal(status, 0);
  assert.equal(stdout.trim().split("\n").length, Object.keys(limits).length);
});

test("the check fails with Home over its limit", () => {
  const over = limits["/dashboard"].script - 100 + 1;
  const { status, stderr } = check(
    { "more.js": over },
    every({ script: ["more.js"] }),
  );
  assert.equal(status, 1);
  assert.match(
    stderr.trim(),
    new RegExp(
      `^Home loads ${over + 100} KB of script; its limit is ${over + 99} KB\\.`,
    ),
  );
});
