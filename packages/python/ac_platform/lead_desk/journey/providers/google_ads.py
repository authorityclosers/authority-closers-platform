"""Google Ads: offline conversions with enhanced conversions for leads, through Google's
Data Manager API.

(The Google Ads API's own upload is closed to every project that did not use it between
December 2025 and June 2026: developers.google.com/google-ads/api/docs/conversions/upload-offline.)

Google learns best from a few moments that matter: a qualified lead and a customer
(and, for businesses that book meetings or send quotes, those too). Sales XRay makes
the conversion actions in the business's own Ads account ("Sales Xray · Qualified
lead", type Import from clicks) when sending is switched on, and matches the
business's stages to them by meaning.

A lead goes when Google can match it: the Google click id (gclid, gbraid or wbraid)
from a lead form or a website form, and/or the email and phone as SHA-256 (enhanced
conversions for leads). Nothing else leaves Sales XRay, and nothing at all until the
business has said that the people on its forms are told (``CONSENT``): each event then
carries Google's own field for that, ``adUserData: CONSENT_GRANTED``. A visitor who said
no on the website itself is never sent (``providers.refused``). The connection is the
account's own Continue with Google (``connectors/google_ads_api.py``): its refresh
token, sealed on the account's CRM source.

Google answers "accepted" at once and works afterwards, so what it really did with an
event is asked again later (``receipt``).
"""

from __future__ import annotations

import re
import time
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any, Final
from uuid import UUID

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk.connectors import google_ads_api as gads
from ac_platform.lead_desk.journey.model import Stage
from ac_platform.lead_desk.journey.providers import (
    Answer,
    EventOption,
    Spec,
    click_ids,
    event_id,
    hashed_e164,
    hashed_email,
)
from ac_platform.lead_desk.models import Lead, LeadSource

SPEC: Final[Spec] = Spec(
    id="google_ads",
    name="Google Ads",
    brand="googleads",
    naming="action",
    learns=(
        "Google's bidding learns which clicks turn into good leads and customers, "
        "and finds more of them."
    ),
    reaches=(
        "Leads from your Google lead forms and website forms that keep Google's click id, "
        "and any lead with an email or phone (enhanced conversions for leads)."
    ),
    destination="account",
    options=(
        EventOption("qualified_lead", "a qualified lead", ("qualified",)),
        EventOption(
            "booked_appointment", "a booked meeting", ("appointment_booked", "appointment_done")
        ),
        EventOption("requested_quote", "a quote sent", ("proposal", "application")),
        EventOption("converted_lead", "a customer", ("won",)),
    ),
)
# Each option is one conversion action in the business's account.
ACTIONS: Final[dict[str, tuple[str, str]]] = {
    "qualified_lead": ("Sales Xray · Qualified lead", "QUALIFIED_LEAD"),
    "booked_appointment": ("Sales Xray · Booked meeting", "BOOK_APPOINTMENT"),
    "requested_quote": ("Sales Xray · Quote sent", "REQUEST_QUOTE"),
    "converted_lead": ("Sales Xray · Customer", "CONVERTED_LEAD"),
}
DESTINATION: Final[re.Pattern[str]] = re.compile(r"^[0-9]{6,12}$")
# Google has no test code: "test" here checks each upload without counting it.
TEST_CODE: Final[re.Pattern[str]] = re.compile(r"^(check)$")
TIMEOUT: Final[float] = 15.0
DATA_MANAGER: Final[str] = "https://datamanager.googleapis.com/v1"
CONSENT: Final[str] = "consent"  # in the settings' extra: {"at": epoch, "by": person}
MADE_AT: Final[str] = "made_at"  # when this account's newest conversion action was made
# Google drops what comes for a conversion action it made only just now.
NEW_ACTION: Final[int] = 6 * 3600
# Google's reasons worth trying again later, and those only the business can fix.
_RETRY: Final[tuple[str, ...]] = (
    "CONVERSION_ACTION_TOO_RECENTLY_CREATED",
    "DESTINATION_TOO_RECENTLY_CREATED",
    "TOO_RECENT_CLICK",
    "TOO_RECENT_CALL",
    "RESOURCE_EXHAUSTED",
    "DEADLINE_EXCEEDED",
    "INTERNAL_ERROR",
)
_CUSTOMER: Final[tuple[str, ...]] = (
    "ENHANCED_CONVERSIONS_TERMS_NOT_SIGNED",
    "TERMS_AND_CONDITIONS_NOT_SIGNED",
    "NOT_ENABLED_ENHANCED_CONVERSIONS_FOR_LEADS",
    "PROHIBITS_ENHANCED_CONVERSIONS",
    "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
    "SERVICE_DISABLED",
    "INVALID_CONVERSION_ACTION_ID",
    "INVALID_CONVERSION_ACTION_TYPE",
    "DENIED_CONSENT",
    "PERMISSION_DENIED",
)
# An event Google already holds is an event that arrived.
_ALREADY: Final[tuple[str, ...]] = ("DUPLICATE_TRANSACTION_ID", "DUPLICATE_GCLID")


def configured() -> bool:
    return gads.config() is not None


async def _source(db: AsyncSession, tenant_id: UUID, customer_id: str) -> LeadSource | None:
    """The account, while it is on: switched off, Google hears nothing from it."""
    rows = (
        await db.scalars(
            select(LeadSource).where(
                LeadSource.tenant_id == tenant_id, LeadSource.kind == "webhook"
            )
        )
    ).all()
    return next(
        (
            row
            for row in rows
            if row.active
            and gads.is_connector(row)
            and str((row.config or {}).get("customer_id")) == customer_id
        ),
        None,
    )


async def connected_in(db: AsyncSession, tenant_id: UUID, config: Mapping[str, Any]) -> bool:
    """Whether the business connected any Google Ads account with Continue with Google."""
    return bool(await destinations(db, tenant_id, config))


async def destinations(
    db: AsyncSession, tenant_id: UUID, config: Mapping[str, Any]
) -> list[dict[str, str]]:
    """The Google Ads accounts the business connected with Continue with Google."""
    rows = (
        await db.scalars(
            select(LeadSource).where(
                LeadSource.tenant_id == tenant_id, LeadSource.kind == "webhook"
            )
        )
    ).all()
    out = []
    for row in rows:
        if not gads.is_connector(row):
            continue
        account = gads.account_of(row.config or {})
        if account.customer_id:
            name = account.name or account.customer_id
            out.append(
                {
                    "id": account.customer_id,
                    "name": f"{name} (test account)" if account.test else name,
                }
            )
    return out


def suggest(stage: Stage) -> str | None:
    """Google's moment for a stage, by what the stage means. The first stage is left
    out: Google already counts the lead form or website form itself."""
    if stage.kind in ("new", "not_connected", "lost"):
        return None
    for option in SPEC.options:
        if stage.milestone in option.milestones:
            return option.id
    return "converted_lead" if stage.kind == "won" else None


def identity(lead: Lead) -> dict[str, Any] | None:
    found = click_ids(lead.payload)
    who: dict[str, Any] = {"lead_ref": str(lead.id)}
    for name in ("gclid", "gbraid", "wbraid"):
        if name in found:
            who[name] = found[name]
            break
    em, ph = hashed_email(lead.email), hashed_e164(lead.phone)
    if em:
        who["em"] = em
    if ph:
        who["ph"] = ph
    return who if len(who) > 1 else None


def body(
    who: Mapping[str, Any],
    *,
    event_name: str,
    at: datetime,
    settings: Any = None,
) -> dict[str, Any]:
    """One event for Google's Data Manager, and the conversion action it counts for (this
    business's own, made when sending was switched on)."""
    actions = (getattr(settings, "extra", None) or {}).get("actions") or {}
    event: dict[str, Any] = {
        "eventTimestamp": at.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "transactionId": event_id("google_ads", str(who["lead_ref"]), event_name),
        "eventSource": "OTHER",
    }
    # Google matches one click id; it reads contact details only beside a gclid or alone.
    click = next((name for name in ("gclid", "wbraid", "gbraid") if who.get(name)), None)
    if click:
        event["adIdentifiers"] = {click: who[click]}
    if click in (None, "gclid"):
        identifiers = []
        if who.get("em"):
            identifiers.append({"emailAddress": who["em"]})
        if who.get("ph"):
            identifiers.append({"phoneNumber": who["ph"]})
        if identifiers:
            event["userData"] = {"userIdentifiers": identifiers}
    return {"action": str(actions.get(event_name) or ""), "event": event}


def as_event(payload: Mapping[str, Any]) -> tuple[str, dict[str, Any]]:
    """The conversion action's own number and the event. One kept before the Data Manager
    API (a ClickConversion) says the same thing in Google's older words."""
    if isinstance(payload.get("event"), Mapping):
        action, event = str(payload.get("action") or ""), dict(payload["event"])
    else:
        action = str(payload.get("conversionAction") or "")
        people = [item for item in payload.get("userIdentifiers") or [] if isinstance(item, dict)]
        who: dict[str, Any] = {
            "lead_ref": "",
            "em": next((i["hashedEmail"] for i in people if i.get("hashedEmail")), None),
            "ph": next(
                (i["hashedPhoneNumber"] for i in people if i.get("hashedPhoneNumber")), None
            ),
            **{name: payload.get(name) for name in ("gclid", "gbraid", "wbraid")},
        }
        try:
            at = datetime.fromisoformat(str(payload.get("conversionDateTime")))
        except ValueError:
            return "", {}
        event = body(who, event_name="", at=at)["event"]
        event["transactionId"] = str(payload.get("orderId") or "")
    return action.rsplit("/", 1)[-1], event


def _code(name: str) -> str:
    return f"google_{name.lower()}"[:64]


def _reason(text: str) -> tuple[str | None, str]:
    """Google's own reason in an answer, and what it asks of us (retry, customer, never)."""
    for wait, names in (("customer", _CUSTOMER), ("retry", _RETRY)):
        found = next((name for name in names if name in text), None)
        if found:
            return found, wait
    return None, "never"


def read_answer(status: int, data: Any, duration_ms: int) -> Answer:
    """Google's answer to one event: a request id, or an error with its reasons."""
    trace = data.get("requestId") if isinstance(data, Mapping) else None
    if status == 200:
        return Answer(status, None, duration_ms, str(trace)[:64] if trace else None)
    found, wait = _reason(str(data)[:8000])
    if found is None:
        error = data.get("error") if isinstance(data, Mapping) else None
        details = error.get("details") if isinstance(error, Mapping) else None
        said = [
            violation.get("reason")
            for item in (details or [])
            if isinstance(item, Mapping)
            for violation in item.get("fieldViolations") or []
            if isinstance(violation, Mapping)
        ]
        reason = next((item for item in said if isinstance(item, str) and item), None)
        name = reason or (error.get("status") if isinstance(error, Mapping) else None)
        found = str(name) if name else str(status)
    if status >= 500 or status == 429:
        wait = "retry"
    elif status in (401, 403):
        wait = "customer"
    return Answer(status, _code(found), duration_ms, None, wait)


def read_receipt(data: Any) -> Answer | None:
    """What became of an accepted event: counted, refused with Google's reason, or None
    while Google still works on it."""
    rows = data.get("requestStatusPerDestination") if isinstance(data, Mapping) else None
    row = rows[0] if isinstance(rows, list) and rows and isinstance(rows[0], Mapping) else {}
    state = str(row.get("requestStatus") or "")
    if state == "SUCCESS":
        return Answer(200, None, 0)
    if state not in ("FAILED", "PARTIAL_SUCCESS"):
        return None
    counts = (row.get("errorInfo") or {}).get("errorCounts") or []
    text = " ".join(str(item.get("reason")) for item in counts if isinstance(item, Mapping))
    if any(name in text for name in _ALREADY):
        return Answer(200, None, 0)
    found, wait = _reason(text)
    name = found or (text.split(" ")[0] if text else state)
    for prefix in ("PROCESSING_ERROR_REASON_", "PROCESSING_ERROR_"):
        name = name.removeprefix(prefix)
    return Answer(200, _code(name), 0, None, wait)


async def _access(
    db: AsyncSession, tenant_id: UUID, customer_id: str, client: httpx.AsyncClient
) -> tuple[str, str | None] | Answer:
    cfg = gads.config()
    if cfg is None:
        return Answer(None, "not_configured", 0, wait="customer")
    source = await _source(db, tenant_id, customer_id)
    if source is None:
        return Answer(None, "not_connected", 0, wait="customer")
    account = gads.account_of(source.config or {})
    try:
        refresh = gads.unseal(
            cfg.token_key, (source.config or {}).get("token"), customer_id=customer_id, what="token"
        )
        access = await gads.Ads(cfg, client).access_token(refresh)
    except gads.GoogleAdsApiError:
        return Answer(None, "not_connected", 0, wait="customer")
    return access, account.login_customer_id


def _data_headers(access: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {access}", "Accept": "application/json"}


async def send(
    client: httpx.AsyncClient,
    *,
    config: Mapping[str, Any],
    tenant_id: UUID,
    destination: str,
    payload: Mapping[str, Any],
    test_code: str | None,
    db: AsyncSession | None = None,
) -> Answer:
    if db is None:
        return Answer(None, "not_configured", 0, wait="customer")
    action, event = as_event(payload)
    if not action.isdigit() or not event:
        return Answer(None, "google_no_action", 0, wait="customer")
    extra = _saved_extra(config)
    if not isinstance(extra.get(CONSENT), Mapping):
        return Answer(None, "google_consent", 0, wait="customer")
    checking = test_code == "check"
    made_at = extra.get(MADE_AT)
    if not checking and isinstance(made_at, int) and time.time() - made_at < NEW_ACTION:
        return Answer(None, "google_new_action", 0, wait="customer")
    got = await _access(db, tenant_id, destination, client)
    if isinstance(got, Answer):
        return got
    access, login = got
    started = time.monotonic()

    def elapsed() -> int:
        return max(0, round((time.monotonic() - started) * 1000))

    try:
        response = await client.post(
            f"{DATA_MANAGER}/events:ingest",
            headers=_data_headers(access),
            json={
                "destinations": [
                    {
                        "operatingAccount": {"accountType": "GOOGLE_ADS", "accountId": destination},
                        "loginAccount": {
                            "accountType": "GOOGLE_ADS",
                            "accountId": login or destination,
                        },
                        "productDestinationId": action,
                    }
                ],
                "encoding": "HEX",
                "consent": {"adUserData": "CONSENT_GRANTED"},
                "events": [event],
                "validateOnly": checking,
            },
            timeout=TIMEOUT,
        )
    except httpx.TimeoutException:
        return Answer(None, "timeout", elapsed())
    except httpx.HTTPError:
        return Answer(None, "connect_error", elapsed())
    try:
        data = response.json()
    except ValueError:
        data = {}
    return read_answer(int(response.status_code), data, elapsed())


def _saved_extra(config: Mapping[str, Any]) -> Mapping[str, Any]:
    from ac_platform.lead_desk.journey import mapping  # it reads this module

    return mapping.read(config, "google_ads").extra


async def receipt(
    client: httpx.AsyncClient, *, db: AsyncSession, tenant_id: UUID, destination: str, trace: str
) -> Answer | None:
    """Ask Google what became of one accepted event. None: still working, or no answer."""
    got = await _access(db, tenant_id, destination, client)
    if isinstance(got, Answer):
        return None
    try:
        response = await client.get(
            f"{DATA_MANAGER}/requestStatus:retrieve",
            headers=_data_headers(got[0]),
            params={"requestId": trace},
            timeout=TIMEOUT,
        )
        return read_receipt(response.json()) if response.status_code == 200 else None
    except (httpx.HTTPError, ValueError):
        return None


async def prepare(
    db: AsyncSession,
    tenant_id: UUID,
    destination: str,
    client: httpx.AsyncClient,
) -> dict[str, Any]:
    """Find or make this business's Sales XRay conversion actions in the account.
    Returns {"actions": {option: resource name}}, and when any was made just now, since
    when Google knows it ("made_at"); raises GoogleAdsApiError in words."""
    got = await _access(db, tenant_id, destination, client)
    if isinstance(got, Answer):
        raise gads.GoogleAdsApiError("Continue with Google again to send stages to this account.")
    access, login = got
    cfg = gads.config()
    assert cfg is not None
    ads = gads.Ads(cfg, client)
    rows = await ads.search(
        destination,
        "SELECT conversion_action.resource_name, conversion_action.name "
        "FROM conversion_action WHERE conversion_action.type = 'UPLOAD_CLICKS' "
        "AND conversion_action.status = 'ENABLED'",
        access,
        login=login,
    )
    found = {
        str((row.get("conversionAction") or {}).get("name")): str(
            (row.get("conversionAction") or {}).get("resourceName")
        )
        for row in rows
    }
    actions: dict[str, str] = {}
    missing = []
    for option, (name, category) in ACTIONS.items():
        if name in found:
            actions[option] = found[name]
        else:
            missing.append((option, name, category))
    if missing:
        made = await ads._ads(
            "POST",
            f"customers/{destination}/conversionActions:mutate",
            access,
            login=login,
            body={
                "operations": [
                    {
                        "create": {
                            "name": name,
                            "type": "UPLOAD_CLICKS",
                            "category": category,
                            "status": "ENABLED",
                            # Each lead's stage has its own id, so nothing counts twice;
                            # "one per click" refuses the click ids of iPhones.
                            "countingType": "MANY_PER_CLICK",
                        }
                    }
                    for _, name, category in missing
                ]
            },
        )
        results = made.get("results") or []
        for (option, _, _), result in zip(missing, results, strict=False):
            if isinstance(result, Mapping) and result.get("resourceName"):
                actions[option] = str(result["resourceName"])
        return {"actions": actions, MADE_AT: int(time.time())}
    return {"actions": actions}
