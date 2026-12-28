"""The reply is in the language and the letters they write in, and anger goes to a person."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from ac_platform.lead_desk.ai_replies import closing, fits, holding, prompt, rules
from ac_platform.lead_desk.ai_replies.prompt import Turn


def they(*texts: str) -> list[Turn]:
    return [Turn("in", text) for text in texts]


@pytest.mark.parametrize(
    ("said", "tongue"),
    [
        (("नमस्कार", "किचन करायचे आहे", "पिंपरीत", "L shape"), "mr"),
        (("मुझे किचन बनवाना है", "पुणे", "L shape"), "hi"),
        (("Kitchen karaycha aahe", "L shape"), "minglish"),
        (("दुसरी कंपनी स्वस्त देते म्हणतो. मी पण कमी करू का?",), "mr"),
        (("सोलापूरला किचन करून द्याल का?",), "mr"),
        (("पुणे",), "hi"),  # nothing tells: as before
    ],
)
def test_short_words_go_by_what_they_wrote_before(said: tuple[str, ...], tongue: str) -> None:
    assert fits.read(they(*said)).how == tongue


def test_the_model_hears_one_thing_about_the_language() -> None:
    settings = rules.Settings(mode="auto", business_name="Nandan Fictional Kitchens", about="We.")
    turns = they("किचन करायचे आहे", "L shape")
    _, user = prompt.build(settings, channel="whatsapp", lead_name="", turns=turns)
    assert "They write Marathi in Devanagari: your whole reply is in the same." in user
    assert "Latin" not in user


@pytest.mark.parametrize(
    ("reply", "how", "fine"),
    [
        ("Ho, 3D design free aahe, 35 te 40 divas lagtat.", "minglish", True),
        ("Puri order 35 te 40 divas gheते.", "minglish", False),
        ("Haan ji, Suryakiran सोलर se.", "hinglish", False),
        ("हो, BWP plywood मध्ये, laminate किंवा acrylic shutters सोबत.", "mr", True),
        ("Haan, L shape kitchen BWP plywood mein banti hai.", "mr", False),
        ("AI assistant.", "hi", True),
        ("Haan ji.", None, True),
    ],
)
def test_letters(reply: str, how: str | None, fine: bool) -> None:
    assert holding.in_their_letters(reply, how) is fine


def test_the_company_name_stays_as_it_is_written() -> None:
    assert holding.in_their_letters("Yes, this is नंदन.", "en", "Business name: नंदन")


@pytest.mark.parametrize(
    "said",
    [
        "aap log pagal ho kya, 3 baar poocha koi reply nahi deta",
        "teen baar message kiya",
        "koi reply nahi milta yahan",
    ],
)
def test_who_scolds_us_gets_a_person(said: str) -> None:
    assert rules.for_a_person(said) == "complaint"


@pytest.mark.parametrize("said", ["3 bar wali grill hai kya?", "kitchen 3 baar dekha, pasand hai"])
def test_who_does_not_scold_gets_an_answer(said: str) -> None:
    assert rules.for_a_person(said) is None


@pytest.mark.parametrize(
    ("text", "stays"),
    [
        (
            "Haan ji, ek free trial class kisi bhi weekday ko le sakte hain, aur shaam ko bhi "
            "hamare batches hote hain.",
            True,
        ),
        ("We have free trial classes in the evening.", True),
        ("Come on Sunday, we are free.", False),
        ("Shall we talk on a call in the evening?", False),
        ("Aap kal shaam ko free hain to aa jaiye.", False),
    ],
)
def test_a_fact_about_evenings_stays_and_a_time_of_its_own_goes(text: str, stays: bool) -> None:
    now = datetime(2026, 12, 26, 5, tzinfo=UTC)
    assert closing.without_own_times(text, "", now) == (text if stays else "")
