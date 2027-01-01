"""WhatsApp Cloud API: settings, sealed tokens, Meta's webhook and the 24-hour window."""

import asyncio
import base64
import hashlib
import hmac
import json
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from ac_platform.lead_desk.whatsapp import cloud

KEY = base64.urlsafe_b64encode(b"k" * 32).decode()
ENV = {
    "AC_WHATSAPP_APP_ID": "2222222222",
    "AC_WHATSAPP_APP_SECRET": "wa-secret",
    "AC_WHATSAPP_CONFIG_ID": "3333333333",
    "AC_WHATSAPP_WEBHOOK_VERIFY_TOKEN": "verify-wa",
    "AC_LEAD_DESK_TOKEN_KEY": KEY,
}
TOKEN = "fake-business-token"  # noqa: S105 - a stand-in, never a real token


def cfg() -> cloud.WhatsAppConfig:
    value = cloud.config(ENV)
    assert value is not None
    return value


@pytest.mark.parametrize("missing", list(ENV))
def test_whatsapp_stays_off_until_every_setting_exists(missing: str) -> None:
    assert cloud.config({k: v for k, v in ENV.items() if k != missing}) is None


def test_the_graph_version_follows_the_meta_setting_unless_its_own_is_set() -> None:
    assert cfg().graph.endswith("/v23.0")
    assert cloud.config({**ENV, "AC_META_GRAPH_VERSION": "v24.0"}).graph.endswith("/v24.0")
    both = {**ENV, "AC_META_GRAPH_VERSION": "v24.0", "AC_WHATSAPP_GRAPH_VERSION": "v25.0"}
    assert cloud.config(both).graph.endswith("/v25.0")


def test_tokens_are_sealed_to_one_number_and_one_use() -> None:
    box = cloud.seal(cfg(), TOKEN, phone_number_id="10001", what="token")
    assert TOKEN not in json.dumps(box)
    assert cloud.unseal(cfg(), box, phone_number_id="10001", what="token") == TOKEN
    with pytest.raises(cloud.WhatsAppError):
        cloud.unseal(cfg(), box, phone_number_id="10002", what="token")
    with pytest.raises(cloud.WhatsAppError):
        cloud.unseal(cfg(), box, phone_number_id="10001", what="pin")


def test_a_number_keeps_its_own_six_digit_pin() -> None:
    pins = {cloud.own_pin(cfg(), str(10001 + one)) for one in range(20)}
    assert all(len(pin) == 6 and pin.isdigit() for pin in pins) and len(pins) > 1
    # Registering again needs the same one.
    assert cloud.own_pin(cfg(), "10001") == cloud.own_pin(cfg(), "10001")


def test_numbers_and_the_24_hour_window() -> None:
    assert cloud.wa_id("+91 98765 43210") == "919876543210"
    assert cloud.wa_id("12") is None and cloud.wa_id(None) is None
    now = datetime(2027, 1, 15, 10, 0, tzinfo=UTC)
    assert cloud.window_open(now - timedelta(hours=23, minutes=59), now)
    assert not cloud.window_open(now - timedelta(hours=24), now)
    assert not cloud.window_open(None, now)
    assert cloud.window_closes(now) == now + timedelta(hours=24)


def test_template_parts_are_counted_and_filled() -> None:
    components = [
        {"type": "HEADER", "text": "Hello"},
        {"type": "BODY", "text": "Hi {{1}}, your visit is on {{2}}."},
    ]
    body = cloud.template_text(components)
    assert cloud.placeholders(body) == 2
    assert cloud.fill(body, ["Asha", "Monday"]) == "Hi Asha, your visit is on Monday."
    assert cloud.fill(body, ["Asha"]) == "Hi Asha, your visit is on {{2}}."
    assert cloud.placeholders("No parts") == 0


def _signed(body: bytes) -> str:
    return "sha256=" + hmac.new(b"wa-secret", body, hashlib.sha256).hexdigest()


def test_webhook_signature() -> None:
    body = b'{"object":"whatsapp_business_account"}'
    assert cloud.signature_ok("wa-secret", body, _signed(body))
    assert not cloud.signature_ok("wa-secret", body + b" ", _signed(body))
    assert not cloud.signature_ok("wa-secret", body, None)


WEBHOOK = {
    "object": "whatsapp_business_account",
    "entry": [
        {
            "id": "55500001",
            "changes": [
                {
                    "field": "messages",
                    "value": {
                        "messaging_product": "whatsapp",
                        "metadata": {
                            "display_phone_number": "+91 80000 00000",
                            "phone_number_id": "10001",
                        },
                        "contacts": [{"profile": {"name": "Asha Patil"}, "wa_id": "919876543210"}],
                        "messages": [
                            {
                                "from": "919876543210",
                                "id": "wamid.IN1",
                                "timestamp": "1800000000",
                                "type": "text",
                                "text": {"body": "Is the 3 BHK still available?"},
                            },
                            {
                                "from": "919876543210",
                                "id": "wamid.IN2",
                                "timestamp": "1800000060",
                                "type": "image",
                                "image": {
                                    "id": "MEDIA1",
                                    "mime_type": "image/jpeg",
                                    "caption": "Plot",
                                },
                            },
                            {
                                "from": "919876543210",
                                "id": "wamid.IN3",
                                "timestamp": "1800000120",
                                "type": "order",
                            },
                            {"from": "not-a-number", "id": "wamid.BAD", "type": "text"},
                        ],
                        "statuses": [
                            {"id": "wamid.OUT1", "status": "delivered", "timestamp": "1800000200"},
                            {
                                "id": "wamid.OUT2",
                                "status": "failed",
                                "timestamp": "1800000300",
                                "errors": [{"code": 131047, "title": "Re-engagement message"}],
                            },
                            {"id": "wamid.OUT3", "status": "deleted"},
                        ],
                    },
                },
                {
                    "field": "message_template_status_update",
                    "value": {
                        "event": "APPROVED",
                        "message_template_id": "77700001",
                        "message_template_name": "welcome_lead",
                        "message_template_language": "en",
                    },
                },
                {
                    "field": "phone_number_quality_update",
                    "value": {"display_phone_number": "+91 80000 00000", "event": "YELLOW"},
                },
            ],
        }
    ],
}


def test_a_delivery_says_what_arrived_what_was_delivered_and_template_reviews() -> None:
    delivery = cloud.parse(WEBHOOK)
    assert [(m.wamid, m.kind, m.body) for m in delivery.inbound] == [
        ("wamid.IN1", "text", "Is the 3 BHK still available?"),
        ("wamid.IN2", "image", "Plot"),
        ("wamid.IN3", "unsupported", None),
    ]
    first = delivery.inbound[0]
    assert (first.phone_number_id, first.wa_id, first.profile_name) == (
        "10001",
        "919876543210",
        "Asha Patil",
    )
    assert first.at == datetime.fromtimestamp(1800000000, UTC)
    assert delivery.inbound[1].media == {"id": "MEDIA1", "mime_type": "image/jpeg"}
    assert [(s.wamid, s.status, s.error_code) for s in delivery.statuses] == [
        ("wamid.OUT1", "delivered", None),
        ("wamid.OUT2", "failed", "131047"),
    ]
    assert [(t.meta_id, t.status) for t in delivery.templates] == [("77700001", "APPROVED")]
    assert delivery.quality == [("+91 80000 00000", "YELLOW")]
    assert cloud.parse({"object": "page", "entry": WEBHOOK["entry"]}).inbound == []


@pytest.mark.parametrize(
    "code, words",
    [
        (131047, "24 hours"),
        (190, "Connect the number again"),
        (132001, "isn't approved"),
        (130429, "limiting"),
        (1, "refused"),
        (131000, "Send it again"),
        (131030, "saved test phones"),
        (131049, "how many offers one person gets"),
    ],
)
def test_refusals_are_plain_words(code: int, words: str) -> None:
    error = cloud.refusal({"code": code})
    assert words in str(error) and error.code == code


def _api(handler) -> cloud.Cloud:
    return cloud.Cloud(cfg(), httpx.AsyncClient(transport=httpx.MockTransport(handler)))


def test_typing_is_asked_for_with_the_read_mark_of_their_message() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"success": True})

    asyncio.run(_api(handler).show_typing("10001", TOKEN, "wamid.IN1"))
    assert seen[0].method == "POST" and seen[0].url.path == "/v23.0/10001/messages"
    assert json.loads(seen[0].content) == {
        "messaging_product": "whatsapp",
        "status": "read",
        "message_id": "wamid.IN1",
        "typing_indicator": {"type": "text"},
    }


def test_a_text_goes_to_the_numbers_messages_edge_with_the_token() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"messages": [{"id": "wamid.OUT9"}]})

    wamid = asyncio.run(_api(handler).send_text("10001", TOKEN, to="919876543210", body="Hello"))
    assert wamid == "wamid.OUT9"
    request = seen[0]
    assert request.url.path == "/v23.0/10001/messages"
    assert request.headers["authorization"] == f"Bearer {TOKEN}"
    assert json.loads(request.content) == {
        "messaging_product": "whatsapp",
        "recipient_type": "individual",
        "to": "919876543210",
        "type": "text",
        "text": {"preview_url": False, "body": "Hello"},
    }


def test_a_template_carries_its_language_and_body_values() -> None:
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"messages": [{"id": "wamid.T1"}]})

    asyncio.run(
        _api(handler).send_template(
            "10001", TOKEN, to="919876543210", name="welcome_lead", language="en", values=["Asha"]
        )
    )
    assert seen[0]["template"] == {
        "name": "welcome_lead",
        "language": {"code": "en"},
        "components": [{"type": "body", "parameters": [{"type": "text", "text": "Asha"}]}],
    }


@pytest.mark.parametrize("code", [100, 133005, 133010, 133016])
def test_a_registration_meta_refuses_is_never_taken_for_done(code: int) -> None:
    def refused(request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": {"code": code}})

    with pytest.raises(cloud.WhatsAppError) as failed:
        asyncio.run(_api(refused).register("10001", TOKEN, "123456"))
    assert failed.value.code == code


def test_embedded_signup_code_is_swapped_for_the_business_token() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v23.0/oauth/access_token"
        assert request.url.params["code"] == "one-time"
        assert request.url.params["client_secret"] == ENV["AC_WHATSAPP_APP_SECRET"]
        assert "authorization" not in request.headers
        return httpx.Response(200, json={"access_token": TOKEN})

    assert asyncio.run(_api(handler).exchange("one-time")) == TOKEN


def test_embedded_signup_by_redirect_names_the_configuration() -> None:
    url = cloud.dialog_url(
        cfg(), redirect_uri="https://app.example/v1/lead-desk/whatsapp/callback", state="st"
    )
    assert url.startswith("https://www.facebook.com/v23.0/dialog/oauth?")
    assert "config_id=3333333333" in url and "client_id=2222222222" in url
    assert "response_type=code" in url and "state=st" in url


def test_the_shared_accounts_come_from_the_tokens_granted_scopes() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v23.0/debug_token"
        assert request.url.params["input_token"] == TOKEN
        return httpx.Response(
            200,
            json={
                "data": {
                    "granular_scopes": [
                        {"scope": "whatsapp_business_messaging", "target_ids": ["999999"]},
                        {
                            "scope": "whatsapp_business_management",
                            "target_ids": ["55500001", "bad"],
                        },
                    ]
                }
            },
        )

    assert asyncio.run(_api(handler).shared_accounts(TOKEN)) == ["55500001"]


ECHOES = {
    "object": "whatsapp_business_account",
    "entry": [
        {
            "id": "55500001",
            "changes": [
                {
                    "field": "smb_message_echoes",
                    "value": {
                        "messaging_product": "whatsapp",
                        "metadata": {
                            "display_phone_number": "+91 80000 00000",
                            "phone_number_id": "10001",
                        },
                        "message_echoes": [
                            {
                                "from": "918000000000",
                                "to": "919876543210",
                                "id": "wamid.ECHO1",
                                "timestamp": "1800000400",
                                "type": "text",
                                "text": {"body": "Sent from the phone"},
                            },
                            {"from": "918000000000", "to": "nobody", "id": "wamid.BAD"},
                        ],
                    },
                }
            ],
        }
    ],
}


def test_messages_sent_from_the_whatsapp_business_app_come_back_as_echoes() -> None:
    delivery = cloud.parse(ECHOES)
    assert delivery.inbound == []
    assert [(e.phone_number_id, e.wa_id, e.wamid, e.kind, e.body) for e in delivery.echoes] == [
        ("10001", "919876543210", "wamid.ECHO1", "text", "Sent from the phone")
    ]
    assert delivery.echoes[0].at == datetime.fromtimestamp(1800000400, UTC)


def test_a_number_on_the_whatsapp_business_app_says_so() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert "is_on_biz_app" in request.url.params["fields"]
        return httpx.Response(
            200,
            json={
                "display_phone_number": "+91 80000 00000",
                "verified_name": "Authority Closers",
                "is_on_biz_app": True,
                "platform_type": "CLOUD_API",
            },
        )

    facts = asyncio.run(_api(handler).number("10001", TOKEN))
    assert facts["on_app"] == "yes" and facts["verified_name"] == "Authority Closers"

    def cloud_only(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"display_phone_number": "+91 80000 00000"})

    assert asyncio.run(_api(cloud_only).number("10001", TOKEN))["on_app"] == ""


def test_embedded_signup_can_offer_the_whatsapp_business_app_number() -> None:
    from urllib.parse import parse_qs, urlsplit

    def extras(url: str) -> dict:
        return json.loads(parse_qs(urlsplit(url).query)["extras"][0])

    plain = cloud.dialog_url(cfg(), redirect_uri="https://app.example/cb", state="st")
    assert extras(plain) == {"setup": {}}
    app = cloud.dialog_url(
        cfg(), redirect_uri="https://app.example/cb", state="st", business_app=True
    )
    assert extras(app) == {
        "setup": {},
        "featureType": "whatsapp_business_app_onboarding",
        "sessionInfoVersion": "3",
    }


def test_an_app_number_asks_meta_for_its_contacts_and_history() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"messaging_product": "whatsapp", "request_id": "r1"})

    asyncio.run(_api(handler).sync_app_data("10001", TOKEN, "history"))
    assert seen[0].url.path == "/v23.0/10001/smb_app_data"
    assert json.loads(seen[0].content) == {"messaging_product": "whatsapp", "sync_type": "history"}


def _in(*messages: dict, contacts: list[dict] | None = None) -> cloud.Delivery:
    value = {
        "metadata": {"phone_number_id": "10001"},
        "contacts": contacts or [],
        "messages": [{"timestamp": "1800000000", **message} for message in messages],
    }
    return cloud.parse(
        {
            "object": "whatsapp_business_account",
            "entry": [{"id": "5", "changes": [{"field": "messages", "value": value}]}],
        }
    )


def test_somebody_without_a_number_is_kept_under_the_same_digits_each_time() -> None:
    contacts = [{"user_id": "IN.12ab", "profile": {"username": "asha.fictional"}}]
    text = {"type": "text", "text": {"body": "Hello"}}
    found = _in(
        {"id": "wamid.1", "from_user_id": "IN.12ab", **text},
        {"id": "wamid.2", "from_user_id": "IN.12ab", **text},
        {"id": "wamid.3", "from_user_id": "IN.99zz", **text},
        {"id": "wamid.4", "from": "919876543210", "from_user_id": "IN.12ab", **text},
        {"id": "wamid.5", **text},
        contacts=contacts,
    ).inbound
    assert [m.wamid for m in found] == [f"wamid.{n}" for n in range(1, 6)]
    first, again, other, numbered, beside = found
    # The last one is said only beside the message.
    assert first.wa_id == again.wa_id == beside.wa_id != other.wa_id
    assert _in({"id": "wamid.6", **text}).inbound == []
    assert cloud.WA_ID.fullmatch(first.wa_id) and cloud.hidden(first.wa_id)
    assert (first.user_id, first.profile_name) == ("IN.12ab", "asha.fictional")
    assert (numbered.wa_id, numbered.user_id) == ("919876543210", "IN.12ab")
    assert not cloud.hidden(numbered.wa_id)


def test_a_tapped_button_keeps_its_id() -> None:
    found = _in(
        {
            "id": "wamid.1",
            "from": "919876543210",
            "type": "interactive",
            "interactive": {"type": "button_reply", "button_reply": {"id": "stop", "title": "No"}},
        },
        {
            "id": "wamid.2",
            "from": "919876543210",
            "type": "button",
            "button": {"payload": "more", "text": "Tell me more"},
        },
    ).inbound
    assert [(m.body, m.media) for m in found] == [
        ("No", {"choice": "stop"}),
        ("Tell me more", {"choice": "more"}),
    ]


def test_edits_and_deletes_name_their_message_and_forms_and_orders_have_words() -> None:
    who = {"from": "919876543210"}
    delivery = _in(
        {
            **who,
            "id": "wamid.E",
            "type": "edit",
            "edit": {
                "original_message_id": "wamid.1",
                "message": {"type": "text", "text": {"body": "3 BHK"}},
            },
        },
        {**who, "id": "wamid.D", "type": "revoke", "revoke": {"original_message_id": "wamid.2"}},
        {
            **who,
            "id": "wamid.F",
            "type": "interactive",
            "interactive": {
                "type": "nfm_reply",
                "nfm_reply": {
                    "name": "flow",
                    "body": "Sent",
                    "response_json": '{"visit_day": "Monday", "rooms": ["2", "3"],'
                    ' "flow_token": "x"}',
                },
            },
        },
        {
            **who,
            "id": "wamid.O",
            "type": "order",
            "order": {
                "text": "By Friday",
                "product_items": [
                    {
                        "product_retailer_id": "CHAIR-1",
                        "quantity": 2,
                        "item_price": 500,
                        "currency": "INR",
                    }
                ],
            },
        },
        {**who, "id": "wamid.X", "type": "revoke", "revoke": {}},
    )
    assert [(c.wamid, c.deleted, c.body) for c in delivery.changes] == [
        ("wamid.1", False, "3 BHK"),
        ("wamid.2", True, None),
    ]
    assert [(m.wamid, m.body, (m.media or {})["aside"]) for m in delivery.inbound] == [
        ("wamid.F", "Visit day: Monday\nRooms: 2, 3", "form"),
        ("wamid.O", "2 × CHAIR-1, ₹500\nBy Friday", "order"),
        # One that doesn't name its message is still shown.
        ("wamid.X", None, "unshown"),
    ]


def test_what_whatsapp_does_not_pass_on_keeps_only_its_name() -> None:
    who = {"from": "919876543210"}
    unnamed = [{"code": 131051, "title": "Message type unknown"}]
    found = _in(
        {**who, "id": "wamid.1", "type": "unsupported", "errors": unnamed},
        {**who, "id": "wamid.2", "type": "unsupported", "unsupported": {"type": "edit"}},
        {**who, "id": "wamid.3", "type": "unsupported", "unsupported": {"type": "poll_creation"}},
        {**who, "id": "wamid.4", "type": "poll", "poll": {"name": "Which day?"}},
        {**who, "id": "wamid.5", "type": "+91 98765"},
    ).inbound
    assert [(m.kind, m.body, m.media) for m in found] == [
        ("unsupported", None, {"aside": "unshown", "type": "unsupported"}),
        ("unsupported", None, {"aside": "unshown", "type": "edit"}),
        ("unsupported", None, {"type": "poll_creation"}),
        ("unsupported", None, {"type": "poll"}),
        ("unsupported", None, {"aside": "unshown", "type": "unknown"}),
    ]


def test_a_delete_names_its_message_or_only_its_fields_are_noted(
    caplog: pytest.LogCaptureFixture,
) -> None:
    who = {"from": "919876543210", "type": "unsupported"}
    kind = {"unsupported": {"type": "revoke"}}
    with caplog.at_level("INFO"):
        got = _in(
            {**who, **kind, "id": "wamid.1", "revoke": {"original_message_id": "wamid.A"}},
            {
                **who,
                "id": "wamid.2",
                "unsupported": {"type": "revoke", "original_message_id": "wamid.B"},
            },
            # A reply they took back: what it answered is not what they deleted.
            {**who, **kind, "id": "wamid.3", "context": {"id": "wamid.C"}, "note": "Do not keep"},
        )
    assert [(c.wamid, c.deleted, c.body) for c in got.changes] == [
        ("wamid.A", True, None),
        ("wamid.B", True, None),
    ]
    assert [(m.wamid, m.body, (m.media or {})["type"]) for m in got.inbound] == [
        ("wamid.3", None, "revoke")
    ]
    said = " ".join(record.getMessage() for record in caplog.records)
    assert "context.id" in said and "note" in said and "unsupported.type" in said
    assert not any(kept in said for kept in ("Do not keep", "wamid", "9198"))


def test_a_recording_goes_as_a_voice_note_and_a_sound_file_does_not() -> None:
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"messages": [{"id": "wamid.V1"}]})

    async def go() -> None:
        api = _api(handler)
        for voice in (True, False):
            await api.send_media(
                "10001", TOKEN, to="919876543210", kind="audio", media_id="77", voice=voice
            )

    asyncio.run(go())
    assert [one["audio"] for one in seen] == [{"id": "77", "voice": True}, {"id": "77"}]


def test_a_template_as_plain_words_keeps_what_its_buttons_open_and_offer() -> None:
    body = {"type": "BODY", "text": "Hi {{1}}, here is our brochure."}
    buttons = {
        "type": "BUTTONS",
        "buttons": [
            {"type": "URL", "text": "View brochure", "url": "https://example.test/brochure"},
            {"type": "PHONE_NUMBER", "text": "Call us", "phone_number": "+910000000000"},
            {"type": "QUICK_REPLY", "text": "Yes"},
            {"type": "QUICK_REPLY", "text": "Not now"},
        ],
    }
    assert cloud.template_words([body], ["Asha"]) == "Hi Asha, here is our brochure."
    assert cloud.template_words([body, buttons], ["Asha"]) == (
        "Hi Asha, here is our brochure.\n\n"
        "View brochure: https://example.test/brochure\n\n"
        "Call us: +910000000000\n\n"
        "Yes / Not now"
    )


def test_a_template_as_plain_words_keeps_its_title_and_last_line() -> None:
    parts = [
        {"type": "HEADER", "format": "TEXT", "text": "Your visit on {{1}}"},
        {"type": "BODY", "text": "Hi {{1}}, please come ten minutes early."},
        {"type": "FOOTER", "text": "Reply STOP to stop these messages"},
    ]
    # A template's values: its body's first, then its title's.
    assert cloud.template_words(parts, ["Asha", "Monday"]) == (
        "Your visit on Monday\n\n"
        "Hi Asha, please come ten minutes early.\n\n"
        "Reply STOP to stop these messages"
    )
    # Never a part nobody filled in.
    assert cloud.template_words(parts, ["Asha"]).startswith("Hi Asha")
    # A picture's header has no words.
    picture = [{"type": "HEADER", "format": "IMAGE"}, parts[1]]
    assert cloud.template_words(picture, ["Asha"]) == "Hi Asha, please come ten minutes early."
