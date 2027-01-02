import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// The frame is as wide as the phone and has room at both sides: that room is
// inside its width, or every row and button runs past the screen's edge.
it("keeps the company pages inside the phone's width", () => {
  const css = readFileSync(
    join(process.cwd(), "app/shell/company-work.module.css"),
    "utf8",
  );
  const frame = /\.frame \{([^}]*)\}/.exec(css)![1];
  expect(frame).toMatch(/width: min\(100%/);
  expect(frame).toMatch(/padding:/);
  expect(frame).toMatch(/box-sizing: border-box;/);
});
