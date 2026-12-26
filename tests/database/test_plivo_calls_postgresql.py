"""The company number through Plivo, from its switch to a lead calling back, on PostgreSQL.

Plivo is made up (tests/unit/lead_desk_telephony/made_up_plivo.py); nothing leaves here.
"""

import base64
import hashlib
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select, update

from ac_platform.conversation_intelligence.acquisition_source import NativeUploadPreflight
from ac_platform.conversation_intelligence.models import ConversationRecording
from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk import deletion
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadEvent
from ac_platform.lead_desk.telephony import ledger, number_setup, plivo, providers, service
from ac_platform.lead_desk.telephony.http import install_telephony_http, sign, sign_for
from ac_platform.lead_desk.telephony.pipeline import CLEARED, STORED, Pipeline, attach
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_conversation_worker_postgresql import _wav_one_second_48k
from tests.database.test_lead_desk_postgresql import _organisation
from tests.unit.lead_desk_telephony import made_up_plivo
from tests.unit.lead_desk_telephony.made_up_plivo import MAIN, MAIN_TOKEN, MadeUpPlivo

BASE = "/v1/lead-desk"
WRITE = {"Origin": ORIGIN}
SECRET = "hook-secret"  # noqa: S105 - a stand-in for the test
SELLER, LEAD, STRANGER = "+919800000001", "+919800000002", "+919800000003"
SUB = "SAFICTIONAL00000001"
PAPER = base64.b64encode(b"%PDF-1.7 made up").decode()


@pytest.fixture
def postgres_harness() -> Any:
    plivo.forget()
    yield from cast(Any, _postgres_harness).__wrapped__()


def test_the_company_number_from_its_switch_to_a_lead_calling_back(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    made_up = MadeUpPlivo()
    env = {
        "AC_TELEPHONY_PROVIDER": "plivo",
        "AC_TELEPHONY_PLIVO_AUTH_ID": MAIN,
        "AC_TELEPHONY_PLIVO_AUTH_TOKEN": MAIN_TOKEN,
        "AC_TELEPHONY_WEBHOOK_SECRET": SECRET,
        "AC_TELEPHONY_TEST_NUMBERS": f"{SELLER},{LEAD},{STRANGER}",
    }
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(made_up_plivo, "AUDIO", _wav_one_second_48k())
    accounts = plivo.accounts_from_env(env)
    assert accounts is not None
    provider = plivo.PlivoProvider(accounts, made_up.client())
    monkeypatch.setattr(
        providers, "provider_from_env", lambda env=None, *, environment, client=None: provider
    )

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            tenant = setup.state.tenant_id
            settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_telephony_http(
                setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
            )
            pipeline = Pipeline(
                sessions=setup.sessions,
                runtime=setup.runtime,
                preflight=NativeUploadPreflight(setup.native),
                factory=setup.factory,
                environment="test",
            )
            attach(setup.app, pipeline, lambda: provider)
            member = await seed(setup.engine, tenant_id=tenant, role="member")
            member_token = await _session(setup, member)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:

                def as_(token: str) -> None:
                    client.cookies.set(setup.settings.session_cookie_name, token)

                async def put(path: str, body: dict[str, Any]) -> httpx.Response:
                    return await client.put(f"{BASE}{path}", json=body, headers=WRITE)

                async def post(path: str, body: dict[str, Any]) -> httpx.Response:
                    return await client.post(f"{BASE}{path}", json=body, headers=WRITE)

                async def number() -> dict[str, Any]:
                    return cast(dict[str, Any], (await client.get(f"{BASE}/calling/number")).json())

                async def asks(path: str, form: dict[str, str], account: str = SUB) -> Any:
                    signed = made_up.sign(account, f"{ORIGIN}{path}", form)
                    return await client.post(path, data=form, headers=signed)

                # ----- hidden until the company's switch is on -----
                as_(setup.token)
                assert (await number()) == {
                    **(await number()),
                    "available": False,
                    "number": None,
                    "papers": [],
                }
                assert (await put("/calling/number", {"kind": "new"})).status_code == 404
                assert (await client.get(f"{BASE}/calling")).json()["available"] is False
                async with setup.sessions() as db, db.begin():
                    assert not await number_setup.set_switch(db, tenant, True, datetime.now(UTC))

                # ----- three taps, one paper; only for the people who run the company -----
                assert (await number())["step"] == "choose"
                as_(member_token)
                assert (await put("/calling/number", {"kind": "new"})).status_code == 403
                as_(setup.token)
                early = await post("/calling/number/start", {"mobile": SELLER})
                assert early.status_code == 409 and made_up.asked == []
                assert (await put("/calling/number", {"kind": "new"})).json()["step"] == "paper"
                paper = {"type": "gst", "business": "Made Up Traders", "name": "g.pdf"}
                odd = await put(
                    "/calling/number/paper",
                    {**paper, "data": base64.b64encode(b"<html>hello").decode()},
                )
                assert odd.status_code == 422 and "PDF" in odd.json()["detail"]
                ready = await put("/calling/number/paper", {**paper, "data": PAPER})
                assert ready.status_code == 200, ready.text
                assert ready.json()["step"] == "ready" and PAPER not in ready.text
                kept = number_setup.paper_path(pipeline.root.parent / "company-papers", tenant)
                assert kept.stat().st_mode & 0o077 == 0
                as_(member_token)
                assert (await number())["paper"] is None
                as_(setup.token)

                # Not allowed here yet: it waits, and nothing goes to Plivo.
                started = await post("/calling/number/start", {"mobile": SELLER})
                assert started.status_code == 200, started.text
                assert started.json()["step"] == "working" and made_up.asked == []
                monkeypatch.setenv("AC_TELEPHONY_PLIVO_SETUP", "yes")
                now = datetime.now(UTC)

                async def later(minutes: int) -> None:
                    await number_setup.advance(
                        setup.sessions,
                        provider,
                        tenant,
                        incoming_url=lambda t: (
                            f"{ORIGIN}{BASE}/telephony/plivo/incoming/{t}/number/"
                            f"{sign_for(SECRET, 'incoming', t, 'number')}"
                        ),
                        papers=kept.parent,
                        clock=lambda: now + timedelta(minutes=minutes),
                    )

                async with setup.sessions() as db:
                    assert await number_setup.waiting(db) == [tenant]
                await later(0)
                view = await number()
                assert (view["step"], view["stage"]) == ("working", 1)
                assert view["number"] is None and made_up.numbers == []
                assert (await put("/calling/number", {"kind": "have"})).status_code == 409
                made_up.papers[0]["status"] = "accepted"
                await later(5)
                await later(10)
                view = await number()
                assert (view["step"], view["number"]) == ("live", "+912200000001"), view
                assert "SAFICTIONAL" not in str(view) and "sub-token" not in str(view)
                calling = (await client.get(f"{BASE}/calling")).json()
                assert calling["on"] is True and calling["number"] == "+912200000001"
                # The number that was set up stays; the rest can be saved.
                other_number = await put("/calling", {"on": True, "number": "+912200000009"})
                assert other_number.status_code == 409
                same = await put("/calling", {"on": True, "number": "+912200000001"})
                assert same.status_code == 200, same.text
                assert calling["myMobile"] == SELLER and calling["provider"] == "Plivo"
                async with setup.sessions() as db:
                    row = await db.get(LeadDeskSettings, tenant)
                    assert row is not None and "sub-token" not in str(row.config)

                # ----- a call out: the seller first, then the lead -----
                added = await post(
                    "/leads", {"command_id": str(uuid4()), "name": "Made Up Asha", "phone": LEAD}
                )
                lead_id = UUID(added.json()["lead"]["lead_id"])
                async with setup.sessions() as db, db.begin():
                    await db.execute(
                        update(Lead).where(Lead.id == lead_id).values(source="webhook")
                    )
                placed = await post(f"/leads/{lead_id}/calls/company", {"commandId": str(uuid4())})
                assert placed.status_code == 200, placed.text
                call = UUID(placed.json()["id"])
                sent = made_up.placed[0]
                assert (sent["account"], sent["to"]) == (SUB, SELLER)
                answer = str(sent["answer_url"]).removeprefix(ORIGIN)
                assert answer == (
                    f"{BASE}/telephony/plivo/answer/{tenant}/{call}/"
                    f"{sign_for(SECRET, 'answer', tenant, str(call))}"
                )
                picked = {"CallUUID": "call-1", "CallStatus": "in-progress"}
                # Only Plivo, for this company's account, at this very address.
                assert (await client.post(answer, data=picked)).status_code == 404
                assert (await asks(answer, picked, account=MAIN)).status_code == 404
                wrong = answer.replace("/answer/", "/notice/")
                assert (await asks(wrong, picked)).status_code == 404
                xml = await asks(answer, picked)
                assert xml.status_code == 200 and LEAD in xml.text and "<Record" in xml.text
                assert xml.headers["content-type"].startswith("application/xml")
                notice = (
                    f"{BASE}/telephony/plivo/notice/{tenant}/{call}/"
                    f"{sign_for(SECRET, 'notice', tenant, str(call))}"
                )
                assert notice in xml.text
                heard = await asks(notice, {"CallUUID": "call-1-b"})
                assert "recording-notice-en-v1.wav" in heard.text
                # However Plivo reads it: with GET, what it adds is in the signed address.
                asked = f"{notice}?CallUUID=call-1-b"
                by_get = await client.get(asked, headers=made_up.sign(SUB, f"{ORIGIN}{asked}", {}))
                assert by_get.text == heard.text
                assert (await client.get(asked)).status_code == 404

                # ----- it ends: signed, then asked from Plivo; the recording is kept -----
                made_up.ended(SUB, "call-1", first=95, second=70)
                hook = f"{BASE}/telephony/plivo/status/{tenant}/{call}/{sign(SECRET, tenant, call)}"
                form = {
                    "DialALegUUID": "call-1",
                    "DialBLegUUID": "call-1-b",
                    "RecordingID": "rec-call-1",
                }
                assert (await client.post(hook, data=form)).status_code == 404
                ended = await asks(hook, form)
                assert ended.status_code == 200 and ended.json() == {"call": "final"}, ended.text
                done = (await client.get(f"{BASE}/calls/company/{call}")).json()
                assert done["connected"] is True and done["talkSeconds"] == 70
                async with setup.sessions() as db:
                    mine = await ledger.read(db, tenant, call)
                    assert mine is not None and mine.other_leg == "call-1-b"

                # ----- nobody picks up: the hangup alone names the call, and it ends -----
                rung = await post(f"/leads/{lead_id}/calls/company", {"commandId": str(uuid4())})
                assert rung.status_code == 200, rung.text
                missed = UUID(rung.json()["id"])
                made_up.ended(SUB, "call-0", first=0, second=None, recording=False)
                hook = (
                    f"{BASE}/telephony/plivo/status/{tenant}/{missed}/"
                    f"{sign(SECRET, tenant, missed)}"
                )
                quiet = await asks(hook, {"CallUUID": "call-0", "Event": "Hangup"})
                assert quiet.status_code == 200 and quiet.json() == {"call": "final"}, quiet.text
                async with setup.sessions() as db:
                    over = await ledger.read(db, tenant, missed)
                    assert over is not None and over.sid == "call-0" and over.final
                    assert STORED in await pipeline.events(db, mine)
                assert pipeline.path(tenant, call).read_bytes() == _wav_one_second_48k()
                assert (await asks(answer, picked)).status_code == 404  # over: opens nothing

                # ----- the lead calls back: the seller's phone rings -----
                incoming = str(made_up.apps[0]["answer_url"]).removeprefix(ORIGIN)
                ring = {"CallUUID": "in-1", "From": LEAD[1:], "To": "912200000001"}
                assert (await client.post(incoming, data=ring)).status_code == 404
                back = await asks(incoming, ring)
                assert SELLER in back.text and "<Record" in back.text
                assert back.text.index("<Play>") < back.text.index("<Dial")
                assert (await asks(incoming, ring)).text == back.text  # asked twice, one call
                back_id = service.uuid5(service.NAMESPACE, f"{tenant}:incoming:in-1")
                made_up.ended(SUB, "in-1", first=80, second=60, inbound=True)
                status = (
                    f"{BASE}/telephony/plivo/status/{tenant}/{back_id}/"
                    f"{sign(SECRET, tenant, back_id)}"
                )
                assert (await asks(status, {"DialALegUUID": "in-1"})).json() == {"call": "final"}
                # And one nobody picks up.
                assert SELLER in (await asks(incoming, {**ring, "CallUUID": "in-2"})).text
                missed_id = service.uuid5(service.NAMESPACE, f"{tenant}:incoming:in-2")
                made_up.ended(SUB, "in-2", first=40, second=0, inbound=True, cause=3000)
                status = (
                    f"{BASE}/telephony/plivo/status/{tenant}/{missed_id}/"
                    f"{sign(SECRET, tenant, missed_id)}"
                )
                assert (await asks(status, {"DialALegUUID": "in-2"})).json() == {"call": "final"}
                after = (
                    f"{BASE}/telephony/plivo/after/{tenant}/{missed_id}/"
                    f"{sign_for(SECRET, 'after', tenant, str(missed_id))}"
                )
                assert "call you back" in (await asks(after, {"DialStatus": "no-answer"})).text
                async with setup.sessions() as db:
                    lead = await db.get(Lead, lead_id)
                    assert lead is not None and lead.calls == 2  # out, and the one talked back
                    ways = [
                        event.data.get("direction")
                        for event in await db.scalars(
                            select(LeadEvent)
                            .where(LeadEvent.lead_id == lead_id, LeadEvent.kind == "call")
                            .order_by(LeadEvent.created_at)
                        )
                    ]
                    assert sorted(ways) == ["incoming", "missed", "outgoing"]

                # Someone who is not a lead is told a call back; nobody's phone rings.
                unknown = await asks(incoming, {**ring, "CallUUID": "in-3", "From": STRANGER[1:]})
                assert "<Dial" not in unknown.text and service.NOT_KNOWN[:20] in unknown.text
                assert "call you back" not in unknown.text  # nobody is told, so no promise
                # The lead hung up during the notice: the same address hears it, rings nobody.
                gone = {**ring, "CallUUID": "in-5"}
                assert SELLER in (await asks(incoming, gone)).text
                made_up.ended(SUB, "in-5", first=4, second=None, inbound=True)
                over = await asks(
                    incoming, {**gone, "CallStatus": "completed", "HangupCause": "NORMAL_CLEARING"}
                )
                assert "<Dial" not in over.text and "<Speak" not in over.text
                async with setup.sessions() as db:
                    left = await ledger.read(db, tenant, service.incoming_id(tenant, "in-5"))
                    assert left is not None and left.final and left.lead_answered is False
                # Another company's address and this company's signature don't mix.
                other = uuid4()
                elsewhere = (
                    f"{BASE}/telephony/plivo/incoming/{other}/number/"
                    f"{sign_for(SECRET, 'incoming', other, 'number')}"
                )
                assert (await asks(elsewhere, ring)).status_code == 404

                # ----- the lead is deleted: the recording stays the seller's call -----
                async with setup.sessions() as db, db.begin():
                    found = await deletion.lock(db, tenant, [lead_id])
                    await deletion.remove(db, tenant, found, datetime.now(UTC))
                async with setup.sessions() as db:
                    assert await db.get(Lead, lead_id) is None
                await pipeline.advance(provider, tenant, call)
                assert pipeline.path(tenant, call).exists()
                assert "rec-call-1" in str(made_up.recordings)

                # ----- the seller erases that call: our copy and Plivo's go -----
                sha = hashlib.sha256(_wav_one_second_48k()).hexdigest()
                kept_call = uuid4()
                async with setup.sessions() as db, db.begin():
                    db.add(
                        ConversationRecording(
                            id=kept_call,
                            tenant_id=tenant,
                            person_id=setup.state.person_id,
                            permission_id=setup.state.permission_id,
                            request_key=str(uuid4()),
                            intent_sha256="a" * 64,
                            source_sha256=sha,
                            source_bytes=1024,
                            content_type="audio/wav",
                            source_revision=1,
                            generation=1,
                            state="ready",
                            created_at=datetime.now(UTC),
                        )
                    )
                await pipeline.advance(provider, tenant, call)
                assert pipeline.path(tenant, call).exists()  # still theirs: nothing goes
                async with setup.sessions() as db, db.begin():
                    await db.execute(
                        update(ConversationRecording)
                        .where(ConversationRecording.id == kept_call)
                        .values(state="deleted", deleted_at=datetime.now(UTC))
                    )
                await pipeline.advance(provider, tenant, call)
                assert not pipeline.path(tenant, call).exists()
                assert "rec-call-1'" not in str(made_up.recordings)
                async with setup.sessions() as db:
                    mine = await ledger.read(db, tenant, call)
                    assert mine is not None and CLEARED in await pipeline.events(db, mine)

                # ----- the switch off: hidden again, no call either way -----
                added = await post(
                    "/leads", {"command_id": str(uuid4()), "name": "Made Up Ravi", "phone": LEAD}
                )
                second_id = added.json()["lead"]["lead_id"]
                async with setup.sessions() as db, db.begin():
                    assert await number_setup.set_switch(db, tenant, False, datetime.now(UTC))
                assert (await number())["available"] is False
                refused = await post(
                    f"/leads/{second_id}/calls/company", {"commandId": str(uuid4())}
                )
                assert refused.status_code == 409 and len(made_up.placed) == 2
                shut = await asks(incoming, {**ring, "CallUUID": "in-4"})
                assert "<Dial" not in shut.text
        finally:
            await setup.engine.dispose()

    run(exercise())


@pytest.mark.parametrize("cleared", [False, True])
def test_a_lead_calling_back_is_not_connected_before_the_legal_yes(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, cleared: bool
) -> None:
    from ac_platform.lead_desk.telephony import policy

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            tenant = setup.state.tenant_id
            calling = policy.CallingSettings(
                on=True, number="+912200000001", mobiles={str(setup.state.person_id): SELLER}
            )
            now = datetime.now(UTC)
            async with setup.sessions() as db, db.begin():
                await number_setup.set_switch(db, tenant, True, now)
                row = await number_setup.row_for(db, tenant, now)
                row.config = {**row.config, policy.KEY: policy.as_config(calling)}
            accounts = plivo.PlivoAccounts({tenant: plivo.PlivoAccount(MAIN, MAIN_TOKEN)}, None)
            mine = plivo.PlivoProvider(accounts, MadeUpPlivo().client()).for_company(tenant, {})
            assert mine is not None
            async with setup.sessions() as db, db.begin():
                back = await service.call_back(
                    db,
                    tenant_id=tenant,
                    sid="in-1",
                    caller=LEAD,
                    number="+912200000001",
                    provider=mine,
                    run=policy.Rules("production", frozenset(), frozenset(), cleared),
                    env={},
                    record=True,
                    now=now,
                )
            # Its own account at the calling service: its papers were checked there.
            own = plivo.PlivoProvider(accounts, MadeUpPlivo().client())
            monkeypatch.setattr(
                providers, "provider_from_env", lambda env=None, *, environment, client=None: own
            )
            settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_telephony_http(
                setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
            )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                chosen = await client.put(
                    f"{BASE}/calling/number", json={"kind": "have"}, headers=WRITE
                )
                assert chosen.status_code == 200, chosen.text
                assert chosen.json()["step"] == "ready" and chosen.json()["paper"] is None
            # Not cleared: refused before anyone is looked up. Cleared: only a lead connects.
            assert back.call is None and back.seller is None
            assert back.words == (service.NOT_KNOWN if cleared else service.NOT_ANSWERING)
        finally:
            await setup.engine.dispose()

    run(exercise())
