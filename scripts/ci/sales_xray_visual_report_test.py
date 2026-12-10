"""Regression coverage for provenance, hostile archives and unavailable diffs."""

import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from PIL import Image
from sales_xray_visual_report import (
    choose_baseline,
    dom_findings,
    load_png,
    phone_checks,
    pixel_diff,
    report,
    unpack_baseline,
    verdict,
    verdict_line,
)

SHA = "a" * 40
NAME = "shell-390x844.png"


def archive(entries):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as stream:
        for name, data in entries.items():
            stream.writestr(name, data)
    return buffer.getvalue()


def image_bytes(size=(390, 844)):
    buffer = io.BytesIO()
    Image.new("RGB", size, "white").save(buffer, format="PNG")
    return buffer.getvalue()


class VisualReportTests(unittest.TestCase):
    def test_baseline_requires_green_main_same_sha_and_excludes_current(self):
        good = {
            "id": 1,
            "head_branch": "main",
            "event": "push",
            "conclusion": "success",
            "head_sha": SHA,
            "created_at": "2026-10-03T12:00:00Z",
        }
        newer = {**good, "id": 2, "head_sha": "b" * 40, "created_at": "2026-10-03T13:00:00Z"}
        pr = {**newer, "event": "pull_request", "head_sha": SHA}
        self.assertEqual(choose_baseline([good, newer, pr], {SHA}, "3"), good)
        self.assertIsNone(choose_baseline([good], {SHA}, "1"))
        self.assertIsNone(choose_baseline([good], set(), "3"))

    def test_archive_source_paths_dimensions_and_non_image_files(self):
        receipt = {
            "schema": "ac-sales-xray-visual/1",
            "source_sha": SHA,
            "rows": [{"screenshot": NAME, "capture_status": "measured"}],
        }
        entries = {
            "receipt.json": json.dumps(receipt),
            NAME: image_bytes(),
            "untrusted.js": "never execute or copy",
        }
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            self.assertEqual(unpack_baseline(archive(entries), output, SHA), {NAME})
            self.assertFalse((output / "untrusted.js").exists())
            for hostile in [
                {**entries, "../escaped.png": image_bytes()},
                {**entries, NAME: image_bytes((1, 1))},
                {**entries, "receipt.json": json.dumps({**receipt, "source_sha": "b" * 40})},
            ]:
                with self.assertRaises(ValueError):
                    unpack_baseline(archive(hostile), output, SHA)

    def test_diff_counts_changed_pixel_and_retains_unavailable(self):
        current = Image.new("RGB", (3, 2), "white")
        baseline = current.copy()
        baseline.putpixel((1, 1), (0, 0, 0))
        with tempfile.TemporaryDirectory() as directory:
            result = pixel_diff(current, baseline, Path(directory) / "diff.png")
            self.assertEqual(result["changed_pixels"], 1)
            self.assertAlmostEqual(result["ratio"], 1 / 6)
            mismatch = pixel_diff(
                current, Image.new("RGB", (1, 1)), Path(directory) / "missing.png"
            )
            self.assertEqual(mismatch["status"], "unavailable")
            self.assertIsNone(mismatch["ratio"])

    def test_report_does_not_fabricate_missing_baseline_or_measurements(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output, baseline = root / "output", root / "baseline"
            output.mkdir()
            baseline.mkdir()
            Image.new("RGB", (390, 844), "white").save(output / NAME)
            row = {
                "id": "shell-390x844",
                "screenshot": NAME,
                "capture_status": "measured",
                "overflow_px": None,
                "overflow_count": None,
                "console_error_count": None,
                "uncaught_exception_count": None,
                "axe_critical_count": None,
                "axe_incomplete_count": None,
            }
            (output / "receipt.json").write_text(json.dumps({"source_sha": SHA, "rows": [row]}))
            (baseline / "baseline.json").write_text(
                json.dumps(
                    {"status": "unavailable", "run_id": None, "source_sha": None, "screenshots": []}
                )
            )
            result = report(output, baseline)
            self.assertIsNone(result["rows"][0]["diff"]["ratio"])
            self.assertIsNone(result["rows"][0]["axe_critical_count"])
            self.assertTrue((output / "contact-sheet.png").is_file())
            self.assertIn("unavailable", (output / "report.md").read_text())


class PhoneRenderTests(unittest.TestCase):
    def test_phone_sizes_load_and_a_wrong_size_does_not(self):
        for size in ((360, 780), (393, 851)):
            name = f"shell-{size[0]}x{size[1]}.png"
            self.assertEqual(load_png(image_bytes(size), name).size, size)
        with self.assertRaises(ValueError):
            load_png(image_bytes((390, 844)), "shell-360x780.png")

    def test_phone_dom_checks_reach_the_table_and_missing_ones_say_so(self):
        self.assertEqual(phone_checks({}), "n/a")
        cell = phone_checks(
            {
                "design_edge_mask_count": 1,
                "design_boxed_count": 0,
                "design_dead_row_count": 0,
                "design_label_heading_count": 2,
                "target_under_48_count": 3,
                "hero_contrast_fail_count": 0,
                "raw_value_count": None,
                "text_scale2_overflow_px": 0,
                "text_scale2_clipped_count": 2,
            }
        )
        self.assertIn("mask 1", cell)
        self.assertIn("label 2", cell)
        self.assertIn("raw values unavailable", cell)
        lines = dom_findings(
            [
                {
                    "id": "shell-360x780",
                    "dom_findings": [
                        {"rule": "target-48", "selector": "button.x", "size": "30x30"}
                    ],
                },
                {"id": "shell-1440x900"},
            ]
        )
        self.assertEqual(lines, ["- shell-360x780: target-48 `button.x` 30x30"])


if __name__ == "__main__":
    unittest.main()


class DesktopSwitchTests(unittest.TestCase):
    """BUILD-PLAN S0: the desktop switch frames and the one-line verdict."""

    def test_switch_sizes_load(self):
        for size in ((1280, 800), (1093, 614), (768, 1024)):
            name = f"desk-home-calm-{size[0]}x{size[1]}.png"
            self.assertEqual(load_png(image_bytes(size), name).size, size)
        with self.assertRaises(ValueError):
            load_png(image_bytes((1280, 800)), "desk-home-calm-1280x801.png")

    def test_verdict_counts_phone_classic_calm_and_never_fakes_zero(self):
        def row(width, ui, changed):
            return {
                "viewport": {"width": width, "height": 800},
                "ui": ui,
                "diff": {"changed_pixels": changed},
            }

        rows = [
            row(390, "calm", 3),  # a phone frame with the switch on: still a phone change
            row(768, None, 1),
            row(1440, None, 5),  # an older frame: classic
            row(1280, "classic", 2),
            row(1093, "calm", 9),
            row(1440, "calm", 0),
            row(360, "classic", None),  # no baseline yet
        ]
        counts = verdict(rows)
        self.assertEqual(counts, {"phone": 2, "classic": 2, "calm": 1, "not_compared": 1})
        self.assertEqual(
            verdict_line(counts),
            "phone frames changed: 2 · classic desktop changed: 2 · calm frames changed: 1"
            " · not compared: 1",
        )

    def test_report_prints_the_verdict(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output, baseline = root / "output", root / "baseline"
            output.mkdir()
            baseline.mkdir()
            name = "desk-home-calm-1280x800.png"
            Image.new("RGB", (1280, 800), "white").save(output / name)
            Image.new("RGB", (1280, 800), "black").save(baseline / name)
            row = {
                "id": "desk-home-calm-1280x800",
                "screenshot": name,
                "capture_status": "measured",
                "viewport": {"width": 1280, "height": 800},
                "ui": "calm",
                "overflow_px": 0,
                "overflow_count": 0,
                "console_error_count": 0,
                "uncaught_exception_count": 0,
                "axe_critical_count": 0,
                "axe_incomplete_count": 0,
            }
            (output / "receipt.json").write_text(json.dumps({"source_sha": SHA, "rows": [row]}))
            (baseline / "baseline.json").write_text(
                json.dumps(
                    {
                        "status": "available",
                        "run_id": "1",
                        "source_sha": SHA,
                        "screenshots": [name],
                    }
                )
            )
            result = report(output, baseline)
            self.assertEqual(result["verdict"]["calm"], 1)
            self.assertIn(
                "phone frames changed: 0 · classic desktop changed: 0 · calm frames changed: 1",
                (output / "report.md").read_text(),
            )
