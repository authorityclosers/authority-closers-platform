import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

/* dvh is from Chrome 108. A plain vh line before it does not help: the build's
   CSS minifier drops it, as every browser it builds for knows dvh. Only an
   @supports block reaches an older WebView. Boxes whose own edge keeps their
   buttons on the screen: */
const BOXES: [file: string, box: string][] = [
  ["account-view.module.css", ".settings"],
  ["ask-dipak/chat.module.css", ".chat"],
  ["ask-dipak/mentor.module.css", ".mentor"],
  ["bug-report/bug-report.module.css", ".markupCanvas"],
  ["capture-setup/setup-walk.module.css", ".stage"],
  ["chats/chats.module.css", ".sheet"],
  ["guide.module.css", ".card"],
  ["leads/leads.module.css", ".actionSheet"],
  ["leads/leads.module.css", ".leadOverPage"],
  ["plans/plans.module.css", ".checkoutDrawer"],
  ["review-dialog.module.css", ".dialog"],
  ["review/review.module.css", ".choices"],
  ["settings-dialog.module.css", ".dialog"],
  ["shell/missed-alert.module.css", ".sheet"],
  ["shell/settings-menu.module.css", ".card"],
  ["shell/workspace-switcher.module.css", ".menu"],
];

it.each(BOXES)("%s %s has a height where dvh is unknown", (file, box) => {
  const css = readFileSync(join(__dirname, "..", file), "utf8");
  const old = css.split("@supports not (height: 1dvh) {")[1] ?? "";
  const rule = old.split(`${box} {`)[1]?.split("}")[0] ?? "";
  expect(rule).toMatch(/height: [^;]*\dvh/);
  expect(old).not.toMatch(/\ddvh/);
});
