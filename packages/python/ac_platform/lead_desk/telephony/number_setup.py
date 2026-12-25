"""A company's own number, set up inside the app: three taps and one paper.

1. The owner or an admin says whether they want a number or have one already. A SIM number
   can't be shown on these calls, so both ways the company gets a new number of its own.
2. They add one paper that names the company (GST, Udyam or incorporation certificate).
3. They tap Start. The rest runs here, and every screen is ours: the company's own account
   at Plivo, the paper sent for checking, the number rented under that paper, its answer
   address set, and calling turned on. Until then every call goes from the seller's SIM.

It shows only where the company's switch is on (``SWITCH``, off for every company; Admin's
``org.set_company_number``). Nothing is sent to Plivo and nothing is rented unless this
environment allows it (``AC_TELEPHONY_PLIVO_SETUP=yes``) and Plivo keys are here; until
then a started set-up waits and says so. Calls to real customers stay blocked by
``policy.place_check`` until the lawyer's yes is on record, number or no number.

Where it stands is one part of the company's Lead Desk settings (``plivo.SETUP_KEY``), so
no new table. The paper is a private file beside the call recordings; the settings keep its
kind, name, size and fingerprint. A subaccount's token is never kept (``plivo.py``).

Each step is safe to run twice: an account, an application, a number or an answer address
that is already there is used again, so a lost answer never rents a second number. Plivo is
asked with no database transaction open; a short claim keeps two servers off one company.
"""

from __future__ import annotations

import hashlib
import json
import os
from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Final, Literal
from uuid import UUID

import anyio
import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.audit.service import AuditRepository
from ac_platform.lead_desk.capture import normalise_phone
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.lead_desk.telephony import policy
from ac_platform.lead_desk.telephony.plivo import SETUP_KEY as KEY
from ac_platform.lead_desk.telephony.plivo import PlivoAccount, PlivoProvider
from ac_platform.lead_desk.telephony.providers import Provider, TelephonyError

events = structlog.get_logger(__name__)

SWITCH: Final = "company_number_on"
RESOURCE: Final = "lead_desk_company_number"
MAX_PAPER: Final = 5 * 1024 * 1024  # Plivo's limit for one file
PAPERS: Final[dict[str, str]] = {
    "gst": "GST certificate",
    "udyam": "Udyam certificate",
    "incorporation": "Certificate of Incorporation",
}
# Where the server does the next thing by itself.
WORKING: Final[tuple[str, ...]] = ("account", "review", "renting", "linking")
CLAIM: Final = timedelta(seconds=90)
FAKE_NUMBER: Final = "+912200000000"

Step = Literal[
    "choose", "paper", "ready", "account", "review", "renting", "linking", "live", "refused", "help"
]


@dataclass(frozen=True, slots=True)
class Setup:
    step: Step = "choose"
    kind: str | None = None  # "new" or "have"
    business: str | None = None
    paper: Mapping[str, Any] | None = None  # type, name, bytes, sha256, content_type
    account: str | None = None  # the company's subaccount id (not a secret)
    compliance_id: str | None = None
    number: str | None = None
    app_id: str | None = None
    reason: str | None = None
    started_at: str | None = None
    live_at: str | None = None
    next_at: str | None = None
    claimed_until: str | None = None


_FIELDS: Final = tuple(Setup.__dataclass_fields__)
_STEPS: Final = frozenset(Step.__args__)  # type: ignore[attr-defined]


def switched_on(config: Mapping[str, Any]) -> bool:
    return config.get(SWITCH) is True


def read(config: Mapping[str, Any]) -> Setup:
    raw = config.get(KEY)
    if not isinstance(raw, Mapping):
        return Setup()
    values = {
        name: raw[name]
        for name in _FIELDS
        if isinstance(raw.get(name), Mapping if name == "paper" else str)
    }
    return Setup(**values) if values.get("step") in _STEPS else Setup()


def as_config(value: Setup) -> dict[str, Any]:
    return {name: found for name in _FIELDS if (found := getattr(value, name)) is not None}


def _at(raw: str | None) -> datetime | None:
    try:
        return datetime.fromisoformat(raw) if raw else None
    except ValueError:
        return None


def paper_kind(content: bytes) -> str | None:
    """What the file really is, from its first bytes: the kinds Plivo reads."""
    if content.startswith(b"%PDF-"):
        return "application/pdf"
    if content.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    return None


def paper_path(root: Path, tenant_id: UUID) -> Path:
    return root / f"{tenant_id}.paper"


async def keep_paper(root: Path, tenant_id: UUID, content: bytes) -> str:
    """The company's paper as one private file; adding it again replaces it."""

    def write() -> None:
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        target = paper_path(root, tenant_id)
        partial = target.with_suffix(".part")
        with os.fdopen(os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "wb") as out:
            out.write(content)
        os.replace(partial, target)

    await anyio.to_thread.run_sync(write)
    return hashlib.sha256(content).hexdigest()


# ----- the settings row --------------------------------------------------------------------


async def row_for(db: AsyncSession, tenant_id: UUID, now: datetime) -> LeadDeskSettings:
    row = await db.get(LeadDeskSettings, tenant_id, with_for_update=True)
    if row is None:
        row = LeadDeskSettings(
            tenant_id=tenant_id, revision=1, config={}, updated_by_person_id=None, updated_at=now
        )
        db.add(row)
    return row


async def set_switch(db: AsyncSession, tenant_id: UUID, on: bool, now: datetime) -> bool:
    """Admin's switch for one company; returns what it was. Its set-up is kept."""
    row = await row_for(db, tenant_id, now)
    before = switched_on(row.config or {})
    if before != on:
        row.config = {**(row.config or {}), SWITCH: on}
        await db.flush()
    return before


async def save(
    db: AsyncSession,
    row: LeadDeskSettings,
    value: Setup,
    *,
    now: datetime,
    person_id: UUID | None = None,
    session_id: UUID | None = None,
    said: str | None = None,
    extra: Mapping[str, Any] | None = None,
) -> None:
    """Keeps where the set-up stands; a change of step is on record, without the paper's
    name, the number or the account."""
    before = read(row.config or {})
    row.config = {**(row.config or {}), **(extra or {}), KEY: as_config(value)}
    await db.flush()
    if said is None and before.step == value.step:
        return
    await AuditRepository(db).append(
        tenant_id=row.tenant_id,
        actor_person_id=person_id,
        actor_type="person" if person_id is not None else "system",
        session_id=session_id,
        action=f"lead_desk.company_number.{said or value.step}.v1",
        resource_type=RESOURCE,
        resource_id=str(row.tenant_id),
        payload={
            "from": before.step,
            "to": value.step,
            "paper": (value.paper or {}).get("type"),
            "paper_sha256": (value.paper or {}).get("sha256"),
        },
        reason="The company number's set-up moved on.",
        now=now,
    )


# ----- the work Plivo does for us ------------------------------------------------------------


def allowed(env: Mapping[str, str] | None = None) -> bool:
    """Whether this environment may send papers to Plivo and rent numbers."""
    env = os.environ if env is None else env
    return (env.get("AC_TELEPHONY_PLIVO_SETUP") or "").strip().lower() == "yes"


def plain_reason(said: str) -> str:
    """Plivo's reason for refusing a paper, as one thing the person can do."""
    text = said.lower()
    if any(word in text for word in ("blur", "crop", "incomplete", "unclear", "readable")):
        return "The photo isn't clear enough. Add the PDF, or a photo of the whole page."
    if any(word in text for word in ("cancel", "inactive", "suspend")):
        return "Government records show this registration isn't active. Add another paper."
    if "expire" in text:
        return "This paper has expired. Download a new copy and add it."
    if "match" in text:
        return "The details don't match government records. Add a new copy from the portal."
    return "This paper wasn't accepted. Add a new copy from the government portal."


def _rows(body: Mapping[str, Any], *names: str) -> list[dict[str, Any]]:
    for name in names:
        found = body.get(name)
        if isinstance(found, list):
            return [item for item in found if isinstance(item, dict)]
    return []


class Refused(Exception):
    """The paper was turned down; the words are for the person."""


class NeedsUs(Exception):
    """Something only our team can sort out."""


@dataclass(frozen=True, slots=True)
class Work:
    """One company's next steps at Plivo."""

    tenant_id: UUID
    provider: PlivoProvider  # not bound to an account
    incoming_url: str
    papers: Path

    @property
    def own(self) -> PlivoAccount | None:
        return self.provider.accounts.own.get(self.tenant_id)

    def main(self) -> PlivoProvider:
        """The account that pays and rents: the company's own, else ours."""
        account = self.own or self.provider.accounts.parent
        if account is None:
            raise NeedsUs("no_account")
        return self.provider.bound(account)

    async def step(self, value: Setup, now: datetime) -> Setup:
        """One step done, or the same step with a later ``next_at``."""
        if value.step == "account":
            return await self._account(value)
        if value.step == "review":
            return await self._review(value, now)
        if value.step == "renting":
            return await self._rent(value, now)
        if value.step == "linking":
            return await self._link(value, now)
        return value

    async def _account(self, value: Setup) -> Setup:
        if self.own is not None:
            # Its own organisation at Plivo: its papers were checked there.
            return replace(value, step="renting")
        main, name = self.main(), f"sx-{self.tenant_id}"
        for offset in range(0, 2000, 20):
            body = await main.request(
                "GET", "/Subaccount/", params={"limit": "20", "offset": str(offset)}
            )
            rows = _rows(body, "objects")
            for row in rows:
                if row.get("name") == name and row.get("auth_id"):
                    return replace(value, step="review", account=str(row["auth_id"]))
            if len(rows) < 20:
                break
        made = await main.request("POST", "/Subaccount/", json={"name": name, "enabled": True})
        account = str(made.get("auth_id") or "")
        if not account.startswith("SA"):
            raise NeedsUs("no_subaccount")
        return replace(value, step="review", account=account)

    async def _review(self, value: Setup, now: datetime) -> Setup:
        main = self.main()
        if value.compliance_id is None:
            return replace(
                value,
                compliance_id=await self._send_paper(main, value),
                next_at=(now + timedelta(minutes=2)).isoformat(),
            )
        body = await main.request("GET", f"/PhoneNumber/Compliance/{value.compliance_id}")
        found = body.get("compliance")
        found = found if isinstance(found, Mapping) else {}
        status = str(found.get("status") or "")
        if status == "accepted":
            return replace(value, step="renting", next_at=None)
        if status == "rejected":
            raise Refused(plain_reason(str(found.get("rejection_reason") or "")))
        if status in {"suspended", "expired"}:
            raise NeedsUs(status)
        return replace(value, next_at=(now + timedelta(minutes=2)).isoformat())

    async def _send_paper(self, main: PlivoProvider, value: Setup) -> str:
        """The paper, sent once: this very paper already with Plivo is used again."""
        paper = value.paper or {}
        # One name for one Start: a lost answer finds the same application, and a paper that
        # was turned down and added again (its name put right, say) is a new one.
        what = json.dumps(
            [paper.get("sha256"), paper.get("type"), value.business, value.started_at]
        )
        alias = f"sx-{self.tenant_id}-{hashlib.sha256(what.encode()).hexdigest()[:12]}"
        there = await main.request(
            "GET",
            "/PhoneNumber/Compliance/",
            params={"alias": alias, "subaccount": value.account or ""},
        )
        for row in _rows(there, "compliances", "objects"):
            if row.get("alias") == alias and row.get("compliance_id"):
                return str(row["compliance_id"])
        needs = await main.request(
            "GET",
            "/PhoneNumber/Compliance/Requirements",
            params={"country_iso": "IN", "number_type": "local", "user_type": "business"},
        )
        gst = paper.get("type") == "gst"
        wanted = next(
            (
                item
                for item in _rows(needs, "document_types")
                if ("gst" in str(item.get("name") or "").lower()) is gst
            ),
            None,
        )
        if wanted is None:
            raise NeedsUs("no_document_type")
        fields: dict[str, str] = {}
        for item in _rows(wanted, "required_fields"):
            if item.get("field_name") == "business_name":
                fields["business_name"] = value.business or ""
            elif item.get("required"):
                raise NeedsUs("more_details")
        content = await anyio.Path(paper_path(self.papers, self.tenant_id)).read_bytes()
        if hashlib.sha256(content).hexdigest() != paper.get("sha256"):
            raise NeedsUs("paper_changed")
        kind = str(paper.get("content_type"))
        ending = {"application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png"}[kind]
        sent = await main.request(
            "POST",
            "/PhoneNumber/Compliance/",
            data={
                "data": json.dumps(
                    {
                        "country_iso": "IN",
                        "number_type": "local",
                        "alias": alias,
                        "subaccount": value.account,
                        "end_user": {
                            "type": "business",
                            "name": value.business,
                            "country": "IN",
                        },
                        "documents": [
                            {
                                "document_type_id": wanted.get("document_type_id"),
                                "data_fields": fields,
                            }
                        ],
                    }
                )
            },
            files={"documents[0].file": (f"certificate.{ending}", content, kind)},
        )
        found = str(sent.get("compliance_id") or "")
        if not found:
            raise NeedsUs("not_filed")
        return found

    async def _rent(self, value: Setup, now: datetime) -> Setup:
        main = self.main()
        params = {"services": "voice", "limit": "20"}
        if self.own is None:
            params["subaccount"] = value.account or ""
        mine = [
            number
            for row in _rows(await main.request("GET", "/Number/", params=params), "objects")
            if (number := normalise_phone(f"+{str(row.get('number') or '').lstrip('+')}"))
            and number.startswith("+91")
        ]
        if mine:
            return replace(value, step="linking", number=mine[0])
        offered = await main.request(
            "GET",
            "/PhoneNumber/",
            params={"country_iso": "IN", "type": "local", "services": "voice", "limit": "5"},
        )
        pick = next(
            (str(row["number"]) for row in _rows(offered, "objects") if row.get("number")), ""
        )
        digits = pick.lstrip("+")
        if not digits.isdigit() or not digits.startswith("91"):
            raise NeedsUs("no_number_free")
        body: dict[str, Any] = {}
        if self.own is None:
            body = {
                "subaccount": value.account,
                "compliance_application_id": value.compliance_id,
            }
        # The next pass finds the number on the account, whatever this answer says, so a
        # lost answer never rents a second one.
        await main.request("POST", f"/PhoneNumber/{digits}/", json=body)
        return replace(value, next_at=(now + timedelta(seconds=15)).isoformat())

    async def _link(self, value: Setup, now: datetime) -> Setup:
        """Calls to the number are answered by our address, so a lead can call back."""
        main = self.main()
        digits = (value.number or "").lstrip("+")
        app_id = value.app_id
        if app_id is None:
            command: dict[str, Any] = {
                "app_name": f"sx-{self.tenant_id}",
                "answer_url": self.incoming_url,
                "answer_method": "POST",
                "hangup_url": self.incoming_url,
                "hangup_method": "POST",
            }
            if self.own is None:
                command["subaccount"] = value.account
            made = await main.request("POST", "/Application/", json=command)
            app_id = str(made.get("app_id") or "")
            if not app_id:
                raise NeedsUs("no_application")
            return replace(value, app_id=app_id)
        await main.request("POST", f"/Number/{digits}/", json={"app_id": app_id})
        return replace(value, step="live", next_at=None, live_at=now.isoformat())


async def advance(
    sessions: async_sessionmaker[AsyncSession],
    provider: Provider | None,
    tenant_id: UUID,
    *,
    incoming_url: Callable[[UUID], str | None],
    papers: Path | None,
    clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    env: Mapping[str, str] | None = None,
) -> None:
    """Does the next steps for one company, one at a time, until it has to wait."""
    fake = provider is not None and provider.name == "fake"
    if not fake and not (isinstance(provider, PlivoProvider) and allowed(env)):
        return
    url = incoming_url(tenant_id)
    if not fake and (url is None or papers is None):
        return
    for _ in range(12):
        now = clock()
        async with sessions() as db, db.begin():
            row = await db.get(LeadDeskSettings, tenant_id, with_for_update=True)
            config = (row.config or {}) if row is not None else {}
            value = read(config)
            claimed, later = _at(value.claimed_until), _at(value.next_at)
            if (
                row is None
                or not switched_on(config)
                or value.step not in WORKING
                or (claimed is not None and claimed > now)
                or (later is not None and later > now)
            ):
                return
            await save(db, row, replace(value, claimed_until=(now + CLAIM).isoformat()), now=now)
        try:
            if fake:
                after = replace(
                    value, step="live", number=FAKE_NUMBER, live_at=now.isoformat(), next_at=None
                )
            else:
                assert isinstance(provider, PlivoProvider) and url and papers is not None
                after = await Work(tenant_id, provider, url, papers).step(value, now)
        except Refused as refused:
            after = replace(
                value, step="refused", reason=str(refused), compliance_id=None, next_at=None
            )
        except NeedsUs as stuck:
            events.warning("lead_desk_company_number_needs_us", why=str(stuck), step=value.step)
            after = replace(value, step="help", next_at=None)
        except TelephonyError as error:
            # Papers still being checked, a busy minute or a lost line: the same step later.
            events.info("lead_desk_company_number_waits", code=error.code, step=value.step)
            wait = timedelta(minutes=30 if error.code in {"refused", "keys"} else 5)
            after = replace(value, next_at=(now + wait).isoformat())
        except BaseException:
            after = replace(value, next_at=(now + timedelta(minutes=5)).isoformat())
            raise
        finally:
            async with sessions() as db, db.begin():
                row = await row_for(db, tenant_id, now)
                current = read(row.config or {})
                if current.step == value.step:  # nobody changed it meanwhile
                    after = replace(after, claimed_until=None)
                    extra = _calling_on(row.config or {}, after) if after.step == "live" else None
                    await save(db, row, after, now=clock(), extra=extra)


def _calling_on(config: Mapping[str, Any], value: Setup) -> dict[str, Any]:
    """The number goes live: calls to leads who asked now go from it, by themselves."""
    calling = replace(policy.read(config), on=True, number=value.number, notice_on=True)
    return {policy.KEY: policy.as_config(calling)}


async def waiting(db: AsyncSession) -> list[UUID]:
    """The companies whose set-up has something to do."""
    step = LeadDeskSettings.config[KEY]["step"].as_string()
    return list(
        (
            await db.scalars(
                select(LeadDeskSettings.tenant_id)
                .where(step.in_(WORKING))
                .order_by(LeadDeskSettings.tenant_id)
                .limit(200)
            )
        ).all()
    )
