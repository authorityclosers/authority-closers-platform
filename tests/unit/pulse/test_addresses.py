"""Pulse's addresses (issue 235, 22 Nov 2026): production's Pulse is the Vitals OS app,
and a sign-in or org link saved under the old address is the same one."""

from __future__ import annotations

from ac_platform.identity.services import provider_issuer_lookup_values
from ac_platform.identity.sign_in_methods import PROVIDER_ISSUERS
from ac_platform.integrations import first_party
from ac_platform.pulse.addresses import (
    PULSE_LEGACY_ISSUER,
    PULSE_PRODUCTION_ISSUER,
    pulse_browser_address,
    pulse_issuer_values,
)


def test_production_pulse_is_the_vitals_os_app() -> None:
    assert PULSE_PRODUCTION_ISSUER == "https://app.vitalsos.ai"
    assert PULSE_PRODUCTION_ISSUER in PROVIDER_ISSUERS["pulse"]
    assert first_party.verified(
        "Pulse", ["https://app.vitalsos.ai/api/v0/sales-xray/callback"], "production"
    )


def test_both_addresses_find_the_same_identities_and_links() -> None:
    both = {PULSE_PRODUCTION_ISSUER, PULSE_LEGACY_ISSUER}
    assert set(pulse_issuer_values(PULSE_PRODUCTION_ISSUER)) == both
    assert set(pulse_issuer_values(PULSE_LEGACY_ISSUER + "/")) == both
    assert set(provider_issuer_lookup_values(PULSE_PRODUCTION_ISSUER)) == both
    assert set(provider_issuer_lookup_values(PULSE_LEGACY_ISSUER)) == both
    # Any other Pulse (staging, dev, a test one) is only itself.
    assert pulse_issuer_values("https://pulse-dev.estateautopilots.com") == (
        "https://pulse-dev.estateautopilots.com",
    )
    assert provider_issuer_lookup_values("https://accounts.google.com") == (
        "https://accounts.google.com",
        "accounts.google.com",
    )


def test_the_browser_goes_to_the_vitals_os_app_not_the_old_pulse_host() -> None:
    """B20 (board 235): Settings > Pulse opened pulse.estateautopilots.com. Pulse's
    discovery still names the old address, so only the browser's address moves."""
    old = f"{PULSE_LEGACY_ISSUER}/oauth/authorize?client_id=sx&state=s%3D1&prompt=consent"
    assert pulse_browser_address(old) == (
        "https://app.vitalsos.ai/oauth/authorize?client_id=sx&state=s%3D1&prompt=consent"
    )
    assert pulse_browser_address("https://PULSE.estateautopilots.com/oauth/authorize") == (
        "https://app.vitalsos.ai/oauth/authorize"
    )
    # Every other Pulse, and anything that only looks like the old host, is unchanged.
    for unchanged in (
        "https://app.vitalsos.ai/oauth/authorize?x=1",
        "https://pulse-staging.estateautopilots.com/oauth/authorize",
        "https://pulse.authorityclosers.com/oauth/authorize",
        "http://pulse.estateautopilots.com/oauth/authorize",
        "https://pulse.estateautopilots.com.example.test/oauth/authorize",
        "https://pulse.example.test/oauth/authorize",
    ):
        assert pulse_browser_address(unchanged) == unchanged
