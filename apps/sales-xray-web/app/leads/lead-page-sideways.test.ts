import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// Dipak, 20 Dec 2026 (Android, large text): "Move to another pipeline" stayed
// on one line, ran past the phone's edge, and the whole window widened; the
// page slid sideways and the tab bar and Call bar spread out with it. The
// button wraps, and the phone lead page clips anything wider, as the shell
// does (it lies outside the shell).
const read = (name: string) =>
  readFileSync(join(process.cwd(), "app/leads", name), "utf8");

/** The body of the first rule for `selector` after `from`. */
function rule(css: string, selector: string, from = 0): string {
  const at = css.indexOf(`${selector} {`, from);
  expect(at, selector).toBeGreaterThan(-1);
  return css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
}

it("clips the phone lead page sideways, never hiding its scroll", () => {
  const css = read("lead-page.module.css");
  const phone = css.indexOf("@media (max-width: 599.98px) {");
  const page = rule(css, ".page", phone);
  expect(page).toMatch(/overflow-x:\s*clip;/);
  expect(page).toMatch(/overflow-y:\s*visible;/);
  expect(page).not.toMatch(/overflow:\s*hidden/);
});

it("lets the pipeline button wrap", () => {
  const css = read("leads.module.css");
  expect(rule(css, ".pipelineMove")).toMatch(/white-space:\s*normal;/);
  expect(rule(css, ".pipelineMove")).toMatch(/min-width:\s*0;/);
  expect(read("lead-sheet.tsx")).toContain(
    "`${styles.ownerAction} ${styles.pipelineMove}`",
  );
});

// "Late" over its date made the follow-up two lines tall; the 44 px "+ Tag"
// centred beside it started some px lower (22 Dec 2026).
it("makes the tags as tall as the follow-up beside them on a phone", () => {
  const css = read("lead-page.module.css");
  const last = css.lastIndexOf(".head[data-lead-head] [data-lead-tags] {");
  expect(css.lastIndexOf("@media (max-width: 599.98px) {", last)).toBe(
    css.lastIndexOf("@media", last),
  );
  expect(rule(css, ".head[data-lead-head] [data-lead-tags]", last)).toMatch(
    /align-self: stretch;/,
  );
  expect(
    rule(
      css,
      ".head[data-lead-head] [data-lead-tags]:not([data-has-tags]) > button",
      last,
    ),
  ).toMatch(/align-self: stretch;/);
});
