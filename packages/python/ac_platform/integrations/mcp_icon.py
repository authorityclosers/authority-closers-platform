"""Sales XRay's picture as the MCP server introduces itself (``serverInfo.icons``).

The brand's app picture (apps/sales-xray-web/public/icons/icon-512.png) at 96 x 96, inside the
answer: some AI apps show only a picture that comes with it. The files at the end are the same
picture on the address the app reached; the edge serves them there (edge-routes/production.caddy).
"""

from __future__ import annotations

from typing import Any, Final

_PNG_96: Final = (
    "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"
    "RK5CYII="
)


def icons(origin: str | None) -> list[dict[str, Any]]:
    """The picture itself first, then where its larger files are on ``origin``."""
    found: list[dict[str, Any]] = [
        {
            "src": f"data:image/png;base64,{_PNG_96}",
            "mimeType": "image/png",
            "sizes": ["96x96"],
        }
    ]
    if origin is not None and origin.startswith("https://"):
        found += [
            {
                "src": f"{origin}/icons/icon-512.png",
                "mimeType": "image/png",
                "sizes": ["512x512"],
            },
            {"src": f"{origin}/icon.svg", "mimeType": "image/svg+xml", "sizes": ["any"]},
        ]
    return found
