import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

/**
 * An element that carries classes of two style sheets, where both set the same
 * thing at the same strength, looks the way the sheets happen to be loaded: one
 * way on a fresh start, another way after a visit to some other page. On 23 Dec
 * 2026 a dozen places were like that. The sheet that should win names its class
 * twice there (.row.row), and this says where that is missing.
 */
const APP = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The phone's call report keeps every pixel it has: its sheets stay as they are. */
const FROZEN = [
  "coaching/evidence-player.tsx: reportStyles.quote x styles.quote",
  "report-header.tsx: styles.reportAction x pinned.action",
  "xray-report/ai-notes.tsx: styles.square x own.icon",
  "xray-report/prospect.tsx: xr.card x styles.shimmer",
];

type Name = { sheet: string; module: string; name: string };
type Rule = {
  sheet: string;
  selector: string;
  strength: number;
  /** The classes the element itself must carry. */
  own: string[];
  /** States and attributes of the element itself. */
  states: string[];
  /** What must stand around it. */
  around: string[];
  aroundClasses: string[];
  part: string;
  from: number;
  to: number;
  when: string[];
  sets: Map<string, string>;
};

const SHORTHANDS = [
  "padding",
  "margin",
  "border",
  "background",
  "font",
  "flex",
  "overflow",
  "animation",
  "transition",
  "inset",
];

function meets(one: string, other: string): boolean {
  if (one === other) return true;
  const covers = (short: string, long: string) =>
    (SHORTHANDS.includes(short) &&
      long.startsWith(`${short}-`) &&
      !(short === "border" && long.includes("radius"))) ||
    (short === "gap" && (long === "row-gap" || long === "column-gap"));
  return covers(one, other) || covers(other, one);
}

function outside(text: string, cut: RegExp): string[] {
  // Splits only where no bracket is open.
  const parts: string[] = [];
  let depth = 0;
  let part = "";
  for (const letter of text) {
    if (letter === "(" || letter === "[") depth += 1;
    if (letter === ")" || letter === "]") depth -= 1;
    if (depth === 0 && cut.test(letter)) {
      parts.push(part);
      part = "";
    } else part += letter;
  }
  return [...parts, part];
}

const CLASS = /\.([A-Za-z_][\w-]*)/g;

function strengthOf(selector: string): number {
  const bare = selector.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, "");
  const classes =
    bare.match(
      /\.[\w-]+|\[[^\]]*\]|(?<!:):(?!global|local|not|is|has|where)[\w-]+/g,
    )?.length ?? 0;
  const ids = bare.match(/#[\w-]+/g)?.length ?? 0;
  const rest = bare.replace(/\[[^\]]*\]|\.[\w-]+|#[\w-]+|::?[\w-]+/g, "");
  const kinds =
    (rest.match(/(?<![\w-])[a-z][\w-]*/g)?.length ?? 0) +
    (bare.match(/::[\w-]+/g)?.length ?? 0);
  return ids * 10_000 + classes * 100 + kinds;
}

const sheets = new Map<string, Rule[]>();

function rulesOf(sheet: string): Rule[] {
  const known = sheets.get(sheet);
  if (known) return known;
  const text = readFileSync(sheet, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Rule[] = [];
  const open: string[] = [];
  let said = "";
  for (const letter of text) {
    if (letter === "{") {
      open.push(said.trim().replace(/\s+/g, " "));
      said = "";
      continue;
    }
    if (letter !== "}") {
      said += letter;
      continue;
    }
    const head = open.pop() ?? "";
    const body = said;
    said = "";
    if (
      !head ||
      head.startsWith("@") ||
      open.some((up) => /^@keyframes/.test(up))
    )
      continue;
    let from = 0;
    let to = Number.POSITIVE_INFINITY;
    const when: string[] = [];
    for (const up of open) {
      const rest = up
        .replace(/\(min-width:\s*([\d.]+)px\)/g, (_, px: string) => {
          from = Math.max(from, Number(px));
          return "";
        })
        .replace(/\(max-width:\s*([\d.]+)px\)/g, (_, px: string) => {
          to = Math.min(to, Number(px));
          return "";
        })
        .replace(/\band\b/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (up.startsWith("@media") && rest === "@media") continue;
      when.push(up.startsWith("@media") ? rest : up);
    }
    const sets = new Map<string, string>();
    for (const line of outside(body, /;/)) {
      const at = line.indexOf(":");
      if (at < 0) continue;
      const what = line.slice(0, at).trim();
      if (!what.startsWith("--"))
        sets.set(
          what,
          line
            .slice(at + 1)
            .trim()
            .replace(/\s+/g, " "),
        );
    }
    for (const one of outside(head, /,/)) {
      const selector = one.trim();
      const steps = outside(
        selector.replace(/\s*([>+~])\s*/g, " $1"),
        /\s/,
      ).filter(Boolean);
      const own = steps.at(-1) ?? "";
      const local = own.replace(/:global\((?:[^()]|\([^()]*\))*\)/g, "");
      const outer = steps.slice(0, -1).join(" ");
      const plain = local.replace(/:(?:not|has)\((?:[^()]|\([^()]*\))*\)/g, "");
      rules.push({
        sheet,
        selector,
        strength: strengthOf(selector),
        own: [...new Set([...plain.matchAll(CLASS)].map(([, name]) => name))],
        states:
          own
            .replace(CLASS, "")
            .match(/(?<!:):[\w-]+(?:\((?:[^()]|\([^()]*\))*\))?|\[[^\]]*\]/g) ??
          [],
        around: outer ? outer.split(" ") : [],
        aroundClasses: [
          ...outer
            .replace(/:global\((?:[^()]|\([^()]*\))*\)/g, "")
            .replace(/:(?:not|has)\((?:[^()]|\([^()]*\))*\)/g, "")
            .matchAll(CLASS),
        ].map(([, name]) => name),
        part: /::[\w-]+/.exec(own)?.[0] ?? "",
        from,
        to,
        when,
        sets,
      });
    }
  }
  sheets.set(sheet, rules);
  return rules;
}

/** Every set of module classes one className can come out as. */
function outcomes(
  node: ts.Expression | undefined,
  modules: Map<string, string>,
): Name[][] {
  const each = (parts: Name[][][]): Name[][] =>
    parts.reduce<Name[][]>(
      (all, part) =>
        all
          .flatMap((left) => part.map((right) => [...left, ...right]))
          .slice(0, 96),
      [[]],
    );
  if (!node) return [[]];
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node)
  )
    return outcomes(node.expression, modules);
  if (ts.isTemplateExpression(node))
    return each(
      node.templateSpans.map((span) => outcomes(span.expression, modules)),
    );
  if (ts.isConditionalExpression(node))
    return [
      ...outcomes(node.whenTrue, modules),
      ...outcomes(node.whenFalse, modules),
    ];
  if (ts.isBinaryExpression(node)) {
    const sides = [outcomes(node.left, modules), outcomes(node.right, modules)];
    return node.operatorToken.kind === ts.SyntaxKind.PlusToken
      ? each(sides)
      : [[], ...sides[0], ...sides[1]];
  }
  if (ts.isArrayLiteralExpression(node))
    return each(node.elements.map((item) => outcomes(item, modules)));
  if (ts.isCallExpression(node)) {
    // [a, b].filter(Boolean).join(" ")
    if (ts.isPropertyAccessExpression(node.expression))
      return outcomes(node.expression.expression, modules);
    return each(node.arguments.map((item) => outcomes(item, modules)));
  }
  const from =
    ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)
      ? [node.expression.text, node.name.text]
      : ts.isElementAccessExpression(node) &&
          ts.isIdentifier(node.expression) &&
          ts.isStringLiteral(node.argumentExpression)
        ? [node.expression.text, node.argumentExpression.text]
        : null;
  const sheet = from ? modules.get(from[0]) : undefined;
  return from && sheet ? [[{ sheet, module: from[0], name: from[1] }]] : [[]];
}

const within = (few: string[], many: string[]) =>
  few.every((one) => many.includes(one));

/** "It has this" and "it does not have this" never stand together. */
const exclude = (some: string[], others: string[]) =>
  some.some((one) => others.includes(`:not(${one})`)) ||
  others.some((one) => some.includes(`:not(${one})`));

function clashes(path: string): string[] {
  const text = readFileSync(path, "utf8");
  const modules = new Map(
    [...text.matchAll(/import\s+(\w+)\s+from\s+"([^"]+\.module\.css)"/g)].map(
      ([, name, from]) => [name, join(dirname(path), from)] as const,
    ),
  );
  if (new Set(modules.values()).size < 2) return [];
  const file = relative(APP, path).split(sep).join("/");
  const used = (sheet: string, name: string) =>
    [...modules].some(
      ([module, from]) =>
        from === sheet && new RegExp(`\\b${module}\\.${name}\\b`).test(text),
    );
  const found = new Set<string>();
  const look = (names: Name[]) => {
    if (new Set(names.map(({ sheet }) => sheet)).size < 2) return;
    const rules = [...new Set(names.map(({ sheet }) => sheet))].flatMap(
      (sheet) =>
        rulesOf(sheet).filter(
          (rule) =>
            rule.own.length > 0 &&
            rule.own.every((name) =>
              names.some((one) => one.sheet === sheet && one.name === name),
            ) &&
            rule.aroundClasses.every((name) => used(sheet, name)),
        ),
    );
    for (const [index, one] of rules.entries())
      for (const other of rules.slice(index + 1)) {
        if (
          one.sheet === other.sheet ||
          one.strength !== other.strength ||
          one.part !== other.part ||
          exclude(one.states, other.states)
        )
          continue;
        const from = Math.max(one.from, other.from);
        const to = Math.min(one.to, other.to);
        if (from > to) continue;
        const settled = (what: string) =>
          rules.some(
            (rule) =>
              rule.strength > one.strength &&
              rule.part === one.part &&
              rule.from <= from &&
              rule.to >= to &&
              within(rule.when, [...one.when, ...other.when]) &&
              within(rule.states, [...one.states, ...other.states]) &&
              within(rule.around, [...one.around, ...other.around]) &&
              [...rule.sets.keys()].some(
                (set) =>
                  set === what ||
                  (what.startsWith(`${set}-`) && meets(set, what)),
              ),
          );
        const both = [...one.sets].some(([what, value]) =>
          [...other.sets].some(
            ([set, said]) =>
              meets(what, set) &&
              value !== said &&
              !settled(what.length > set.length ? what : set),
          ),
        );
        if (!both) continue;
        const name = (rule: Rule) => {
          const by = names.find(
            (item) => item.sheet === rule.sheet && rule.own.includes(item.name),
          )!;
          return `${by.module}.${by.name}`;
        };
        found.add(`${file}: ${name(one)} x ${name(other)}`);
      }
  };
  const walk = (node: ts.Node) => {
    if (
      ts.isJsxAttribute(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "className" &&
      node.initializer &&
      ts.isJsxExpression(node.initializer)
    )
      for (const names of outcomes(node.initializer.expression, modules))
        look(names);
    ts.forEachChild(node, walk);
  };
  walk(
    ts.createSourceFile(
      path,
      text,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    ),
  );
  return [...found];
}

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      return name === "node_modules" || name === "review-fixture"
        ? []
        : pages(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$|fixture/.test(name)
      ? [path]
      : [];
  });
}

it("leaves no element's look to the order its style sheets load in", () => {
  const found = pages(APP).flatMap(clashes).sort();
  expect(sheets.size).toBeGreaterThan(40);
  expect(found).toEqual(FROZEN);
});
