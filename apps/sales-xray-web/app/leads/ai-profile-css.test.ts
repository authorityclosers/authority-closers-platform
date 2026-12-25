import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const read = (name: string) =>
  readFileSync(join(process.cwd(), "app/leads", name), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );

it("on a phone, the Save strip stands over the tab bar", () => {
  const phone = read("app-card.module.css")
    .split("@media ")
    .filter((block) => block.startsWith("(max-width: 899.98px)"))
    .map((block) => block.slice(0, block.indexOf("\n}")))
    .join("\n");
  const strip = phone.split(".saveBar {")[1]?.split("}")[0] ?? "";
  expect(strip).toContain("var(--lx-bottom-nav-h");
  expect(strip).toContain("env(safe-area-inset-bottom");
});

it("the answers are written in the app's own letters, with room to read them", () => {
  const css = read("ai-replies.module.css");
  const both =
    css.split(".answers input:not([type]),\n.answers textarea {")[1] ?? "";
  expect(both.split("}")[0]).toContain("font: inherit");
  // Light and dark: the ink and its ground come together.
  expect(both.split("}")[0]).toContain("background: var(--sx-surface)");
  expect(both.split("}")[0]).toContain("color: var(--sx-ink)");
  const box = css.split("\n.answers textarea {").at(-1)?.split("}")[0] ?? "";
  expect(box).toMatch(/min-height: \d{3}px/);
});
