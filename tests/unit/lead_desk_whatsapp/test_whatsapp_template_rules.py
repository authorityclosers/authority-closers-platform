"""Message templates: what Meta would refuse, what each part stands for, where one stands."""

import asyncio
import json
from pathlib import Path

import httpx
import pytest

from ac_platform.lead_desk.whatsapp import cloud, inbox, template_news
from ac_platform.lead_desk.whatsapp import template_rules as rules

CASES = json.loads(
    (Path(__file__).parents[2] / "fixtures" / "whatsapp_template_checks.json").read_text("utf-8")
)
TOKEN = "fake-business-token"  # noqa: S105 - a stand-in, never a real token


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["body"][:40])
def test_what_meta_would_refuse_is_said_before_it_leaves(case: dict) -> None:
    given = ["Asha"] * cloud.placeholders(case["body"])
    assert rules.problems(case["body"], given) == case["found"]


def test_every_part_needs_an_example_and_the_length_has_a_limit() -> None:
    assert rules.problems("Hi {{1}}, thank you for asking us", [""]) == ["example"]
    assert rules.problems("word " * 300) == ["long"]


def body(text: str, *example: str, **more: object) -> list[dict]:
    return [
        {
            "type": "BODY",
            "text": text,
            **({"example": {"body_text": [list(example)]}} if example else {}),
            **more,
        }
    ]


@pytest.mark.parametrize(
    ("components", "means"),
    [
        (body("Hi {{1}}, thanks for contacting {{2}}. We will call soon."), ["name", "business"]),
        (body("Hello from {{1}}. Dear {{2}}, your visit is booked."), ["business", "name"]),
        (body("नमस्ते {{1}}, {{2}} से संपर्क करने के लिए धन्यवाद।"), ["name", "business"]),
        (body("नमस्कार {{1}}, {{2}} मधून बोलतोय आम्ही."), ["name", "business"]),
        (body("Hi {{1}}, we meet on {{2}} as agreed."), ["name", "other"]),
        (body("Hi {{1}}, we meet with {{2}} there.", "Asha", "Monday, 5 pm"), ["name", "other"]),
        (body("Hi {{first_name}}, {{company}} has news for you."), ["name", "business"]),
    ],
)
def test_a_part_without_a_kept_meaning_is_read_from_the_words_around_it(
    components: list[dict], means: list[str]
) -> None:
    assert [blank.means for blank in rules.blanks(components)] == means


def test_a_part_is_never_left_without_a_label() -> None:
    found = rules.blanks(body("Hi {{1}}, your order {{2}} is ready for ₹{{3}} today."))
    assert [blank.label for blank in found] == [
        "Their name",
        "What comes after “your order”",
        "Amount",
    ]


def test_what_was_written_here_stays_when_meta_answers_with_the_same_words() -> None:
    ours = rules.with_ours(
        body("Hi {{1}}, see {{2}} for all the details."),
        parts=[rules.Blank("name", "Their name", "Asha"), rules.Blank("other", "Page", "here")],
        asked="UTILITY",
    )
    same = rules.keep_ours(ours, body("Hi {{1}}, see {{2}} for all the details."))
    assert [blank.label for blank in rules.blanks(same)] == ["Their name", "Page"]
    assert rules.asked(same) == "UTILITY"
    changed = rules.keep_ours(ours, body("Hi {{1}}, thanks for asking {{2}} about it."))
    assert [blank.means for blank in rules.blanks(changed)] == ["name", "other"]
    assert "parts" not in changed[0] and rules.asked(changed) == "UTILITY"


@pytest.mark.parametrize(
    ("word", "stands"),
    [
        ("APPROVED", "APPROVED"),
        ("FLAGGED", "APPROVED"),
        ("REINSTATED", "APPROVED"),
        ("UNARCHIVED", "APPROVED"),
        ("IN_APPEAL", "PENDING"),
        ("PENDING", "PENDING"),
        ("REJECTED", "REJECTED"),
        ("PAUSED", "PAUSED"),
    ],
)
def test_metas_many_words_are_the_few_a_person_needs(word: str, stands: str) -> None:
    assert rules.standing(word) == stands


def test_a_refusal_says_what_to_do() -> None:
    kept = rules.keep_reason("INVALID_FORMAT", "The last part can't be a variable. Add words.")
    assert rules.why("REJECTED", kept) == (
        "WhatsApp says: The last part can't be a variable. Add words."
    )
    assert "offer" in (rules.why("REJECTED", "INCORRECT_CATEGORY") or "")
    assert "gave no reason" in (rules.why("REJECTED", None) or "")
    assert rules.keep_reason("NONE", None) is None
    assert rules.why("APPROVED", "NONE") is None
    assert "resting" in (rules.why("PAUSED", None) or "")


def test_metas_answer_on_the_spot_is_told_by_its_finer_code() -> None:
    error = cloud.refusal(
        {"code": 100, "error_subcode": 2388299, "error_user_msg": "Variables can't be at the end."}
    )
    assert (error.code, error.subcode) == (100, 2388299)
    assert "at the start or the end" in rules.refused(error)
    other = cloud.refusal({"code": 100, "error_user_msg": "The header has  too many lines."})
    assert rules.refused(other) == "WhatsApp didn't take it: The header has too many lines."
    assert "Connect the number again" in rules.refused(cloud.refusal({"code": 190}))


@pytest.mark.parametrize("code", [132007, 131064, 130472])
def test_what_trying_again_cannot_cure_does_not_say_try_again(code: int) -> None:
    assert "ry again" not in str(cloud.refusal({"code": code}))


def change(field: str, value: dict) -> cloud.Delivery:
    return cloud.parse(
        {
            "object": "whatsapp_business_account",
            "entry": [{"id": "55500001", "changes": [{"field": field, "value": value}]}],
        }
    )


def test_every_notice_about_a_template_is_read() -> None:
    about = {"message_template_id": 77700001, "message_template_name": "welcome_lead"}
    (review,) = change(
        "message_template_status_update",
        {
            **about,
            "event": "REJECTED",
            "reason": "INVALID_FORMAT",
            "rejection_info": {"reason": "It ends with a part.", "recommendation": "Add words."},
        },
    ).templates
    assert (review.status, review.reason, review.note) == (
        "REJECTED",
        "INVALID_FORMAT",
        "It ends with a part. Add words.",
    )
    (kind,) = change(
        "template_category_update",
        {**about, "previous_category": "UTILITY", "new_category": "MARKETING"},
    ).templates
    assert (kind.status, kind.category) == (None, "MARKETING")
    (quality,) = change(
        "message_template_quality_update", {**about, "new_quality_score": "RED"}
    ).templates
    assert (quality.status, quality.quality) == (None, "RED")
    assert change("template_category_update", {**about, "new_category": "ODD"}).templates == []


def test_who_stopped_offers_inside_whatsapp_is_read() -> None:
    wish = {
        "wa_id": "919876543210",
        "category": "marketing_messages",
        "value": "stop",
        "timestamp": 1800000000,
    }
    found = change(
        "user_preferences",
        {
            "metadata": {"phone_number_id": "10001"},
            "user_preferences": [wish, {**wish, "value": "resume"}, {**wish, "wa_id": "x"}],
        },
    ).preferences
    assert [(one.wa_id, one.stop) for one in found] == [
        ("919876543210", True),
        ("919876543210", False),
    ]


def test_named_parts_and_a_title_are_counted_filled_and_sent() -> None:
    components = [
        {"type": "HEADER", "format": "TEXT", "text": "About {{1}}"},
        {"type": "BODY", "text": "Hi {{first_name}}, {{ company }} will call you, {{first_name}}."},
    ]
    assert cloud.template_parts(components) == 3
    text = cloud.template_text(components)
    assert cloud.fill(text, ["Asha", "Example Homes"]) == (
        "Hi Asha, Example Homes will call you, Asha."
    )
    assert cloud.template_send(components, ["Asha", "Example Homes", "your visit"]) == {
        "values": ["Asha", "Example Homes"],
        "names": ["first_name", "company"],
        "title": {"text": "your visit"},
    }
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"messages": [{"id": "wamid.T1"}]})

    env = {
        "AC_WHATSAPP_APP_ID": "2222222222",
        "AC_WHATSAPP_APP_SECRET": "wa-secret",
        "AC_WHATSAPP_CONFIG_ID": "3333333333",
        "AC_WHATSAPP_WEBHOOK_VERIFY_TOKEN": "verify-wa",
        "AC_LEAD_DESK_TOKEN_KEY": "a2tra2tra2tra2tra2tra2tra2tra2tra2tra2tra2s=",
    }
    cfg = cloud.config(env)
    assert cfg is not None
    api = cloud.Cloud(cfg, httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    asyncio.run(
        api.send_template(
            "10001",
            TOKEN,
            to="919876543210",
            name="named_one",
            language="en",
            **cloud.template_send(components, ["Asha", "Example Homes", "your visit"]),
        )
    )
    assert seen[0]["template"]["components"] == [
        {"type": "header", "parameters": [{"type": "text", "text": "your visit"}]},
        {
            "type": "body",
            "parameters": [
                {"type": "text", "text": "Asha", "parameter_name": "first_name"},
                {"type": "text", "text": "Example Homes", "parameter_name": "company"},
            ],
        },
    ]


def test_what_this_app_cannot_fill_in_says_so() -> None:
    link = {"type": "BUTTONS", "buttons": [{"type": "URL", "url": "https://example.com/{{1}}"}]}
    assert rules.cannot_send([*body("Hello there"), link])
    plain = {"type": "BUTTONS", "buttons": [{"type": "QUICK_REPLY", "text": "Yes"}]}
    assert rules.cannot_send([*body("Hello there"), plain]) is None


def test_an_automatic_message_puts_each_value_where_it_belongs() -> None:
    turned = body("Hello from {{1}}. Dear {{2}}, thanks for asking.")
    assert inbox.own_values("Asha", "Example Homes", turned) == ["Example Homes", "Asha"]
    assert rules.auto_fits(turned)
    assert not rules.auto_fits(body("Hi {{1}}, we meet on {{2}} as agreed."))


def test_a_message_nobody_named_gets_a_name_from_its_words() -> None:
    assert inbox.made_name("Hi {{1}}, your visit is booked for {{2}}.") == "your_visit_is_booked"
    assert inbox.made_name("नमस्ते {{1}}, धन्यवाद।") == "message"


@pytest.mark.parametrize("language", ["en", "hi", "mr", "en_US", "ta"])
def test_the_button_that_stops_offers_is_understood_when_it_comes_back(language: str) -> None:
    words = rules.stop_button(language)
    assert len(words) <= rules.BUTTON_LIMIT and rules.is_stop_button(words)


def test_the_bell_tells_only_what_changed_and_matters() -> None:
    line = template_news.news("PENDING", "APPROVED", "visit_reminder")
    assert line == ("WhatsApp approved “Visit reminder”", "You can use it now.")
    assert template_news.news("APPROVED", "FLAGGED", "visit_reminder") is None
    assert template_news.news("APPROVED", "APPROVED", "visit_reminder") is None
    turned = template_news.news(
        "APPROVED", "APPROVED", "x", kind_before="UTILITY", kind="MARKETING"
    )
    assert turned is not None and "offer" in turned[0]


@pytest.mark.parametrize(
    ("name", "called"),
    [
        ("Asha Example", "Asha"),
        ("~Asha", "Asha"),
        ("आशा उदाहरण", "आशा"),
        ("Dr. Asha Example", "Dr. Asha Example"),
        ("+91 98765 22222", "there"),
        ("98765 22222", "there"),
        ("New WhatsApp contact", "there"),
        ("Unnamed lead", "there"),
        ("", "there"),
    ],
)
def test_nobody_is_greeted_by_a_number_or_a_stand_in(name: str, called: str) -> None:
    assert inbox.first_name(name) == called
