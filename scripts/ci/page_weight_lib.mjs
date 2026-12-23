// What a page of the Sales X-Ray web app loads as it opens, from the build's own manifests (page_weight.mjs).
// Nothing here needs a browser: the tests run with plain `node --test`.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

/** A limit stands this much above the size a page was built with: everyday work fits in it. */
export const ROOM = 0.15;
/** What sets the limits anew from a build. */
const WRITE = "node scripts/ci/page_weight.mjs --write";

const read = (path) => readFileSync(path, "utf8");
const json = (path) => JSON.parse(read(path));
const inKb = (bytes) => Math.round(bytes / 1024);

/** `globalThis.__RSC_MANIFEST["/dashboard/page"] = {…}`: the part after the page's name. */
export function manifestOf(text) {
  const at = text.indexOf('"] = ');
  const page =
    at < 0
      ? null
      : JSON.parse(
          text
            .slice(at + 5)
            .trim()
            .replace(/;$/, ""),
        );
  // Never a page that seems to load nothing because its lists are called something else.
  if (!page?.entryJSFiles || !page.entryCSSFiles)
    throw new Error("The page's manifest does not read as expected.");
  return page;
}

/** The script and style files a route's HTML names, each once; null for a route the build does not have. */
export function filesOf(build, route) {
  const routes = json(join(build, "app-path-routes-manifest.json"));
  const entry = Object.keys(routes).find(
    (key) => key.endsWith("/page") && routes[key] === route,
  );
  const path = entry
    ? join(build, `server/app${entry}_client-reference-manifest.js`)
    : "";
  if (!entry || !existsSync(path)) return null;
  const page = manifestOf(read(path));
  return {
    script: [
      ...new Set([
        ...json(join(build, "build-manifest.json")).rootMainFiles,
        ...Object.values(page.entryJSFiles).flat(),
      ]),
    ],
    style: [
      ...new Set(
        Object.values(page.entryCSSFiles)
          .flat()
          .map((file) => file.path),
      ),
    ],
  };
}

/** KB of script and of style each route loads, compressed as they travel; null for a route that is not there. */
export function weigh(build, routes) {
  const sizes = new Map();
  const size = (file) => {
    if (!sizes.has(file))
      sizes.set(file, gzipSync(readFileSync(join(build, file))).length);
    return sizes.get(file);
  };
  const kb = (files) => inKb(files.reduce((sum, file) => sum + size(file), 0));
  return Object.fromEntries(
    routes.map((route) => {
      const files = filesOf(build, route);
      return [
        route,
        files && { script: kb(files.script), style: kb(files.style) },
      ];
    }),
  );
}

/** What each page weighs against its limit: a line each, and what stands in the way. */
export function compare(pages, weights) {
  const lines = [];
  const failures = [];
  for (const [route, limit] of Object.entries(pages)) {
    const weight = weights[route];
    if (!weight) {
      failures.push(
        `The build has no page ${route} (${limit.name}). Name today's page in scripts/ci/page-weight-limits.json.`,
      );
      continue;
    }
    lines.push(
      `${limit.name}: ${weight.script} KB of script (limit ${limit.script}), ${weight.style} KB of style (limit ${limit.style})`,
    );
    for (const kind of ["script", "style"])
      if (weight[kind] > limit[kind])
        failures.push(
          `${limit.name} loads ${weight[kind]} KB of ${kind}; its limit is ${limit[kind]} KB. Load less as it opens; if it grows on purpose, run ${WRITE} and commit scripts/ci/page-weight-limits.json in this pull request.`,
        );
  }
  return { lines, failures };
}

/** The limits set anew: today's sizes and the room above them (a page the build lost keeps its own). */
export const limitsFrom = (pages, weights) =>
  Object.fromEntries(
    Object.entries(pages).map(([route, limit]) => {
      const weight = weights[route];
      const above = (kb) => Math.ceil(kb * (1 + ROOM));
      return [
        route,
        weight
          ? {
              ...limit,
              script: above(weight.script),
              style: above(weight.style),
            }
          : limit,
      ];
    }),
  );
