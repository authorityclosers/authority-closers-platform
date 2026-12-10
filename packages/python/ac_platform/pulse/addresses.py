"""Pulse's addresses (issue 235, owner 22 Nov 2026: the Pulse button opened
pulse.estateautopilots.com, not the Vitals OS app).

Production's Pulse is the Vitals OS app at ``PULSE_PRODUCTION_ISSUER``: the
default issuer when ``AC_PULSE_ISSUER`` is not set there, and so where "Sign in
with Pulse" and "Connect your Pulse org" go. The same Pulse (the same accounts and
subjects) answered at the old address, so a sign-in or org link saved under either
address is the same one (``PULSE_ISSUER_ALIASES``).

Pulse still names the old address as its issuer (its discovery document says so even
when read at the Vitals OS app), so production keeps ``AC_PULSE_ISSUER`` on it and the
authorize address Pulse publishes is on the old host. A person's browser is still sent
to the Vitals OS app (``pulse_browser_address``, B20, 10 Dec 2026): the same Pulse
answers the same authorize page there, where their Vitals OS sign-in already is.
"""

from __future__ import annotations

from typing import Final
from urllib.parse import urlsplit, urlunsplit

PULSE_PRODUCTION_ISSUER: Final = "https://app.vitalsos.ai"
PULSE_LEGACY_ISSUER: Final = "https://pulse.estateautopilots.com"
PULSE_ISSUER_ALIASES: Final = (PULSE_PRODUCTION_ISSUER, PULSE_LEGACY_ISSUER)


def pulse_issuer_values(issuer: str) -> tuple[str, ...]:
    """Every address one Pulse issuer has answered at (itself when it has no other)."""
    value = issuer.rstrip("/")
    return PULSE_ISSUER_ALIASES if value in PULSE_ISSUER_ALIASES else (value,)


def pulse_browser_address(url: str) -> str:
    """The address a person's browser opens at Pulse: an address on the old Pulse host
    moves to the Vitals OS app (same path and query); any other address is unchanged."""
    parts = urlsplit(url)
    legacy = urlsplit(PULSE_LEGACY_ISSUER)
    if parts.scheme != legacy.scheme or parts.netloc.lower() != legacy.netloc:
        return url
    return urlunsplit(parts._replace(netloc=urlsplit(PULSE_PRODUCTION_ISSUER).netloc))
