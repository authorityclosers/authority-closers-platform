import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const css = readFileSync(
  resolve(process.cwd(), "app/dashboard/me-desk.module.css"),
  "utf8",
);

// "Me" on a computer: the cards of a pair fill their row; the closed Add task
// sheet beside them is a dialog, and showing it would cover the page.
it("shows only the cards of a pair, never a closed sheet beside them", () => {
  const shown = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)]
    .filter(([, , body]) => /(^|[;\s])display:/.test(body!))
    .flatMap(([, selectors]) => selectors!.split(","))
    .map((selector) => selector.replace(/\/\*[\s\S]*?\*\//g, "").trim())
    .filter((selector) =>
      /\.(pair|plan)\s*>\s*(\*|:not\([^)]*\))$/.test(selector),
    );
  expect(shown.length).toBeGreaterThan(0);
  for (const selector of shown) expect(selector).toContain(":not(dialog)");
});

// A day with one card, or only the quiet "No tasks today": it takes the row.
it.each(["me-desk", "team-floor"])(
  "never leaves an empty half beside one card (%s)",
  (file) => {
    const sheet = readFileSync(
      resolve(process.cwd(), `app/dashboard/${file}.module.css`),
      "utf8",
    ).replace(/\s+/g, " ");
    expect(sheet).toMatch(
      /\.(pair|mineBlock):not\( ?:has\(> section:not\(\[data-quiet\]\) ~ section:not\(\[data-quiet\]\)\) ?\)(?: > section, [^{]*\{ grid-column: 1 \/ -1;| \{ --mine-span: 1 \/ -1; \} :global\(html\[data-ui="calm"\]\) \.mineBlock > :not\(dialog\) \{ grid-column: var\(--mine-span, auto\);)/,
    );
  },
);
