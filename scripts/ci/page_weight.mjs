// The compressed script and style the key pages of Sales X-Ray load as they open, held to page-weight-limits.json.
// A limit is the size the page was built with when it was last set, plus 15 %. A page over its limit fails; one that
// grows on purpose changes the file in the same pull request.
//
//   pnpm --filter @ac/sales-xray-web build
//   node scripts/ci/page_weight.mjs            checks apps/sales-xray-web/.next
//   node scripts/ci/page_weight.mjs --write    sets the limits anew from it
//
// A lead opens on the Leads page and a computer's Classic Home on Home: what they load after that is not counted.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { compare, limitsFrom, weigh } from "./page_weight_lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const build = resolve(
  args.find((arg) => !arg.startsWith("--")) ??
    join(here, "../../apps/sales-xray-web/.next"),
);
const file = join(here, "page-weight-limits.json");
const limits = JSON.parse(readFileSync(file, "utf8"));
const weights = weigh(build, Object.keys(limits.pages));
if (args.includes("--write")) {
  limits.pages = limitsFrom(limits.pages, weights);
  writeFileSync(file, `${JSON.stringify(limits, null, 2)}\n`);
}
const { lines, failures } = compare(limits.pages, weights);
console.log(lines.join("\n"));
if (failures.length) {
  console.error(`\n${failures.join("\n")}`);
  process.exitCode = 1;
}
