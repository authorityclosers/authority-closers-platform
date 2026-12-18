/**
 * The after-call screen is never wider than the phone (Dipak's Xiaomi, 16 and
 * 18 Dec 2026: something on the lead page beneath widened the browser's
 * layout, and the full-screen layer spanned it, cut at the side).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string) =>
  readFileSync(join(here, path), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The declarations of every rule whose selector list is exactly this. */
function rule(css: string, selector: string): string {
  const found = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
    ([, head]) => head.trim() === selector,
  );
  if (!found.length) throw new Error(`no rule ${selector}`);
  return found.map(([, , body]) => body).join(";");
}

it("keeps the full-screen layer at the phone's width", () => {
  const scrim = rule(read("wrap-up.module.css"), ".scrim");
  expect(scrim).toMatch(/position:\s*fixed/);
  expect(scrim).toMatch(/max-width:\s*100vw/);
});

it("lets nothing widen the page: hidden on the root, clip on the body", () => {
  const styles = read("../styles.css");
  expect(rule(styles, "html:has(> body.sales-xray-document)")).toMatch(
    /overflow-x:\s*hidden/,
  );
  expect(rule(styles, "body.sales-xray-document")).toMatch(
    /overflow-x:\s*clip/,
  );
});
