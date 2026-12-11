import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { auditCalmType } from "./style-audit.mjs";

it("uses typography roles in the calm desktop, including shared styles scoped to it", () => {
  const app = fileURLToPath(new URL("../app/", import.meta.url));
  const files = readdirSync(app, { recursive: true }).filter((file) =>
    file.endsWith(".css"),
  );
  expect(
    files.flatMap((file) =>
      auditCalmType(readFileSync(join(app, file), "utf8"), `app/${file}`),
    ),
  ).toEqual([]);
});

it("catches shorthand sizes, size-only tokens and negative tracking without auditing classic", () => {
  const css = `
    .classic { font-size: 24px; }
    @media (min-width: 900px) {
      :global([data-ui="calm"]) .label { font: var(--sx-text-label); }
      :global([data-ui="calm"]) .bad {
        font: 600 14px sans-serif;
        font-size: var(--sx-text-sm);
        letter-spacing: -0.02em;
      }
    }
  `;
  expect(auditCalmType(css, "app/shared.css")).toEqual([
    "app/shared.css: font: 600 14px sans-serif",
    "app/shared.css: font-size: var(--sx-text-sm)",
    "app/shared.css: letter-spacing: -0.02em",
  ]);
  expect(
    auditCalmType(".title { font-size: 17px }", "app/calm/view.css"),
  ).toEqual(["app/calm/view.css: font-size: 17px"]);
});
