"""The staff email about renewal stops a payment provider hasn't confirmed for a day.

``renewal_stops`` queues it, at most once a day; the worker and the email adapter load this
light module. It carries a count and dates only: the customers are in Admin.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any

from ac_platform.outbox.models import Job
from ac_platform.outbox.repository import OutboxJobRoute
from ac_platform.providers.ports import EmailMessage, PermanentProviderError

TEMPLATE = "billing-renewal-stops"
EVENT = "billing.renewal_stops.late.v1"
JOB = "email.billing_renewal_stops.v1"
EMAIL_TO = "admin@authorityclosers.com"
ADMIN_PATH = "/platform"
ROUTE = OutboxJobRoute(
    job_kind=JOB,
    required_payload_keys=frozenset({"day", "waiting", "since"}),
)
_DAY = re.compile(r"20[0-9]{2}-[01][0-9]-[0-3][0-9]")


def checked(variables: Mapping[str, Any]) -> dict[str, Any]:
    """The alert's facts, or a permanent refusal."""

    waiting, day, since = (variables.get(key) for key in ("waiting", "day", "since"))
    if type(waiting) is not int or not 1 <= waiting <= 1_000_000:
        raise PermanentProviderError("renewal stops count is invalid")
    if not all(isinstance(item, str) and _DAY.fullmatch(item) for item in (day, since)):
        raise PermanentProviderError("renewal stops dates are invalid")
    return {"day": day, "waiting": waiting, "since": since}


def resolve_message(settings: Any, job: Job, *, provider_key: str) -> EmailMessage:
    if job.kind != JOB:
        raise PermanentProviderError("renewal stops route is unavailable")
    values = checked(ROUTE.normalize_payload(job.payload))
    return EmailMessage(
        to=EMAIL_TO,
        template=TEMPLATE,
        template_version=1,
        idempotency_key=provider_key,
        communication_class="verification_security",
        variables={
            "first_name": "team",
            "action_link": f"{str(settings.admin_app_url).rstrip('/')}{ADMIN_PATH}",
            **values,
        },
    )


__all__ = ["EMAIL_TO", "EVENT", "JOB", "ROUTE", "TEMPLATE", "checked", "resolve_message"]
