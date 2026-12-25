"""PostgreSQL proof (12 Dec 2026): one Sales XRay account, several emails.

Settings -> Sign-in methods adds an email only after a code sent to it is typed back; the
address then signs in with a code like the main one and can be removed. An address that is
someone else's is refused. people.merge folds one person into another (memberships, leads,
routing rules, sign-ins, the old email as a second sign-in), refuses production without a
snapshot, and admin.undo puts everything back."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import Session

from ac_platform.admin_actions.core import ActionError, Caller
from ac_platform.admin_actions.runner import LIMITS, run
from ac_platform.http.auth import install_identity_http
from ac_platform.http.problem import register_problem_handlers
from ac_platform.http.routes import RouteContext
from ac_platform.http.routes.sign_in_methods import install as install_sign_in_methods
from ac_platform.identity.application import AsyncIdentityApplication
from ac_platform.identity.email_login import (
    EMAIL_LOGIN_RESEND_AFTER,
    EmailLoginCodeService,
    decrypt_email_login_code,
)
from ac_platform.identity.models import (
    EmailLoginCode,
    Person,
    PersonEmail,
    PersonMerge,
    ProviderIdentity,
)
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.lead_desk.models import Lead, LeadDeskSettings
from ac_platform.outbox.models import OutboxEvent
from ac_platform.tenancy.models import Membership, Tenant
from tests.integration.test_password_identity_http_postgresql import _Harness, _run_async
from tests.integration.test_password_identity_http_postgresql import (
    postgres_harness as _postgres_harness,
)
from tests.integration.test_sales_xray_provider_sign_in_postgresql import (
    SALES_ORIGIN,
    _settings,
)

GOOGLE = "https://accounts.google.com"
REASON = "MSI-1 fictional duplicate account"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[_Harness]:
    yield from _postgres_harness.__wrapped__()


def _person(harness: _Harness, *, verified: bool = True, label: str = "person") -> UUID:
    person_id = uuid4()
    at = datetime(2026, 9, 1, tzinfo=UTC)
    with Session(harness.engine) as database, database.begin():
        database.add(
            Person(
                id=person_id,
                email=f"{label}-{person_id.hex}@example.test",
                email_verified_at=at if verified else None,
                consent_version="v1",
                consented_at=at,
            )
        )
    return person_id


def _tenant(harness: _Harness) -> UUID:
    tenant_id = uuid4()
    with Session(harness.engine) as database, database.begin():
        database.add(Tenant(id=tenant_id, slug=f"sx-msi-{tenant_id.hex}", name="Synthetic"))
    return tenant_id


async def _post(
    harness: _Harness,
    *,
    tenant_id: UUID,
    person_id: UUID,
    path: str,
    body: dict[str, Any] | None = None,
    age: timedelta = timedelta(minutes=1),
    method: str = "POST",
) -> httpx.Response:
    engine = create_async_engine(harness.schema_url, pool_pre_ping=True)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    settings = _settings(harness, tenant_id=tenant_id)
    try:
        async with sessions() as database, database.begin():
            issued = await AsyncIdentityApplication(
                database, token_pepper=settings.session_token_pepper.get_secret_value()
            ).issue_authenticated_session(person_id, user_agent="test", ip_address=None)
            await database.execute(
                update(IdentitySession)
                .where(IdentitySession.id == issued.metadata.id)
                .values(created_at=datetime.now(UTC) - age)
            )
        application = FastAPI()
        register_problem_handlers(application)
        require_actor = install_identity_http(application, settings=settings, sessions=sessions)
        install_sign_in_methods(
            application,
            RouteContext(settings=settings, require_actor=require_actor, sessions=sessions),
        )
        transport = httpx.ASGITransport(app=application, client=("127.0.0.1", 12345))
        async with httpx.AsyncClient(
            transport=transport,
            base_url=SALES_ORIGIN,
            cookies={settings.session_cookie_name: issued.token},
        ) as client:
            return await client.request(method, path, headers={"origin": SALES_ORIGIN}, json=body)
    finally:
        await engine.dispose()


def _sent_code(harness: _Harness, *, tenant_id: UUID) -> str:
    """The code the mail worker would send (read from the outbox, never typed by a person)."""

    settings = _settings(harness, tenant_id=tenant_id)
    with Session(harness.engine) as database:
        notice = database.scalar(
            select(OutboxEvent)
            .where(OutboxEvent.aggregate_type == "email_login_code")
            .order_by(OutboxEvent.created_at.desc())
            .limit(1)
        )
        assert notice is not None
        challenge = database.get(EmailLoginCode, notice.aggregate_id)
        assert challenge is not None
        return decrypt_email_login_code(
            settings.email_challenge_secret.get_secret_value(),
            challenge,
            generation_id=UUID(notice.payload["generation_id"]),
        )


def _rows(harness: _Harness, person_id: UUID) -> list[PersonEmail]:
    with Session(harness.engine) as database:
        return list(database.scalars(select(PersonEmail).where(PersonEmail.person_id == person_id)))


def test_an_email_is_added_only_with_its_code_then_signs_in_and_is_removed(
    postgres_harness: _Harness,
) -> None:
    tenant_id = _tenant(postgres_harness)
    person_id = _person(postgres_harness)
    second = f"second-{uuid4().hex}@example.test"
    added = _run_async(
        _post(
            postgres_harness,
            tenant_id=tenant_id,
            person_id=person_id,
            path="/v1/me/sign-in-methods/emails/add",
            body={"email": second.upper()},
        )
    )
    assert added.status_code == 202, added.text
    assert added.json()["pending"] == second
    [pending] = _rows(postgres_harness, person_id)
    assert pending.email == second and pending.verified_at is None

    # A pending address does not sign in.
    listing = _run_async(
        _post(
            postgres_harness,
            tenant_id=tenant_id,
            person_id=person_id,
            path="/v1/me/sign-in-methods",
            method="GET",
        )
    )
    emails = {row["email"]: row for row in listing.json()["email_addresses"]}
    assert emails[second]["pending"] is True and emails[second]["signs_in"] is False

    code = _sent_code(postgres_harness, tenant_id=tenant_id)
    wrong = "000000" if code != "000000" else "111111"
    refused = _run_async(
        _post(
            postgres_harness,
            tenant_id=tenant_id,
            person_id=person_id,
            path="/v1/me/sign-in-methods/emails/confirm",
            body={"email": second, "code": wrong},
        )
    )
    assert refused.status_code == 400 and refused.json()["detail"]["code"] == "wrong_code"
    confirmed = _run_async(
        _post(
            postgres_harness,
            tenant_id=tenant_id,
            person_id=person_id,
            path="/v1/me/sign-in-methods/emails/confirm",
            body={"email": second, "code": code},
        )
    )
    assert confirmed.status_code == 200, confirmed.text
    [linked] = _rows(postgres_harness, person_id)
    assert linked.verified_at is not None and linked.source == "added"

    # The address now signs in to the same person with an email code.
    async def sign_in() -> UUID | None:
        engine = create_async_engine(postgres_harness.schema_url, pool_pre_ping=True)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        secret = _settings(
            postgres_harness, tenant_id=tenant_id
        ).email_challenge_secret.get_secret_value()
        try:
            async with sessions() as database, database.begin():
                service = EmailLoginCodeService(database, challenge_secret=secret)
                # Past the resend wait that the Settings code started.
                later = datetime.now(UTC) + EMAIL_LOGIN_RESEND_AFTER + timedelta(seconds=1)
                issued = await service.begin(
                    email=second,
                    consent_accepted=False,
                    submitted_consent_version=None,
                    required_consent_version="v1",
                    now=later,
                )
                assert issued is not None
                challenge = await database.get(EmailLoginCode, issued.challenge_id)
                assert challenge is not None
                typed = decrypt_email_login_code(
                    secret, challenge, generation_id=issued.generation_id
                )
                verified = await service.verify(
                    email=second, code=typed, required_consent_version="v1", now=later
                )
                return verified.person.id if verified.person else None
        finally:
            await engine.dispose()

    assert _run_async(sign_in()) == person_id

    removed = _run_async(
        _post(
            postgres_harness,
            tenant_id=tenant_id,
            person_id=person_id,
            path=f"/v1/me/sign-in-methods/emails/{linked.id}/remove",
        )
    )
    assert removed.status_code == 200, removed.text
    assert _rows(postgres_harness, person_id) == []


@pytest.mark.parametrize("case", ["someone-elses", "stale-session"])
def test_adding_an_email_is_refused(postgres_harness: _Harness, case: str) -> None:
    tenant_id = _tenant(postgres_harness)
    person_id = _person(postgres_harness)
    other = _person(postgres_harness, label="other")
    with Session(postgres_harness.engine) as database:
        other_email = database.get(Person, other).email  # type: ignore[union-attr]
    email = other_email if case == "someone-elses" else f"fresh-{uuid4().hex}@example.test"
    age = timedelta(minutes=1) if case == "someone-elses" else timedelta(minutes=30)
    response = _run_async(
        _post(
            postgres_harness,
            tenant_id=tenant_id,
            person_id=person_id,
            path="/v1/me/sign-in-methods/emails/add",
            body={"email": email},
            age=age,
        )
    )
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == (
        "in_use" if case == "someone-elses" else "fresh_sign_in"
    )
    assert _rows(postgres_harness, person_id) == []


class _Production:
    """The test settings, seen as production (the runner reads only ``environment``)."""

    def __init__(self, settings: Any) -> None:
        self._settings = settings

    environment = "production"

    def __getattr__(self, name: str) -> Any:
        return getattr(self._settings, name)


def test_merge_moves_everything_refuses_production_without_a_snapshot_and_undoes(
    postgres_harness: _Harness,
) -> None:
    LIMITS.reset()
    tenant_id = _tenant(postgres_harness)
    boss = _person(postgres_harness, label="boss")
    keep = _person(postgres_harness, label="keep")
    merged = _person(postgres_harness, verified=False, label="hr")
    lead_id = uuid4()
    now = datetime.now(UTC)
    with Session(postgres_harness.engine) as database, database.begin():
        merged_email = database.get(Person, merged).email  # type: ignore[union-attr]
        database.add(Membership(tenant_id=tenant_id, person_id=merged, role="member"))
        database.flush()
        database.add(
            Lead(
                id=lead_id,
                tenant_id=tenant_id,
                revision=1,
                source="manual",
                payload={},
                name="Fictional Lead",
                stage="new",
                owner_person_id=merged,
                assigned_at=now,
                attempts=0,
                calls=0,
                repeats=0,
                test_data=True,
                created_at=now,
                updated_at=now,
            )
        )
        database.add(
            LeadDeskSettings(
                tenant_id=tenant_id,
                revision=1,
                config={"routing_rules": [{"id": "r1", "give_to": [str(merged)]}]},
                updated_at=now,
            )
        )
        database.add(ProviderIdentity(person_id=merged, issuer=GOOGLE, subject=f"g-{merged.hex}"))
    settings = _settings(postgres_harness, tenant_id=tenant_id)
    with Session(postgres_harness.engine) as database, database.begin():
        # Platform-wide admin actions are audited in the operations workspace's chain.
        database.add(
            Tenant(
                id=settings.operations_tenant_id,
                slug=f"sx-msi-ops-{settings.operations_tenant_id.hex}",
                name="Synthetic Operations",
            )
        )
    caller = Caller(person_id=boss, tier="superadmin", channel="cli")
    payload = {"keep_person_id": str(keep), "merge_person_id": str(merged)}

    def state() -> dict[str, Any]:
        with Session(postgres_harness.engine) as database:
            lead = database.get(Lead, lead_id)
            config = database.get(LeadDeskSettings, tenant_id)
            person = database.get(Person, merged)
            assert lead is not None and config is not None and person is not None
            return {
                "lead": lead.owner_person_id,
                "rule": config.config["routing_rules"][0]["give_to"],
                "memberships": sorted(
                    (str(row.person_id), row.status)
                    for row in database.scalars(
                        select(Membership).where(Membership.tenant_id == tenant_id)
                    )
                ),
                "google": database.scalar(
                    select(ProviderIdentity.person_id).where(
                        ProviderIdentity.subject == f"g-{merged.hex}"
                    )
                ),
                "emails": [(row.email, row.source) for row in _rows(postgres_harness, keep)],
                "merged": (
                    person.status,
                    getattr(database.get(PersonMerge, merged), "into_person_id", None),
                ),
            }

    async def go(
        name: str, data: dict[str, Any], *, apply: bool, rid: str, on: Any = settings
    ) -> dict[str, Any]:
        engine = create_async_engine(postgres_harness.schema_url, pool_pre_ping=True)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as database, database.begin():
                return await run(
                    database,
                    caller,
                    name,
                    data,
                    apply=apply,
                    reason=REASON,
                    request_id=rid,
                    settings=on,
                )
        finally:
            await engine.dispose()

    before = state()
    dry = _run_async(go("people.merge", payload, apply=False, rid="m0"))
    assert dry["dry_run"] is True and dry["rows"] > 0
    assert state() == before

    with pytest.raises(ActionError) as refused:
        _run_async(go("people.merge", payload, apply=True, rid="m1", on=_Production(settings)))
    assert refused.value.status == 428 and refused.value.code == "snapshot_required"
    assert state() == before

    applied = _run_async(go("people.merge", payload, apply=True, rid="m2"))
    after = state()
    assert after["lead"] == keep
    assert after["rule"] == [str(keep)]
    assert (str(keep), "active") in after["memberships"]
    assert (str(merged), "inactive") in after["memberships"]
    assert after["google"] == keep
    assert after["emails"] == [(merged_email, "merge")]
    assert after["merged"] == ("suspended", keep)

    # Meanwhile the kept person became an owner: the undo would end that membership, and with
    # it perhaps the only owner, so it is refused and changes nothing.
    def kept_role(role: str) -> None:
        with Session(postgres_harness.engine) as database, database.begin():
            database.get(Membership, (tenant_id, keep)).role = role  # type: ignore[union-attr]

    kept_role("owner")
    with pytest.raises(ActionError) as owns:
        _run_async(go("admin.undo", {"run_id": applied["run_id"]}, apply=True, rid="u0"))
    assert owns.value.status == 409 and owns.value.code == "kept_person_owns"
    assert state() == after
    kept_role("member")

    _run_async(go("admin.undo", {"run_id": applied["run_id"]}, apply=True, rid="u1"))
    undone = state()
    assert undone["lead"] == merged
    assert undone["rule"] == [str(merged)]
    assert (str(merged), "active") in undone["memberships"]
    assert undone["google"] == merged
    assert undone["emails"] == []
    assert undone["merged"] == ("active", None)
