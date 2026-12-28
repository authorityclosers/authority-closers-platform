"""AI replies: what the rules decide before and after the model, and what the model sees."""

import json
from typing import Any

import pytest

from ac_platform.lead_desk.ai_replies import intent, prompt, rules
from tests.unit.lead_desk_ai_replies.businesses import CASES, COACHING, HOMES, MODEL_CASES, SMILES


@pytest.mark.parametrize("case", CASES, ids=lambda case: case.message[:40])
def test_the_rules_hand_off_or_stop_before_any_model(case: object) -> None:
    from tests.unit.lead_desk_ai_replies.businesses import Case

    assert isinstance(case, Case)
    decided = rules.before(case.message, case.business, window_open=True)
    if case.expect == "reply":
        assert decided.go, decided
    else:
        assert not decided.go and decided.reason == case.expect, decided
        assert decided.stop == (case.expect == "opt_out")


@pytest.mark.parametrize("case", MODEL_CASES, ids=lambda case: case.message[:40])
def test_what_only_the_model_can_judge_goes_to_it(case: object) -> None:
    from tests.unit.lead_desk_ai_replies.businesses import Case

    assert isinstance(case, Case)
    assert rules.before(case.message, case.business, window_open=True).go


def test_no_reply_outside_the_window_without_a_profile_or_without_words() -> None:
    assert rules.before("Site visit?", HOMES, window_open=False).reason == "window"
    assert rules.before("Site visit?", rules.Settings(), window_open=True).reason == "no_profile"
    assert rules.before("  ", HOMES, window_open=True).reason == "not_text"
    # A stop word still counts outside the window: no automatic message, ever.
    assert rules.before("STOP", HOMES, window_open=False).reason == "opt_out"
    # "stop" inside a sentence about the business isn't a stop.
    assert rules.before("Which bus stop is near the site?", HOMES, window_open=True).go


def test_a_draft_is_checked_before_it_can_go() -> None:
    ok = rules.after(
        "Yes, site visits are every day 10am to 7pm.", HOMES, model_handoff=False, model_reason="ok"
    )
    assert ok.ok and ok.reply.startswith("Yes")
    priced = rules.after(
        "The 3 BHK starts at ₹92 lakh.", HOMES, model_handoff=False, model_reason="ok"
    )
    assert not priced.ok and priced.reason == "blocked_reply" and "names a price" in priced.notes
    # Price answers allowed: the same kind of words may go.
    assert rules.after(
        "The fee is Rs 45,000 a year.", COACHING, model_handoff=False, model_reason="ok"
    ).ok
    made_up = rules.after(
        "Call us on +91 98765 43210 or mail sales@fictional.example, see www.fictional.example",
        SMILES,
        model_handoff=False,
        model_reason="ok",
    )
    assert not made_up.ok and len(made_up.notes) == 3
    handed = rules.after("", HOMES, model_handoff=True, model_reason="off_topic")
    assert (handed.ok, handed.reason) == (False, "off_topic")
    assert rules.after("", HOMES, model_handoff=True, model_reason="weird").reason == "unsure"
    assert rules.after("  ", HOMES, model_handoff=False, model_reason="ok").reason == "unsure"
    assert len(rules.after("x" * 2000, HOMES, model_handoff=False, model_reason="ok").reply) == 700


def test_settings_round_trip_and_default_to_suggest() -> None:
    assert rules.read({}).mode == "suggest"
    assert rules.read({"ai_replies": {"mode": "loud"}}).mode == "suggest"
    stored = rules.as_config(HOMES)
    again = rules.read({"ai_replies": stored})
    assert again == HOMES
    assert rules.read({"ai_replies": {**stored, "channels": ["whatsapp", "sms"]}}).channels == (
        "whatsapp",
    )


def test_the_model_sees_only_the_business_the_lead_and_this_conversation() -> None:
    system, user = prompt.build(
        HOMES,
        channel="whatsapp",
        lead_name="Asha Fictional",
        turns=[
            prompt.Turn("in", "Hi"),
            prompt.Turn("out", "Hello! How can we help?"),
            prompt.Turn("in", "क्या साइट विजिट रविवार को हो सकती है?"),
        ],
    )
    assert "Fictional Homes" in system and "Site office open 10am-7pm" in system
    assert "Devanagari" in user and "Never give prices" in system
    assert "WhatsApp" in system and "not a general assistant" in system
    assert "Lead's first name: Asha" in user and "form" not in user.casefold()
    assert json.dumps("क्या साइट विजिट रविवार को हो सकती है?", ensure_ascii=False) in user
    assert "unknown" in prompt.build(HOMES, channel="whatsapp", lead_name="", turns=[])[1]
    coaching, _ = prompt.build(COACHING, channel="instagram", lead_name="", turns=[])
    assert "exactly as the business facts state them" in coaching and "Instagram" in coaching
    # A price for many is for who takes many.
    assert "Never put the lowest price forward for fewer pieces" in coaching
    assert "lowest price" not in system


def test_no_lead_ads_data_reaches_the_model() -> None:
    """The Leads app's App Review declared that no AI provider receives lead data from
    Meta: the prompt has no form answers at all, and no name for a lead-ads lead."""
    import asyncio
    from datetime import UTC, datetime
    from types import SimpleNamespace
    from uuid import uuid4

    from ac_platform.lead_desk.ai_replies import service

    class Rows:
        def __init__(self, rows: list[Any]) -> None:
            self.rows = rows

        def all(self) -> list[Any]:
            return self.rows

    now = datetime.now(UTC)
    rows = [
        SimpleNamespace(
            id=uuid4(),
            direction="out",
            kind="template",
            body="Hi Asha, thanks!",
            status="sent",
            meta_time=now,
            created_at=now,
        ),
        SimpleNamespace(
            id=uuid4(),
            direction="in",
            kind="text",
            body="Site visit on Sunday?",
            media=None,
            meta_time=now,
            created_at=now,
        ),
    ]

    class Db:
        async def get(self, model: Any, key: Any) -> None:
            return None  # no Lead Desk settings: the default (suggest, no profile)

        async def scalars(self, query: Any) -> Rows:
            return Rows(list(reversed(rows)))  # newest first, as the query orders them

        async def scalar(self, query: Any) -> None:
            return None  # no website and no Instagram connected

    lead = SimpleNamespace(
        id=uuid4(),
        tenant_id=uuid4(),
        name="Asha Fictional",
        source="meta",
        phone="+919999000001",
        owner_person_id=None,
        pipeline_key=None,
        payload={"field_data": [{"name": "budget", "values": ["Under 1 crore"]}]},
    )
    ready = asyncio.run(service.prepare(Db(), lead, "whatsapp", now=now))  # type: ignore[arg-type]
    assert ready.lead_name == ""
    assert [turn.text for turn in ready.turns] == ["Site visit on Sunday?"]
    _, user = prompt.build(HOMES, channel="whatsapp", lead_name=ready.lead_name, turns=ready.turns)
    assert "Asha" not in user and "crore" not in user and "+91" not in user


def test_try_it_sends_the_sample_and_the_profile_only() -> None:
    import asyncio
    from uuid import uuid4

    from ac_platform.lead_desk.ai_replies import service

    class Db:
        async def get(self, model: Any, key: Any) -> Any:
            from types import SimpleNamespace

            return SimpleNamespace(config={rules.KEY: rules.as_config(HOMES)})

    ready = asyncio.run(
        service.prepare_try(Db(), uuid4(), "instagram", "Sunday site visit?")  # type: ignore[arg-type]
    )
    assert (ready.lead_id, ready.lead_name, ready.window_open) == (None, "", True)
    assert ready.settings == HOMES and service.decide(ready) is None
    system, user = prompt.build(
        ready.settings, channel=ready.channel, lead_name=ready.lead_name, turns=ready.turns
    )
    assert "Fictional Homes" in system and "Sunday site visit?" in user and "unknown" in user


def test_the_answer_is_read_strictly() -> None:
    assert prompt.read_answer('{"reply": "Yes, every day.", "handoff": false, "reason": "ok"}') == (
        prompt.Answer("Yes, every day.", False, "ok")
    )
    assert prompt.read_answer(
        'Sure! ```json\n{"reply": "", "handoff": true, "reason": "price"}```'
    ) == (prompt.Answer("", True, "price"))
    for bad in (
        None,
        "",
        "no json here",
        "{not json}",
        '{"reply": "", "handoff": false}',
        "[1, 2]",
    ):
        assert prompt.read_answer(bad).handoff


@pytest.mark.parametrize(
    "said",
    [
        "How can I trust you, I paid for another software and it was no use",
        "how can i trust you i paid for another software and it was no use",
        "I already paid for another software and it was useless",
        "We paid another company last year",
        "Pehle ek software ko paise diye the",
        "Pehle bhi ek company ko payment kiya tha, fraud nikla",
        "Mi eka dusrya software la paise dile hote, kahi upyog zala nahi",
        "पहले एक सॉफ्टवेयर को पैसे दिए थे, बेकार निकला",
        "आधी एका कंपनीला पैसे दिले होते, फसवणूक झाली",
        "We were cheated by another software company",
        "I tried another app, it was useless",
        "आम्ही दुसऱ्या कंपनीला पैसे दिले आहेत",
        "Last time I paid a company and got nothing",
        "I paid for one software before and it was no use",
    ],
)
def test_money_and_trouble_with_somebody_elses_product_is_a_question(said: str) -> None:
    assert rules.for_a_person(said) is None
    assert rules.before(said, HOMES, window_open=True).go


@pytest.mark.parametrize(
    "said",
    [
        "Aadhi paise dile, ajun login nahi",
        "Maine pehle hi payment kar diya",
        "I paid yesterday, no login yet",
        "I paid for another course yesterday",
        "Paid 5000 for the other course",
        "Eka course sathi paise bharle, ajun access nahi",
        "Maine ek software ke liye paise diye, login nahi aaya",
        "Maine dusre account se payment kar diya",
        "Payment done from another app",
        "Dusri company ne payment kar diya hai",
        "My other company has paid the advance",
        "I paid another company before. Today I paid the token",
        "Maine aapki company ko payment kar diya",
        "Company ko payment kar diya",
        "पेमेंट कर दिया",
        "I paid for one software from you before, now I want another",
        "I have paid for some software here last week",
        "We paid the other company account you gave",
        "Ek platform fee ka payment kar diya",
        "I paid 2000 before for one app but no confirmation",
        "I paid for one course last month, when will the classes start",
        "Maine pehle ek course ke liye paise diye the, class kab shuru hogi",
        "Galti se dusri company ko payment kar diya",
    ],
)
def test_a_payment_to_us_stays_one(said: str) -> None:
    assert rules.for_a_person(said) == "payment"


@pytest.mark.parametrize(
    "said",
    [
        "I paid you 5000 and it is a fraud",
        "Ek fraud company hai",
        "Fraud nikla",
        "Pehle ek company ko payment kiya tha, fraud nikla. Aap bhi fraud ho",
        "I will go to another company, worst service",
        "I will move to another company because this is useless",
        "Another company is better, you are useless",
        "We paid another company last year, nobody replied to my messages",
        "I paid another software. Your support is pathetic",
        "I paid for another course, I want refund",
        "I used another app before. This app is useless",
        "Pehle dusra software use kiya tha. Yeh bakwas hai",
        "I paid another company, now this is a scam too",
        "I bought another app, support here is useless",
    ],
)
def test_a_complaint_about_us_stays_one(said: str) -> None:
    assert rules.for_a_person(said) == "complaint"


@pytest.mark.parametrize(
    ("said", "price"),
    [
        ("3 lokansathi mahinyacha kharch kiti yeil?", True),
        ("खर्च किती येईल?", True),
        ("महीने का खर्चा कितना आएगा?", True),
        ("Kharcha kitna hoga", True),
        ("Paise kiti vachtil?", False),
        ("Vel kiti lagel?", False),
        ("Paisa kitne din mein aayega?", False),
        ("पैसे किती दिवसात परत मिळतात?", False),
        ("खर्च कितना कम होगा?", False),
    ],
)
def test_the_price_question_in_its_other_order(said: str, price: bool) -> None:
    assert intent.asks_price(said) is price
    assert (rules.before(said, HOMES, window_open=True).reason == "price") is price


def _by_person(draft: str) -> str:
    checked = rules.after(draft, HOMES, model_handoff=False, model_reason=None, by_person=True)
    assert checked.ok, checked.notes
    return checked.reply


@pytest.mark.parametrize(
    ("draft", "left"),
    [
        (
            "Yes, we can show you a demo. Which day suits you? Our team will confirm the time.",
            "Yes, we can show you a demo. Which day suits you?",
        ),
        (
            "Great! Tomorrow at 11 am, and a person from the business will confirm the time.",
            "Great! Tomorrow at 11 am.",
        ),
        (
            "The visit is at our office on Sunday. The exact time will be confirmed by our team.",
            "The visit is at our office on Sunday.",
        ),
        (
            "Kal subah 11 baje theek hai. Hamari team aapse time confirm karegi.",
            "Kal subah 11 baje theek hai.",
        ),
        ("कल सुबह 11 बजे ठीक है। हमारी टीम समय कन्फर्म करेगी।", "कल सुबह 11 बजे ठीक है।"),
        ("उद्या सकाळी ११ वाजता चालेल. आमची टीम वेळ कन्फर्म करेल.", "उद्या सकाळी ११ वाजता चालेल."),
        (
            "Yes, we are open on Sunday, but our team will confirm the time.",
            "Yes, we are open on Sunday.",
        ),
        (
            "We are open on Sunday. Dr. Mehta's team will confirm the time.",
            "We are open on Sunday.",
        ),
    ],
)
def test_who_sends_the_draft_confirms_the_time_himself(draft: str, left: str) -> None:
    assert _by_person(draft) == left
    # Where the AI answers alone a person does confirm it.
    alone = rules.after(draft, HOMES, model_handoff=False, model_reason=None)
    assert alone.reply == draft


@pytest.mark.parametrize(
    "draft",
    [
        "Our team will confirm the time.",
        "A person will write the exact price here. Which day suits you?",
        "Aap time confirm kar dijiye, hum ready hain.",
        "We will call you tomorrow at 11 am.",
        "Can you confirm the time?",
        "Our office is open every day.\n\nSee you there.",
        # More than an open time would go, or half a sentence would stay.
        "Sunday is fine. Our team will confirm the visit and send you the address.",
        "Sure. Main aapka visit Sunday 11 baje confirm karta hu.",
        "Sunday is fine. Once you pay, we will confirm your appointment.",
        "Sunday is fine. Please note that our team will confirm the time.",
    ],
)
def test_other_words_of_a_draft_stay(draft: str) -> None:
    assert _by_person(draft) == draft


def test_the_model_is_told_to_stay_with_the_product_and_with_open_questions() -> None:
    for by_person in (False, True):
        system, _ = prompt.build(
            HOMES, channel="whatsapp", lead_name="", turns=[], by_person=by_person
        )
        assert "stay with the one they are asking about" in system
        assert "it is the one this conversation is about" in system
        assert "14. If an earlier question of theirs" in system
        assert "say in one short sentence that a person will write the answer here" in system
