"""Keep website, structured data and outbound message sources on the store route."""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SOURCE = {
    ".py",
    ".js",
    ".mjs",
    ".ts",
    ".tsx",
    ".json",
    ".html",
    ".txt",
    ".mjml",
    ".jinja",
    ".j2",
    ".xml",
    ".webmanifest",
}
DIRECT = re.compile(
    rb"(?:[.]apk\b|sales-xray[-_]android(?:-latest)?\b|sales-xray-apps/releases|"
    rb"/releases/(?:latest/)?download/[^\s]*android|\bANDROID_APK_URL\b|"
    rb"install unknown apps|allow from this source)",
    re.I,
)


def test_pages_metadata_and_email_have_no_direct_android_download() -> None:
    inspected: set[str] = set()
    found: list[str] = []
    for directory in (ROOT / "apps", ROOT / "packages"):
        for parent, dirs, files in directory.walk():
            dirs[:] = [
                d
                for d in dirs
                if not d.startswith(".")
                and d not in {"node_modules", "dist", "out", "coverage", "tests", "__tests__"}
            ]
            for name in files:
                if name.startswith(".") or ".test." in name or ".spec." in name:
                    continue
                path = parent / name
                if path.suffix not in SOURCE or path.is_symlink():
                    continue
                relative = path.relative_to(ROOT).as_posix()
                inspected.add(relative)
                if DIRECT.search(path.read_bytes()):
                    found.append(relative)
    assert "apps/sales-xray-web/app/apps/apps-view.tsx" in inspected
    assert "apps/sales-xray-web/app/leads/phone-app.tsx" in inspected
    assert "apps/sales-xray-web/app/settings/sections.tsx" in inspected
    assert any(name.startswith("packages/python/") and "mail" in name for name in inspected)
    assert not found, sorted(found)
