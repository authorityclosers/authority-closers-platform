"""Sales X-Ray desktop fence (BUILD-PLAN S0, §2.3): the calm desktop never reaches a phone.

    python3 scripts/ci/sx_desktop_fence.py <base> <head>

Between ``base`` and ``head`` (``git diff base...head``) it fails (exit 1) when:

1. a changed stylesheet of the Sales X-Ray web app or the shared UI package (outside a
   ``calm/`` folder) adds, changes or removes a rule that is neither inside an ``@media``
   block that needs at least 900 px (``min-width: 900px`` or wider, every alternative) nor
   scoped, in every selector, to ``[data-ui="calm"]`` (which the pre-paint script sets only
   at 900 px and wider);
2. a file outside ``calm/`` imports a ``calm/`` module, other than the switch itself
   (``calm/desktop-ui``) and the route map, without calling ``useDesktopUi()``.

Before it looks at the diff it runs its negative control: known-bad samples must fail and
known-good samples must pass. If not, the fence itself is broken and it exits 2.
Only file names and rule selectors are printed, never file contents beyond a selector.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from pathlib import Path

WIDE_PX = 900
STYLE_ROOTS = ("apps/sales-xray-web/", "packages/typescript/ui/")
CODE_ROOT = "apps/sales-xray-web/"
# At-rules whose block holds rules (the rest, like @keyframes, are rules themselves).
GROUPS = ("@media", "@supports", "@container", "@layer", "@scope", "@document")
CALM_SCOPE = re.compile(r"""\[data-ui=(?:"calm"|'calm'|calm)\]""")
# The modules under calm/ that anything may import: the switch and the route map.
FREE_CALM = re.compile(r"(?:^|/)calm/(?:desktop-ui(?:\.ts)?|ia-routes\.json)$")
IMPORT = re.compile(
    r"""(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"']+)["']"""
)
TEST_FILE = re.compile(r"\.(test|spec)\.[cm]?[jt]sx?$")


@dataclass(frozen=True)
class Rule:
    """One rule, with the at-rule blocks around it (normalised text)."""

    context: tuple[str, ...]
    prelude: str
    body: str


def _strip_comments(text: str) -> str:
    out, i, quote = [], 0, ""
    while i < len(text):
        char = text[i]
        if quote:
            out.append(char)
            if char == "\\" and i + 1 < len(text):
                out.append(text[i + 1])
                i += 2
                continue
            if char == quote:
                quote = ""
        elif char in "\"'":
            quote = char
            out.append(char)
        elif text.startswith("/*", i):
            end = text.find("*/", i + 2)
            i = len(text) if end < 0 else end + 2
            out.append(" ")
            continue
        else:
            out.append(char)
        i += 1
    return "".join(out)


def _norm(text: str) -> str:
    text = re.sub(r"\s+", " ", text).strip()
    text = re.sub(r"\s*([{};:,<>=+~()])\s*", r"\1", text)
    return text.rstrip(";")


def _blocks(text: str) -> Iterable[tuple[str, str | None]]:
    """(prelude, body) at this level; body None for a statement (@import ...;)."""
    i, start, quote = 0, 0, ""
    while i < len(text):
        char = text[i]
        if quote:
            if char == "\\":
                i += 2
                continue
            if char == quote:
                quote = ""
        elif char in "\"'":
            quote = char
        elif char == ";":
            if text[start:i].strip():
                yield text[start:i], None
            start = i + 1
        elif char == "{":
            depth, j, inner = 1, i + 1, ""
            while j < len(text) and depth:
                c = text[j]
                if inner:
                    if c == "\\":
                        j += 2
                        continue
                    if c == inner:
                        inner = ""
                elif c in "\"'":
                    inner = c
                elif c == "{":
                    depth += 1
                elif c == "}":
                    depth -= 1
                j += 1
            yield text[start:i], text[i + 1 : j - 1]
            i = start = j
            continue
        elif char == "}":
            start = i + 1  # a stray closing brace
        i += 1
    if text[start:].strip():
        yield text[start:], None


def parse_css(text: str) -> list[Rule]:
    rules: list[Rule] = []

    def walk(chunk: str, context: tuple[str, ...]) -> None:
        for prelude, body in _blocks(chunk):
            head = _norm(prelude)
            if body is not None and head.lower().startswith(GROUPS):
                walk(body, (*context, head))
            else:
                rules.append(Rule(context, head, _norm(body) if body is not None else ""))

    walk(_strip_comments(text), ())
    return rules


def _px(number: str, unit: str) -> float:
    return float(number) * (16 if unit in {"em", "rem"} else 1)


def wide_media(prelude: str) -> bool:
    """True when every alternative of an @media query needs at least 900 px."""
    if not prelude.lower().startswith("@media"):
        return False
    query = prelude[len("@media") :].strip().lower()
    if not query:
        return False
    for alternative in query.split(","):
        alternative = alternative.strip()
        if alternative.startswith("not") or " not " in f" {alternative} ":
            return False
        found = [
            _px(n, u) for n, u in re.findall(r"\(min-width:([\d.]+)(px|em|rem)\)", alternative)
        ]
        found += [_px(n, u) for n, u in re.findall(r"\(width>=?([\d.]+)(px|em|rem)\)", alternative)]
        found += [_px(n, u) for n, u in re.findall(r"\(([\d.]+)(px|em|rem)<=?width", alternative)]
        if not found or max(found) < WIDE_PX:
            return False
    return True


def _selectors(prelude: str) -> list[str]:
    parts, depth, cur = [], 0, ""
    for char in prelude:
        if char in "([":
            depth += 1
        elif char in ")]":
            depth -= 1
        if char == "," and depth == 0:
            parts.append(cur)
            cur = ""
        else:
            cur += char
    parts.append(cur)
    return [part.strip() for part in parts if part.strip()]


def fenced(rule: Rule) -> bool:
    if any(wide_media(context) for context in rule.context):
        return True
    if rule.prelude.startswith("@") or not rule.prelude:
        return False
    return all(CALM_SCOPE.search(selector) for selector in _selectors(rule.prelude))


def css_violations(old: str, new: str) -> list[Rule]:
    """Rules added, changed or removed outside the fence (a moved rule is unchanged)."""
    before, after = Counter(parse_css(old)), Counter(parse_css(new))
    changed = list((after - before).elements()) + list((before - after).elements())
    return [rule for rule in changed if not fenced(rule)]


def import_violations(source: str) -> list[str]:
    """calm/ modules a file outside calm/ imports without calling useDesktopUi()."""
    gated = re.search(r"\buseDesktopUi\s*\(", source) is not None
    if gated:
        return []
    return [
        spec
        for spec in IMPORT.findall(source)
        if re.search(r"(?:^|/)calm(?:/|$)", spec) and not FREE_CALM.search(spec)
    ]


# ----- negative control --------------------------------------------------------------------

BAD_CSS = (
    (".a{color:red}", ".a{color:blue}"),
    ("", ".b{margin:0}"),
    (".a{color:red}", ""),
    ("", "@media (min-width: 600px){.a{color:red}}"),
    ("", "@media (min-width: 900px), (max-width: 400px){.a{color:red}}"),
    ("", "@media not all and (min-width: 900px){.a{color:red}}"),
    ("", '.a, :global(html[data-ui="calm"]) .b{color:red}'),
    ("", "@keyframes spin{to{transform:rotate(1turn)}}"),
    ("", ':global(html[data-ui="classic"]) .a{color:red}'),
    ("", "@supports (display:grid){.a{display:grid}}"),
)
GOOD_CSS = (
    ("", "@media (min-width: 900px){.a{color:red}}"),
    ("", "@media (min-width: 1100px){@supports (gap:1px){.x{gap:0}}}"),
    ("", "@media (width >= 56.25rem){.a{color:red}}"),
    ("", ':global(html[data-ui="calm"]) .rail{width:240px}'),
    (".a{color:red}", "/* note */\n.a {\n  color: red;\n}\n"),
    (".a{color:red}\n.b{margin:0}", ".b{margin:0}\n.a{color:red}"),
)
BAD_CODE = (
    'import { Rail } from "./calm/rail";\nexport const X = () => <Rail />;',
    'const Rail = dynamic(() => import("../shell/calm/rail"));',
    'export { Rail } from "./calm/rail";',
)
GOOD_CODE = (
    'import { useDesktopUi } from "./calm/desktop-ui";\nimport { Rail } from "./calm/rail";\n'
    "export const X = () => (useDesktopUi() ? <Rail /> : null);",
    'import { useDesktopUi } from "../shell/calm/desktop-ui";',
    'import map from "./calm/ia-routes.json";',
    'import { calmish } from "./calmness";',
)


def negative_control(
    css: Callable[[str, str], list[Rule]] | None = None,
    code: Callable[[str], list[str]] | None = None,
) -> list[str]:
    """What the fence got wrong on its own samples (empty: it works)."""
    css = css or css_violations
    code = code or import_violations
    wrong = [f"bad CSS passed: {new!r}" for old, new in BAD_CSS if not css(old, new)]
    wrong += [f"good CSS failed: {new!r}" for old, new in GOOD_CSS if css(old, new)]
    wrong += [f"bad import passed: {source!r}" for source in BAD_CODE if not code(source)]
    wrong += [f"good import failed: {source!r}" for source in GOOD_CODE if code(source)]
    return wrong


# ----- the diff ----------------------------------------------------------------------------


def _git(repo: Path, *args: str) -> str:
    return subprocess.run(  # noqa: S603 - fixed git argv, validated revisions
        ["git", *args],  # noqa: S607
        cwd=repo,
        check=True,
        capture_output=True,
        text=True,
    ).stdout


def _show(repo: Path, revision: str, path: str) -> str:
    try:
        return _git(repo, "show", f"{revision}:{path}")
    except subprocess.CalledProcessError:
        return ""


def _calm_path(path: str) -> bool:
    return "/calm/" in f"/{path}"


def check(repo: Path, base: str, head: str) -> list[str]:
    for revision in (base, head):
        if not re.fullmatch(r"[\w./@^~-]{1,200}", revision) or revision.startswith("-"):
            raise ValueError("invalid revision")
    merge_base = _git(repo, "merge-base", base, head).strip()
    names = [
        name
        for name in _git(
            repo, "diff", "--name-only", "--no-renames", "-z", f"{merge_base}..{head}"
        ).split("\0")
        if name
    ]
    problems: list[str] = []
    for path in names:
        if _calm_path(path):
            continue
        if path == "apps/sales-xray-web/app/connect-leads/wizard.module.css":
            # The new full-screen setup route intentionally has phone styles. Each
            # selector must start with a local CSS Modules class.
            for rule in parse_css(_show(repo, head, path)):
                if ":global" in rule.prelude or any(
                    not re.match(r"\.[a-zA-Z_]", selector)
                    for selector in _selectors(rule.prelude)
                ):
                    problems.append(f"{path}: selector can escape the wizard: {rule.prelude}")
            continue
        if path.endswith(".css") and path.startswith(STYLE_ROOTS):
            for rule in css_violations(_show(repo, merge_base, path), _show(repo, head, path)):
                where = " ".join(rule.context)
                problems.append(
                    f"{path}: rule outside @media (min-width: {WIDE_PX}px) or "
                    f'[data-ui="calm"]: {where + " " if where else ""}{rule.prelude[:120]}'
                )
        elif (
            path.startswith(CODE_ROOT)
            and re.search(r"\.[cm]?[jt]sx?$", path)
            and not TEST_FILE.search(path)
        ):
            for spec in import_violations(_show(repo, head, path)):
                problems.append(f"{path}: imports {spec} without useDesktopUi()")
    return problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("base")
    parser.add_argument("head")
    parser.add_argument("--repo", type=Path, default=Path.cwd())
    args = parser.parse_args(argv)
    wrong = negative_control()
    if wrong:
        print("sx_desktop_fence: the negative control failed, the fence is broken:")
        for line in wrong:
            print(f"  {line}")
        return 2
    try:
        problems = check(args.repo, args.base, args.head)
    except (ValueError, subprocess.CalledProcessError) as error:
        print(f"sx_desktop_fence: cannot read the diff ({type(error).__name__})")
        return 2
    if problems:
        print(f"sx_desktop_fence: FAIL, {len(problems)} change(s) can reach a phone:")
        for line in problems:
            print(f"  {line}")
        return 1
    print("sx_desktop_fence: PASS (negative control ok; nothing outside the 900 px fence)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
