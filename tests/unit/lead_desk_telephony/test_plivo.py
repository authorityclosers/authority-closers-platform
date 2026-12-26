"""Company-number calls through Plivo, against a made-up Plivo: its accounts kept apart,
its signed callbacks, what it reads during a call, its reports and its recordings."""

import asyncio
import xml.etree.ElementTree as ET
from dataclasses import replace
from typing import Any
from uuid import UUID, uuid4

import pytest

from ac_platform.lead_desk.telephony import plivo, providers
from tests.unit.lead_desk_telephony.made_up_plivo import (
    AUDIO,
    MAIN,
    MAIN_TOKEN,
    OWN,
    OWN_TOKEN,
    MadeUpPlivo,
)

ONE, TWO = UUID(int=1), UUID(int=2)
ENV = {
    "AC_TELEPHONY_PROVIDER": "plivo",
    "AC_TELEPHONY_PLIVO_ACCOUNTS": f"{ONE}:{OWN}:{OWN_TOKEN}",
    "AC_TELEPHONY_PLIVO_AUTH_ID": MAIN,
    "AC_TELEPHONY_PLIVO_AUTH_TOKEN": MAIN_TOKEN,
}
HERE = "https://salesxray.example/v1/lead-desk/telephony"
BRIDGE = providers.BridgeRequest(
    seller="+919800000001",
    lead="+919800000002",
    caller_id="+912200000001",
    reference="5f0c7a1e-0000-4000-8000-000000000001",
    status_url=f"{HERE}/plivo/status/t/c/m",
    notice_url=f"{HERE}/notice/recording-notice-en-v1.wav",
    time_limit=1200,
    answer_url=f"{HERE}/plivo/answer/t/c/m",
)


@pytest.fixture(autouse=True)
def _forget() -> None:
    plivo.forget()


def shared(made_up: MadeUpPlivo, env: dict[str, str] = ENV) -> plivo.PlivoProvider:
    accounts = plivo.accounts_from_env(env)
    assert accounts is not None
    return plivo.PlivoProvider(accounts, made_up.client())


def own(made_up: MadeUpPlivo) -> plivo.PlivoProvider:
    found = shared(made_up).for_company(ONE, {})
    assert found is not None
    return found


# ----- one company, one account -------------------------------------------------------------


def test_calls_through_plivo_stay_off_until_an_account_is_here() -> None:
    assert providers.provider_from_env({"AC_TELEPHONY_PROVIDER": "plivo"}, environment="x") is None
    found = providers.provider_from_env(ENV, environment="production")
    assert isinstance(found, plivo.PlivoProvider) and found.real
    twice = {**ENV, "AC_TELEPHONY_PLIVO_ACCOUNTS": f"{ONE}:{OWN}:a,{TWO}:{OWN}:a"}
    assert plivo.accounts_from_env(twice) is None  # one account can't serve two companies
    assert OWN_TOKEN not in repr(found.accounts) and MAIN_TOKEN not in repr(found.accounts)


def test_each_company_calls_only_through_its_own_account() -> None:
    made_up = MadeUpPlivo()
    provider = shared(made_up)
    assert provider.for_company(TWO, {}) is None  # no account yet: not offered
    with pytest.raises(providers.TelephonyError):  # and nothing goes from ours by mistake
        asyncio.run(provider.start_bridge(BRIDGE))
    made_up.subaccounts.append(
        {
            "auth_id": "SAFICTIONAL00000009",
            "auth_token": "sub-token",
            "name": "two",
            "enabled": True,
        }
    )
    made_up.tokens["SAFICTIONAL00000009"] = "sub-token"
    two = provider.for_company(TWO, {plivo.SETUP_KEY: {"account": "SAFICTIONAL00000009"}})
    assert two is not None
    asyncio.run(own(made_up).start_bridge(BRIDGE))
    asyncio.run(two.start_bridge(BRIDGE))
    assert [row["account"] for row in made_up.placed] == [OWN, "SAFICTIONAL00000009"]
    # Neither reads the other's call or recording.
    made_up.ended(OWN, "call-1", first=60, second=50)
    with pytest.raises(providers.TelephonyError):
        asyncio.run(two.report("call-1"))
    theirs = asyncio.run(own(made_up).report("call-1")).recording_url
    assert theirs is not None
    with pytest.raises(providers.TelephonyError) as refused:
        asyncio.run(two.fetch_recording(theirs))
    assert refused.value.status == 404


def test_a_main_account_is_never_taken_from_a_companys_settings() -> None:
    provider = shared(MadeUpPlivo())
    for odd in (MAIN, OWN, "SA", "SA/../MAFICTIONAL00000001", 7, None):
        assert provider.for_company(TWO, {plivo.SETUP_KEY: {"account": odd}}) is None


# ----- signed callbacks ---------------------------------------------------------------------


def test_the_signature_is_the_one_plivos_own_library_makes() -> None:
    # Made with plivo-python's rules: address, "?", sorted names and values, ".", nonce.
    url = "https://example.com/abcd"
    form = {"To": ["+15555555555"], "Digits": ["1234"], "From": ["+15551111111"]}
    import base64
    import hashlib
    import hmac

    def signed(text: str) -> str:
        return base64.b64encode(hmac.new(b"token", text.encode(), hashlib.sha256).digest()).decode()

    assert plivo.signature("token", url, form, "n") == signed(
        "https://example.com/abcd?Digits1234From+15551111111To+15555555555.n"
    )
    assert plivo.signature("token", f"{url}?foo=bar", form, "n") == signed(
        "https://example.com/abcd?foo=bar.Digits1234From+15551111111To+15555555555.n"
    )
    assert plivo.signature("token", url, {}, "n") == signed("https://example.com/abcd.n")


def test_only_plivo_for_this_account_is_believed() -> None:
    made_up = MadeUpPlivo()
    mine, url, form = own(made_up), f"{HERE}/plivo/status/t/c/m", {"CallUUID": "call-1"}
    lists = {k: [v] for k, v in form.items()}

    def believed(headers: dict[str, str], where: str = url, what: Any = lists) -> bool:
        low = {k.lower(): v for k, v in headers.items()}
        return asyncio.run(mine.signed(where, what, low))

    good = made_up.sign(OWN, url, form)
    assert believed(good)
    rotated = {**good, "X-Plivo-Signature-V3": f"other, {good['X-Plivo-Signature-V3']}"}
    assert believed(rotated)  # two tokens during a change
    assert not believed(made_up.sign(MAIN, url, form))  # another account's
    assert not believed(good, where=url + "x")
    assert not believed(good, what={"CallUUID": ["call-2"]})
    assert not believed({**good, "X-Plivo-Signature-V3-Nonce": "n-2"})
    assert not believed({})


# ----- a call ---------------------------------------------------------------------------------


def test_the_seller_is_rung_first_and_plivo_is_told_where_to_ask() -> None:
    made_up = MadeUpPlivo()
    call = asyncio.run(own(made_up).start_bridge(BRIDGE))
    assert (call.sid, call.status) == ("call-1", "queued")
    sent = made_up.placed[0]
    assert (sent["from"], sent["to"]) == (BRIDGE.caller_id, BRIDGE.seller)
    assert sent["answer_url"] == BRIDGE.answer_url and sent["time_limit"] == 1200
    assert BRIDGE.lead not in str(sent)


@pytest.mark.parametrize("missing", ["notice_url", "status_url", "answer_url"])
def test_no_call_without_the_notice_and_the_callbacks(missing: str) -> None:
    made_up = MadeUpPlivo()
    with pytest.raises(providers.TelephonyError):
        asyncio.run(own(made_up).start_bridge(replace(BRIDGE, **{missing: None})))
    assert made_up.placed == []


def test_no_call_while_recordings_are_open_to_anyone() -> None:
    made_up = MadeUpPlivo()
    made_up.ended(OWN, "old", first=60, second=50)
    made_up.recordings_open = True
    with pytest.raises(providers.TelephonyError) as refused:
        asyncio.run(own(made_up).start_bridge(BRIDGE))
    assert refused.value.code == "recordings_open" and made_up.placed == []
    made_up.recordings_open = False
    asyncio.run(own(made_up).start_bridge(BRIDGE))
    assert len(made_up.placed) == 1
    assert made_up.media_auth == [None, None]  # looked without the sign-in


def test_what_plivo_reads_during_a_call() -> None:
    bridge = ET.fromstring(  # noqa: S314 - our own words
        plivo.bridge_xml(
            lead="+919800000002",
            caller_id="+912200000001",
            limit=600,
            notice_url="https://a/notice?a=1&b=2",
            status_url="https://a/status",
        )
    )
    record, dial = list(bridge)
    assert record.tag == "Record" and record.attrib["recordChannelType"] == "stereo"
    assert record.attrib["startOnDialAnswer"] == "true" and record.attrib["maxLength"] == "600"
    assert dial.attrib["confirmSound"] == "https://a/notice?a=1&b=2"
    assert dial.attrib["callerId"] == "+912200000001" and dial.attrib["timeLimit"] == "600"
    assert "confirmKey" not in dial.attrib  # the lead presses nothing
    assert dial.findtext("Number") == "+919800000002"
    back = ET.fromstring(  # noqa: S314 - our own words
        plivo.callback_xml(
            seller="+919800000001",
            caller_id="+912200000001",
            limit=600,
            notice_url="https://a/n.wav",
            status_url="https://a/s",
            after_url="https://a/after",
        )
    )
    assert [item.tag for item in back] == ["Play", "Record", "Dial"]  # the notice comes first
    assert back.findtext("Dial/Number") == "+919800000001"


# ----- how it went ------------------------------------------------------------------------------


def test_a_talked_call_is_read_from_both_phones() -> None:
    made_up = MadeUpPlivo()
    asyncio.run(own(made_up).start_bridge(BRIDGE))
    assert asyncio.run(own(made_up).report("call-1")).status == "ringing"
    made_up.live["call-1"]["call_status"] = "in-progress"
    talking = asyncio.run(own(made_up).report("call-1"))
    assert (talking.status, talking.seller_answered, talking.final) == ("in_progress", True, False)
    made_up.live.clear()
    with pytest.raises(providers.TelephonyError):  # ended, its details not written yet
        asyncio.run(own(made_up).report("call-1"))
    made_up.ended(OWN, "call-1", first=95, second=70)
    for hint in (None, "call-1-b"):
        done = asyncio.run(own(made_up).report("call-1", other_leg=hint))
        assert (done.status, done.seller_answered, done.lead_answered) == ("completed", True, True)
        assert (done.talk_seconds, done.leg_seconds) == (70, (120, 120))
        assert done.price_paise is None  # our own careful rate counts
        assert done.recording_url == (
            f"https://media.plivo.com/v1/Account/{OWN}/Recording/rec-call-1.mp3"
        )


@pytest.mark.parametrize(
    ("first", "second", "cause", "status", "seller", "lead"),
    [
        (0, None, 3000, "no_answer", False, None),
        (0, None, 3010, "busy", False, None),
        (0, None, 2000, "failed", False, None),
        (30, 0, 3000, "no_answer", True, False),
        (30, 0, 3010, "busy", True, False),
        (30, None, 4000, "no_answer", True, False),
    ],
)
def test_a_call_that_never_joined(
    first: int, second: int | None, cause: int, status: str, seller: bool, lead: bool | None
) -> None:
    made_up = MadeUpPlivo()
    made_up.ended(OWN, "call-1", first=first, second=second, cause=cause)
    done = asyncio.run(own(made_up).report("call-1"))
    assert (done.status, done.seller_answered, done.lead_answered) == (status, seller, lead)
    assert done.final and done.recording_url is None and not done.talk_seconds


def test_a_lead_who_called_back() -> None:
    made_up = MadeUpPlivo()
    made_up.ended(OWN, "in-1", first=80, second=60, inbound=True)
    made_up.ended(OWN, "in-2", first=40, second=0, inbound=True, cause=3000)
    talked = asyncio.run(own(made_up).report("in-1"))
    assert (talked.status, talked.seller_answered, talked.talk_seconds) == ("completed", True, 60)
    missed = asyncio.run(own(made_up).report("in-2"))
    assert (missed.status, missed.seller_answered, missed.lead_answered) == (
        "no_answer",
        False,
        False,
    )


# ----- recordings ---------------------------------------------------------------------------------


def test_a_recording_is_read_with_the_sign_in_and_only_from_this_account() -> None:
    made_up = MadeUpPlivo()
    made_up.ended(OWN, "call-1", first=95, second=70)
    mine = own(made_up)
    url = asyncio.run(mine.report("call-1")).recording_url
    assert url is not None
    got = asyncio.run(mine.fetch_recording(url))
    assert (got.content, got.content_type) == (AUDIO, "audio/mpeg")
    assert made_up.media_auth[-1] is not None
    for other in (
        url.replace(OWN, MAIN),
        url.replace("media.plivo.com", "example.com"),
        url + "?x=1",
        url.replace("rec-call-1", "../x"),
    ):
        with pytest.raises(providers.TelephonyError):
            asyncio.run(mine.fetch_recording(other))


def test_the_sign_in_never_follows_a_redirect() -> None:
    made_up = MadeUpPlivo()
    made_up.ended(OWN, "call-1", first=95, second=70)
    mine = own(made_up)
    url = asyncio.run(mine.report("call-1")).recording_url
    assert url is not None
    made_up.media_redirect = "https://files.s3.amazonaws.com/x.mp3?sig=1"
    got = asyncio.run(mine.fetch_recording(url))
    assert (got.content, got.content_type) == (AUDIO, "audio/mpeg")
    assert made_up.media_auth[-1] is None
    for bad in ("https://example.com/x.mp3", "http://files.s3.amazonaws.com/x.mp3"):
        made_up.media_redirect = bad
        with pytest.raises(providers.TelephonyError):
            asyncio.run(mine.fetch_recording(url))


def test_an_account_without_recordings_shows_its_lock_first() -> None:
    made_up = MadeUpPlivo()
    made_up.recordings_open = True
    with pytest.raises(providers.TelephonyError) as refused:
        asyncio.run(own(made_up).start_bridge(BRIDGE))
    assert refused.value.code == "recordings_open" and made_up.placed == []
    made_up.recordings_open = False
    asyncio.run(own(made_up).start_bridge(BRIDGE))
    assert len(made_up.placed) == 1 and made_up.media_auth == [None, None]


def test_plivos_copy_goes_when_the_call_is_erased_here() -> None:
    made_up = MadeUpPlivo()
    made_up.ended(OWN, "call-1", first=95, second=70)
    mine = own(made_up)
    url = asyncio.run(mine.report("call-1")).recording_url
    assert url is not None
    asyncio.run(mine.delete_recording(url))
    asyncio.run(mine.delete_recording(url))  # already gone: the same
    assert made_up.recordings == []


def test_a_recording_older_than_a_week_is_still_found() -> None:
    made_up = MadeUpPlivo()
    made_up.ended(OWN, "call-1", first=95, second=70, days_ago=20)
    assert asyncio.run(own(made_up).report("call-1")).recording_url is not None
    made_up.recordings_open = True  # and an open one of that age still stops new calls
    with pytest.raises(providers.TelephonyError):
        asyncio.run(own(made_up).start_bridge(BRIDGE))
    assert made_up.placed == []


def test_spoken_words_are_in_a_language_plivo_speaks() -> None:
    said = ET.fromstring(plivo.say_xml("Sorry & thanks"))  # noqa: S314 - our own words
    assert said.find("Speak") is not None
    assert said.find("Speak").attrib["language"] == "en-GB"  # type: ignore[union-attr]


def test_unknown_companies_have_no_account() -> None:
    assert shared(MadeUpPlivo()).for_company(uuid4(), {}) is None
