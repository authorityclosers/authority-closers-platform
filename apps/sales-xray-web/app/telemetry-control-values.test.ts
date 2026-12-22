// @vitest-environment node
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const picker = "apps/sales-xray-web/app/ui/picker.tsx";
const kit = "packages/typescript/ui/src/kit/kit.tsx";
const kitRows = ["count-tabs", "chip-row"].map(
  (name) => `packages/typescript/ui/src/kit/${name}.tsx`,
);
const sideSelector = "apps/sales-xray-web/app/ui/side-selector.tsx";
const code = /^[a-z0-9_]{1,48}$/i;
const contract = JSON.parse(
  readFileSync(
    join(
      root,
      "packages/python/ac_platform/telemetry/lake_contracts/analytics_events.json",
    ),
    "utf8",
  ),
) as { columns: { feature_value: { enum: string[] } } };
const accepted = new Set(contract.columns.feature_value.enum);

function codes(node: ts.Node | undefined, file: string): string[] | null {
  if (!node) return null;
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isIdentifier(node) && node.text === "undefined") return [];
  if (ts.isJsxExpression(node)) return codes(node.expression, file);
  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node))
    return codes(node.expression, file);
  if (ts.isConditionalExpression(node))
    return combine([codes(node.whenTrue, file), codes(node.whenFalse, file)]);
  if (ts.isArrayLiteralExpression(node))
    return combine(
      node.elements.map((item) =>
        ts.isStringLiteralLike(item) ? [item.text] : null,
      ),
    );
  if (ts.isObjectLiteralExpression(node)) {
    return combine(
      node.properties.map((item) =>
        ts.isPropertyAssignment(item) &&
        (ts.isIdentifier(item.name) ||
          ts.isStringLiteralLike(item.name) ||
          ts.isNumericLiteral(item.name)) &&
        ts.isStringLiteralLike(item.initializer)
          ? [item.initializer.text]
          : null,
      ),
    );
  }
  if (ts.isCallExpression(node)) {
    const fn = node.expression.getText();
    if (fn === "controlChoiceValue") return codes(node.arguments[0], file);
    if (
      (file === picker || kitRows.includes(file)) &&
      fn === "sxValue" &&
      node.arguments[1]?.getText() === "sxKeys"
    )
      return [];
  }
  if (file === kit && ts.isIdentifier(node) && node.text === "telemetryValues")
    return [];
  if (file === sideSelector && ["side.key", "next"].includes(node.getText()))
    return ["inbound", "cold"];
  return null;
}

function combine(items: (string[] | null)[]): string[] | null {
  return items.some((item) => item === null)
    ? null
    : items.flatMap((item) => item ?? []);
}

// It reads every screen's source: longer than one test's usual time on a busy
// machine.
it(
  "limits named control values to declared code enums accepted by intake",
  { timeout: 30_000 },
  () => {
    const violations: string[] = [];
    const files = [
      ...globSync("apps/sales-xray-web/app/**/*.tsx", { cwd: root }),
      ...globSync("apps/sales-xray-web/app/**/*.ts", { cwd: root }),
      kit,
      ...kitRows,
    ];
    expect(accepted.size).toBeGreaterThan(0);
    expect([...accepted].every((value) => code.test(value))).toBe(true);

    for (const file of files) {
      if (
        /\.(test|spec)\./.test(file) ||
        /\/app\/(leads|report-library|xray-report)\//.test(file)
      )
        continue;
      const text = readFileSync(join(root, file), "utf8");
      if (
        !/data-sx-value|telemetryValues|trackControlChange|sxValue/.test(text)
      )
        continue;
      const source = ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
      );
      function check(node: ts.Node, value: ts.Node | undefined) {
        let allowed = codes(value, file);
        if (ts.isJsxAttribute(node) && node.name.getText(source) === "sxKeys") {
          const forward =
            value?.getText(source) === "{sxKeys}" && file === picker;
          allowed = forward
            ? []
            : (allowed?.map((key) =>
                key
                  .toLowerCase()
                  .replace(/[^a-z0-9_]/g, "_")
                  .slice(0, 48),
              ) ?? null);
        }
        if (allowed?.every((item) => code.test(item) && accepted.has(item)))
          return;
        const { line } = source.getLineAndCharacterOfPosition(
          node.getStart(source),
        );
        violations.push(`${file}:${line + 1}: ${node.getText(source)}`);
      }
      function visit(node: ts.Node) {
        if (
          (ts.isJsxAttribute(node) || ts.isPropertyAssignment(node)) &&
          [
            '"data-sx-value"',
            "'data-sx-value'",
            "data-sx-value",
            "telemetryValues",
            "sxKeys",
          ].includes(node.name.getText(source))
        )
          check(node, node.initializer);
        if (ts.isCallExpression(node)) {
          if (
            node.expression.getText(source) === "trackControlChange" &&
            node.arguments[2]
          )
            check(node, node.arguments[2]);
          if (
            ts.isPropertyAccessExpression(node.expression) &&
            node.expression.name.text === "setAttribute" &&
            node.arguments[0] &&
            ts.isStringLiteralLike(node.arguments[0]) &&
            node.arguments[0].text === "data-sx-value"
          )
            check(node, node.arguments[1]);
        }
        if (
          ts.isBinaryExpression(node) &&
          ts.isPropertyAccessExpression(node.left) &&
          node.left.name.text === "sxValue" &&
          ts.isPropertyAccessExpression(node.left.expression) &&
          node.left.expression.name.text === "dataset"
        )
          check(node, node.right);
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
    expect(violations).toEqual([]);
  },
);
