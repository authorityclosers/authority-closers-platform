import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const css = readFileSync(
  join(process.cwd(), "app/company-door.module.css"),
  "utf8",
);
const rule = (name: string) =>
  css.slice(css.indexOf("\n" + name + " {")).split("}")[0];

// A page without a company takes the button's space away, as its parts have
// their own gap. Its form has none: it keeps the sign-in form's space.
it("leaves the sign-in form's space over the button of Create your company", () => {
  const signIn = /margin-top: [^;]+;/.exec(rule(".page .primary"))![0];
  expect(css).toContain("\n.center .form .primary {");
  expect(rule(".center .form .primary")).toContain(signIn);
});
