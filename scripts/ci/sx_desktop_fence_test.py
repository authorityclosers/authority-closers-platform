"""The desktop fence (BUILD-PLAN S0): its CSS and import rules, its negative control, and a
real git diff end to end."""

import io
import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

import sx_desktop_fence as fence


class CssRules(unittest.TestCase):
    def test_wide_media_needs_900_in_every_alternative(self):
        for query in (
            "@media (min-width: 900px)",
            "@media screen and (min-width: 1100px)",
            "@media (min-width: 60em)",
            "@media (width >= 900px)",
            "@media (900px <= width)",
            "@media (min-width: 900px) and (max-width: 1199px)",
        ):
            self.assertTrue(fence.wide_media(fence._norm(query)), query)
        for query in (
            "@media (max-width: 899px)",
            "@media (min-width: 600px)",
            "@media (min-width: 899.9px)",
            "@media (min-width: 900px), print",
            "@media not all and (min-width: 900px)",
            "@media (prefers-color-scheme: dark)",
            "@supports (min-width: 900px)",
        ):
            self.assertFalse(fence.wide_media(fence._norm(query)), query)

    def test_calm_scope_must_cover_every_selector(self):
        ok = fence.Rule((), ':global(html[data-ui="calm"]) .a,[data-ui=calm] .b', "x:y")
        self.assertTrue(fence.fenced(ok))
        mixed = fence.Rule((), ':global(html[data-ui="calm"]) .a,.b', "x:y")
        self.assertFalse(fence.fenced(mixed))
        # A comma inside :is() is not a second selector.
        inner = fence.Rule((), '[data-ui="calm"] :is(.a,.b)', "x:y")
        self.assertTrue(fence.fenced(inner))

    def test_changes_are_compared_as_rules(self):
        old = ".a { color: red }\n@media (max-width: 899px) { .b { gap: 4px } }\n"
        self.assertEqual(fence.css_violations(old, old), [])
        # Reordered and reformatted: no change.
        same = "@media (max-width:899px){.b{gap:4px;}}\n/* x */ .a{color:red;}"
        self.assertEqual(fence.css_violations(old, same), [])
        changed = old.replace("gap: 4px", "gap: 6px")
        found = fence.css_violations(old, changed)
        self.assertEqual({rule.prelude for rule in found}, {".b"})  # removed and added
        wide = old + "@media (min-width: 900px) { .c { gap: 0 } }"
        self.assertEqual(fence.css_violations(old, wide), [])

    def test_strings_and_comments_do_not_confuse_the_parser(self):
        css = '.a::after { content: "}{;" } /* .b { x: y } */ .c { d: e }'
        self.assertEqual([rule.prelude for rule in fence.parse_css(css)], [".a::after", ".c"])


class Imports(unittest.TestCase):
    def test_calm_components_need_the_gate(self):
        self.assertEqual(
            fence.import_violations('import { Rail } from "./calm/rail";'), ["./calm/rail"]
        )
        gated = 'import { Rail } from "./calm/rail";\nconst on = useDesktopUi();'
        self.assertEqual(fence.import_violations(gated), [])
        self.assertEqual(
            fence.import_violations('import { useDesktopUi } from "../shell/calm/desktop-ui";'),
            [],
        )
        self.assertEqual(fence.import_violations('import x from "./calmer";'), [])


class NegativeControl(unittest.TestCase):
    def test_the_real_fence_passes_its_control(self):
        self.assertEqual(fence.negative_control(), [])

    def test_a_fence_that_lets_everything_through_is_caught(self):
        wrong = fence.negative_control(css=lambda old, new: [], code=lambda source: [])
        self.assertEqual(len(wrong), len(fence.BAD_CSS) + len(fence.BAD_CODE))

    def test_a_fence_that_blocks_everything_is_caught(self):
        everything = fence.Rule((), ".x", "")
        wrong = fence.negative_control(css=lambda old, new: [everything], code=lambda source: ["x"])
        self.assertEqual(len(wrong), len(fence.GOOD_CSS) + len(fence.GOOD_CODE))

    def test_main_exits_2_when_the_control_fails(self):
        original = fence.css_violations
        fence.css_violations = lambda old, new: []
        try:
            out = io.StringIO()
            with redirect_stdout(out):
                self.assertEqual(fence.main(["HEAD", "HEAD"]), 2)
            self.assertIn("negative control failed", out.getvalue())
        finally:
            fence.css_violations = original


class GitDiff(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.repo = Path(self.temp.name)
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.email", "fence@example.test")
        self.git("config", "user.name", "Fence test")
        self.write("apps/sales-xray-web/app/leads/list.module.css", ".row { gap: 4px }\n")
        self.write("apps/sales-xray-web/app/leads/list.tsx", "export const L = 1;\n")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "base")
        self.git("checkout", "-q", "-b", "slice")

    def tearDown(self):
        self.temp.cleanup()

    def git(self, *args):
        subprocess.run(  # noqa: S603 - fixed git argv in a temporary repository
            ["git", *args],  # noqa: S607
            cwd=self.repo,
            check=True,
            capture_output=True,
        )

    def write(self, path, text):
        target = self.repo / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)

    def commit(self):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "change")

    def run_fence(self):
        out = io.StringIO()
        with redirect_stdout(out):
            code = fence.main(["main", "HEAD", "--repo", str(self.repo)])
        return code, out.getvalue()

    def test_a_fenced_slice_passes(self):
        self.write(
            "apps/sales-xray-web/app/leads/list.module.css",
            ".row { gap: 4px }\n@media (min-width: 900px) { .row { gap: 8px } }\n"
            ':global(html[data-ui="calm"]) .row { padding: 0 }\n',
        )
        self.write("apps/sales-xray-web/app/shell/calm/rail.module.css", ".rail { width: 1px }")
        self.write(
            "apps/sales-xray-web/app/leads/list.tsx",
            'import { useDesktopUi } from "../shell/calm/desktop-ui";\n'
            'import { Rail } from "../shell/calm/rail";\n'
            "export const L = () => (useDesktopUi() ? Rail : null);\n",
        )
        self.commit()
        code, text = self.run_fence()
        self.assertEqual(code, 0, text)
        self.assertIn("PASS", text)

    def test_a_phone_change_fails_with_the_file_and_selector(self):
        self.write("apps/sales-xray-web/app/leads/list.module.css", ".row { gap: 6px }\n")
        self.write(
            "apps/sales-xray-web/app/leads/list.tsx",
            'import { Rail } from "../shell/calm/rail";\nexport const L = Rail;\n',
        )
        self.commit()
        code, text = self.run_fence()
        self.assertEqual(code, 1, text)
        self.assertIn("list.module.css", text)
        self.assertIn(".row", text)
        self.assertIn("imports ../shell/calm/rail without useDesktopUi()", text)

    def test_tests_and_other_apps_are_out_of_scope(self):
        self.write(
            "apps/sales-xray-web/app/leads/list.test.tsx",
            'import { Rail } from "../shell/calm/rail";\n',
        )
        self.write("apps/web/app/page.module.css", ".x { color: red }\n")
        self.commit()
        self.assertEqual(self.run_fence()[0], 0)

    def test_a_bad_revision_is_refused(self):
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(fence.main(["main;x", "HEAD", "--repo", str(self.repo)]), 2)


if __name__ == "__main__":
    unittest.main()
