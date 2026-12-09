"""Who is the superadmin (owner, 10 Dec 2026: "superadmin MCP only for the owner's accounts").

A platform operator (``platform_organisations_manage``) runs the operator tier. The superadmin
tier also needs the person's verified e-mail to be one of the owner's, listed here by SHA-256
of the lower-cased address so the public repository does not print them. Adding someone is a
reviewed code change, never a setting a key could flip.

    python3 -c "import hashlib; print(hashlib.sha256(b'name@example.com').hexdigest())"
"""

from __future__ import annotations

import hashlib

OWNER_EMAIL_SHA256: frozenset[str] = frozenset(
    {
        # The owner's Authority Closers control account.
        "56b991330f55d7ced0af148e9b289218aef0939e6f0a21982c131fb6c4747443",
        # The owner's Estate Autopilots account.
        "2e2494bf6bff8ae5a539ff6b1a7a13fdbe9d4b0ff7846927dc9ba4af6dd14b4e",
    }
)


def is_owner_account(
    email: str | None, verified: bool, *, extra: frozenset[str] = frozenset()
) -> bool:
    if not email or not verified:
        return False
    digest = hashlib.sha256(email.strip().lower().encode("utf-8")).hexdigest()
    return digest in OWNER_EMAIL_SHA256 or digest in extra
