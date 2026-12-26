"""The company number's set-up, step by step against a made-up Plivo (no database)."""

import asyncio
import hashlib
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

import pytest

from ac_platform.http.request_limits import request_body_limit
from ac_platform.lead_desk.telephony import number_setup as setup
from ac_platform.lead_desk.telephony import plivo, providers
from tests.unit.lead_desk_telephony.made_up_plivo import (
    MAIN,
    MAIN_TOKEN,
    OWN,
    OWN_TOKEN,
    MadeUpPlivo,
)

ONE, TWO = UUID(int=1), UUID(int=2)
NOW = datetime(2026, 12, 25, 9, 0, tzinfo=UTC)
PAPER = b"%PDF-1.7 made up"
INCOMING = "https://salesxray.example/v1/lead-desk/telephony/plivo/incoming/t/number/m"
STARTED = setup.Setup(
    step="account",
    kind="new",
    business="Made Up Traders",
    paper={
        "type": "gst",
        "name": "gst.pdf",
        "bytes": len(PAPER),
        "sha256": hashlib.sha256(PAPER).hexdigest(),
        "content_type": "application/pdf",
    },
)


@pytest.fixture(autouse=True)
def _forget() -> None:
    plivo.forget()


def work(made_up: MadeUpPlivo, tenant: UUID, papers: Path) -> setup.Work:
    accounts = plivo.accounts_from_env(
        {
            "AC_TELEPHONY_PLIVO_ACCOUNTS": f"{ONE}:{OWN}:{OWN_TOKEN}",
            "AC_TELEPHONY_PLIVO_AUTH_ID": MAIN,
            "AC_TELEPHONY_PLIVO_AUTH_TOKEN": MAIN_TOKEN,
        }
    )
    assert accounts is not None
    asyncio.run(setup.keep_paper(papers, tenant, PAPER))
    return setup.Work(tenant, plivo.PlivoProvider(accounts, made_up.client()), INCOMING, papers)


def go(job: setup.Work, value: setup.Setup, *, until: str, most: int = 12) -> setup.Setup:
    now = NOW
    for _ in range(most):
        if value.step == until:
            return value
        value = asyncio.run(job.step(value, now))
        now += timedelta(minutes=3)
    raise AssertionError(value)


def test_a_clients_number_from_paper_to_answer_address(tmp_path: Path) -> None:
    made_up = MadeUpPlivo()
    job = work(made_up, TWO, tmp_path)
    waiting = go(job, STARTED, until="review")
    waiting = asyncio.run(job.step(waiting, NOW))
    assert waiting.account == "SAFICTIONAL00000001" and waiting.compliance_id == "paper-1"
    sent = made_up.papers[0]
    assert sent["subaccount"] == waiting.account and PAPER in sent["raw"]
    assert sent["data"]["documents"][0]["document_type_id"] == "type-gst"
    assert asyncio.run(job.step(waiting, NOW)).step == "review"  # still being checked
    assert made_up.numbers == []  # nothing is rented before the yes
    sent["status"] = "accepted"
    live = go(job, waiting, until="live")
    assert live.number == "+912200000001" and live.app_id == "app-1"
    assert made_up.numbers == [
        {
            "number": "912200000001",
            "account": MAIN,
            "subaccount": waiting.account,
            "papers": "paper-1",
            "app_id": "app-1",
        }
    ]
    assert made_up.apps[0]["answer_url"] == made_up.apps[0]["hangup_url"] == INCOMING


def test_steps_run_twice_make_nothing_twice(tmp_path: Path) -> None:
    made_up = MadeUpPlivo()
    job = work(made_up, TWO, tmp_path)
    first = asyncio.run(job.step(STARTED, NOW))
    assert asyncio.run(job.step(STARTED, NOW)).account == first.account
    asyncio.run(job.step(first, NOW))
    assert asyncio.run(job.step(first, NOW)).compliance_id == "paper-1"
    assert len(made_up.subaccounts) == len(made_up.papers) == 1
    # Plivo rents the number but its answer is lost: the next pass finds that number.
    made_up.papers[0]["status"] = "accepted"
    made_up.lose_rent_answer = True
    renting = replace(first, step="renting", compliance_id="paper-1")
    with pytest.raises(providers.TelephonyError):
        asyncio.run(job.step(renting, NOW))
    assert asyncio.run(job.step(renting, NOW)).number == "+912200000001"
    assert len(made_up.numbers) == 1


def test_a_refused_paper_says_one_thing_to_do(tmp_path: Path) -> None:
    made_up = MadeUpPlivo()
    job = work(made_up, TWO, tmp_path)
    value = asyncio.run(job.step(go(job, STARTED, until="review"), NOW))
    made_up.papers[0].update(status="rejected", rejection_reason="Document is blurry")
    with pytest.raises(setup.Refused) as refused:
        asyncio.run(job.step(value, NOW))
    assert str(refused.value).startswith("The photo isn't clear enough.")
    # The same paper with its name put right is a new application, not the refused one.
    again = replace(value, compliance_id=None, business="Made Up Traders Pvt Ltd")
    assert asyncio.run(job.step(again, NOW)).compliance_id == "paper-2"
    later = replace(value, compliance_id=None, started_at="2026-12-26T09:00:00+00:00")
    assert asyncio.run(job.step(later, NOW)).compliance_id == "paper-3"
    made_up.papers[0].update(status="suspended")
    with pytest.raises(setup.NeedsUs):
        asyncio.run(job.step(value, NOW))


def test_a_paper_of_the_promised_size_reaches_the_server() -> None:
    path = "/v1/lead-desk/calling/number/paper"
    in_base64 = -(-setup.MAX_PAPER // 3) * 4
    assert request_body_limit({"type": "http", "path": path}) > in_base64 + 2000
    assert request_body_limit({"type": "http", "path": "/v1/lead-desk/calling"}) == 1024 * 1024


def test_a_company_with_its_own_account_uses_only_that(tmp_path: Path) -> None:
    made_up = MadeUpPlivo()
    made_up.numbers.append({"number": "918000000001", "account": OWN})
    made_up.numbers.append({"number": "912200000003", "account": MAIN})
    live = go(work(made_up, ONE, tmp_path), STARTED, until="live")
    assert live.number == "+918000000001" and live.account is None
    assert made_up.papers == [] and made_up.subaccounts == []
    assert all(path.startswith(f"/v1/Account/{OWN}/") for _, path in made_up.asked)


def test_only_real_papers_are_taken_and_the_settings_never_hold_a_key() -> None:
    assert setup.paper_kind(PAPER) == "application/pdf"
    assert setup.paper_kind(b"\xff\xd8\xff\xe0") == "image/jpeg"
    assert setup.paper_kind(b"<html>") is None and setup.paper_kind(b"") is None
    assert setup.read({setup.KEY: {"step": "made-up"}}) == setup.Setup()
    assert setup.read({setup.KEY: setup.as_config(STARTED)}) == STARTED
    assert not any("token" in name for name in setup.as_config(STARTED))
    assert not setup.switched_on({}) and not setup.switched_on({setup.SWITCH: "yes"})
    assert not setup.allowed({}) and setup.allowed({"AC_TELEPHONY_PLIVO_SETUP": "yes"})
