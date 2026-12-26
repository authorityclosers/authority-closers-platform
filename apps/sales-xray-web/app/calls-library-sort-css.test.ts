import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const css = readFileSync(
  join(process.cwd(), "app/calls-library.module.css"),
  "utf8",
);

// 26 Dec 2026: on a phone the sort button was an empty box. Its picker lies
// over the icon, but the picker's own `position: relative`, a class as strong
// as this one, won by loading later, and squeezed the icon to 3 px. Two
// classes win in either order.
it("lays the sort picker over its icon, whichever stylesheet loads last", () => {
  const over = [...css.matchAll(/\n {2}([^\n{}]*\.sortPicker) \{([^}]*)\}/g)];
  expect(over).toHaveLength(1);
  expect(over[0][1].match(/\.[a-z]\w*/gi)).toHaveLength(2);
  expect(over[0][2]).toMatch(/position:\s*absolute/);
  expect(over[0][2]).toMatch(/inset:\s*0/);
});
