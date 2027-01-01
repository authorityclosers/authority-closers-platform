"""How sellers' own words find the company's answers: a made-up company's questions, and what
its sellers type in English, Hinglish, Hindi and Marathi.

``right``: the same thing is asked, so its answer is the answer. ``near``: only part of it is
asked, so that answer may be offered as the closest, never as the answer. ``wrong``: nobody
answered this, so no answer may stand as the answer.
"""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from ac_platform.ask_dipak import founders_brain
from ac_platform.ask_dipak.founders_brain_match import closeness, fit, in_parts, named_part

NOW = datetime(2027, 1, 2, 9, tzinfo=UTC)

COMPANY = {
    "fees": "What are the fees of the course?",
    "refund": "Do we give a refund?",
    "refund_days": "How many days does a refund take?",
    "guarantee": "प्लेसमेंट की गारंटी है क्या?",
    "salary": "What salary do students get after placement?",
    "duration": "How long is the course?",
    "emi": "Can the fees be paid in instalments?",
    "certificate": "Course ke baad certificate milta hai kya?",
    "batch": "When does the next batch start?",
    "office": "Where is our office?",
    "online": "क्लास ऑनलाइन होते हैं या ऑफलाइन?",
    "recording": "मिस्ड क्लासची रेकॉर्डिंग मिळते का?",
    "demo": "Is there a free demo class?",
    "language": "Which language are the classes taught in?",
    "eligibility": "Who is eligible to join the course?",
    "documents": "प्रवेशासाठी कोणती कागदपत्रे लागतात?",
    "scholarship": "Do we have a scholarship for girls?",
    "laptop": "Is a laptop required for the class?",
    "gst": "Is GST included in the fees?",
    "trainer": "Who is the trainer for the advanced batch?",
}

RIGHT = [
    ("fees kitni hai", "fees"),
    ("course ki fees kya hai", "fees"),
    ("कोर्स की फीस कितनी है?", "fees"),
    ("कोर्सची फी किती आहे", "fees"),
    ("how much does the course cost", "fees"),
    ("coursechi fees kiti aahe", "fees"),
    ("refund milega kya", "refund"),
    ("paise wapas milenge kya", "refund"),
    ("क्या रिफंड मिलता है", "refund"),
    ("refund kitne din me milta hai", "refund_days"),
    ("how long does the refund take", "refund_days"),
    ("placement ki guarantee", "guarantee"),
    ("is placement guaranteed?", "guarantee"),
    ("placment ki garanty milegi kya sir", "guarantee"),
    ("नोकरीची हमी आहे का?", "guarantee"),
    ("job guarantee hai kya", "guarantee"),
    ("course kitne mahine ka hai", "duration"),
    ("कोर्स का समय कितने महीने का है", "duration"),
    ("कोर्स किती महिन्यांचा आहे", "duration"),
    ("emi me fees de sakte hai kya", "emi"),
    ("फीस किस्तों में दे सकते हैं?", "emi"),
    ("फी हप्त्यांमध्ये भरता येते का", "emi"),
    ("certificate milega kya", "certificate"),
    ("कोर्स के बाद सर्टिफिकेट मिलेगा?", "certificate"),
    ("do students get a certificate after the course", "certificate"),
    ("next batch kab start hoga", "batch"),
    ("अगली बैच कब शुरू होगी", "batch"),
    ("पुढची बॅच कधी सुरू होते", "batch"),
    ("office kaha hai", "office"),
    ("आपका ऑफिस कहाँ है", "office"),
    ("what is the office address", "office"),
    ("class online hai ya offline", "online"),
    ("missed class recording milegi kya", "recording"),
    ("free demo class hai kya", "demo"),
    ("क्लास की भाषा कौन सी है", "language"),
    ("admission ke liye konse documents chahiye", "documents"),
    ("ladkiyon ke liye scholarship hai kya", "scholarship"),
    ("laptop zaruri hai kya class ke liye", "laptop"),
]

NEAR = [
    ("refund ka status kaise dekhe", "refund"),
    ("advanced batch ki fees kitni hai", "fees"),
    ("placement ki guarantee freshers ko bhi hai kya", "guarantee"),
    ("when does the demo class start", "demo"),
    ("laptop ka configuration kya chahiye", "laptop"),
    ("scholarship kitni milti hai", "scholarship"),
    ("certificate government approved hai kya", "certificate"),
    ("advanced course ka trainer kaun hai", "trainer"),
    ("office kab khulta hai", "office"),
    ("kya fees kam ho sakti hai", "fees"),
]

WRONG = [
    "hostel ki fees kitni hai",
    "placement kitne logo ka hua last year",
    "kya aap franchise dete ho",
    "customer phone nahi utha raha",
    "parking hai kya office me",
    "exam kab hoga",
    "exam fail hua to kya hoga",
    "course ka syllabus kya hai",
    "ट्रेनर का अनुभव कितना है",
    "competitor ki fees humse kam hai",
    "महिन्याला किती पगार देणार मला",
    "how do I ask for a referral",
    "batch size kitna hai",
    "certificate kho gaya to dobara milega kya",
    "can I change my batch",
    "refund ke baad dobara join kar sakte hai kya",
]


# Written after the word list was made. Some find nothing, which is allowed; none may be told
# another question's answer.
LATER = [
    ("sir fees bata do", "fees"),
    ("फी किती", "fees"),
    ("course price?", "fees"),
    ("money back hota hai kya", "refund"),
    ("रिफंड मिळेल का", "refund"),
    ("रिफंड किती दिवसात मिळतो", "refund_days"),
    ("jobs ki guarantee dete ho", "guarantee"),
    ("प्लेसमेंटची गॅरंटी आहे का", "guarantee"),
    ("course duration", "duration"),
    ("कोर्स कितने दिन का है", "duration"),
    ("installment me pay kar sakte hai", "emi"),
    ("कोर्स पूर्ण झाल्यावर प्रमाणपत्र मिळते का", "certificate"),
    ("when is the next batch starting", "batch"),
    ("nayi batch kab se hai", "batch"),
    ("ऑफिस कुठे आहे", "office"),
    ("office ka location bhejo", "office"),
    ("क्लासेस ऑनलाइन आहेत की ऑफलाइन", "online"),
    ("recorded lectures milte hai kya agar class miss ho jaye", "recording"),
    ("medium of teaching hindi ya english", "language"),
    ("admission documents list", "documents"),
    ("eligibility kya hai", "eligibility"),
    ("मुलींसाठी शिष्यवृत्ती आहे का", "scholarship"),
    ("kya laptop hona zaroori hai", "laptop"),
    ("fees me GST included hai", "gst"),
    ("refund policy after 7 days", None),
    ("second batch ki fees", None),
    ("trainer ki salary kitni hai", None),
    ("placement fees alag se hai kya", None),
    ("office timing kya hai", None),
    ("free laptop milega kya", None),
    ("certificate ki fees kitni hai", None),
    ("course kab start hoga", None),
    ("demo ki recording milegi kya", None),
    ("salary kitni milegi mujhe", None),
    ("scholarship kab milegi", None),
    ("online class ki fees kitni hai", None),
]


def best(asked: str) -> tuple[bool, str] | None:
    found = [
        (match.alone, match.score, name)
        for name, question in COMPANY.items()
        if (match := fit(asked, question, own=True)) is not None
    ]
    return (max(found)[0], max(found)[2]) if found else None


@pytest.mark.parametrize(("asked", "name"), RIGHT)
def test_the_same_question_as_sellers_type_it_gets_its_answer(asked: str, name: str) -> None:
    assert best(asked) == (True, name)


@pytest.mark.parametrize(("asked", "name"), NEAR)
def test_a_question_that_is_only_close_never_gets_an_answer_as_its_own(
    asked: str, name: str
) -> None:
    assert best(asked) in ((False, name), None)


@pytest.mark.parametrize("asked", WRONG)
def test_a_question_nobody_answered_gets_no_answer_as_its_own(asked: str) -> None:
    found = best(asked)
    assert found is None or found[0] is False


def test_sentences_written_later_are_mostly_found_and_never_wrongly_answered() -> None:
    found = {asked: best(asked) for asked, _ in LATER}
    told = {asked: answer[1] for asked, answer in found.items() if answer and answer[0]}
    meant = dict(LATER)
    assert {asked: name for asked, name in told.items() if meant[asked] != name} == {}
    assert len(told) >= 18


@pytest.mark.parametrize(
    ("asked", "question"),
    [
        ("fees of the 6 month course", "fees of the 3 month course"),
        ("3 महीने के कोर्स की फीस", "What are the fees of the 6 month course?"),
        ("fees without gst", "What are the fees with GST?"),
        ("python course fees", "java course fees"),
        ("refund process", "What is the refund policy?"),
        ("refund kab milega", "Who approves a refund?"),
        ("Can a customer cancel after delivery?", "Can a customer cancel before delivery?"),
        ("delivery ke baad cancel hoga kya", "Can a customer cancel before delivery?"),
        ("What should I not promise about delivery?", "What should I promise about delivery?"),
        ("delivery ka promise nahi karna hai kya", "What should I promise about delivery?"),
    ],
)
def test_one_different_word_that_matters_is_another_question(asked: str, question: str) -> None:
    match = fit(asked, question, own=True)
    assert match is None or match.alone is False


def test_a_word_said_alone_is_the_question_only_when_that_is_all_that_was_asked() -> None:
    assert fit("fees?", "What are the fees?", own=True) is not None
    assert fit("yes", "What are the fees?", own=True) is None
    assert fit("company", "What does the company do?", own=True) is None


def test_the_brains_own_search_finds_a_half_typed_word_and_not_everything() -> None:
    assert closeness("refu", "Do we give a refund?", "Never.") > 0
    assert closeness("वापस पैसे", "Do we give a refund?", "Never.") == 0
    assert closeness("scholarsh", "Do we give a refund?", "Never.") == 0
    assert closeness("beads", "Do we give a refund?", "Only in beads.") > 0


def test_the_founders_note_says_when_it_is_only_the_closest() -> None:
    note = founders_brain.founder_message(
        {"question_id": "a1", "kind": "own", "question": "Q?", "text": "A.", "alone": False}, "t"
    )
    assert note["closest"] is True and note["label"] == founders_brain.CLOSEST_LABEL
    assert note["founder_question"] == "Q?" and "owner_only" not in note


WEEK = (
    "Training: where do I start?",
    "Training day one: Know the chair",
    "Training day two: Learn to ask",
    "Training day three: Hard questions",
    "Training day four: The test",
    "Training day five: First real talks",
    "Training day six: Offer and money",
    "Training day seven: Look back",
    "Practice play one",
    "Practice play two",
    "Fees on day 5 of the sale",
    "Can we deliver by day 5?",
)


def entries(*questions: str) -> list[founders_brain.Entry]:
    return [
        founders_brain.Entry(str(at), "own", "Training", text, "Made-up words.", False, NOW)
        for at, text in enumerate(questions)
    ]


def found(asked: str) -> tuple[bool, str] | None:
    fits = [
        (fit.alone, fit.score, one.question) for one in entries(*WEEK) if (fit := one.fit(asked))
    ]
    return (max(fits)[0], max(fits)[2]) if fits else None


@pytest.mark.parametrize(
    "asked",
    (
        "day 5",
        "Day-5",
        "day5",
        "Day no. 5",
        "training day 5",
        "Training day five",
        "what do I do on day 5?",
        "show me the 5th day of training",
        "fifth day",
        "din 5",
        "training ka paanchva din",
        "5va din",
        "पाचवा दिवस",
        "ट्रेनिंग का पाँचवाँ दिन",
        "दिवस ५",
        "day 5 real talks",
    ),
)
def test_a_day_asked_for_by_its_number_is_that_day(asked: str) -> None:
    assert found(asked) == (True, "Training day five: First real talks")


def test_other_numbered_parts_are_found_too_and_one_that_is_missing_is_not_another() -> None:
    assert found("play 2") == found("second play") == (True, "Practice play two")
    assert found("training day 1") == (True, "Training day one: Know the chair")
    for asked in ("training day 9", "practice play 7", "day 12"):
        assert found(asked) is None, asked


@pytest.mark.parametrize(
    "asked",
    (
        "5 days",
        "in 5 days",
        "how many calls per day 5 or 10",
        "per day 5 calls",
        "every day 5 people",
        "ek din 5 call",
        "day 5%",
        "day ₹5",
        "₹5",
        "5",
        "5 copies",
        "price for 5",
        "day 1,500",
        "day 98765 43210",
        "98765 43215",
        "is day delivery 5 rupees",
        "refund by day 5",
    ),
)
def test_a_count_a_price_or_a_phone_number_is_no_day(asked: str) -> None:
    assert (found(asked) or (False,))[0] is False
    five = "Training day five: First real talks"
    here = entries(five)[0].fit(asked)
    assert here == fit(asked, five, "Made-up words.", own=True)


def test_numbers_outside_a_name_match_as_before() -> None:
    """Every question of the made-up company, however it is asked, fits as it did."""
    asked = [words for words, _ in RIGHT] + ["fees for 5", "refund in 7 days", "call 98765 43210"]
    for one in asked:
        for question in COMPANY.values():
            plain = fit(one, question, "Made-up words.", own=True)
            assert fit(one, question, "Made-up words.", own=True, parts=True) == plain
    # Nor does a customer's message find a lesson: for them "day 5" is a date.
    assert fit("day 5", "Training day five: First real talks", own=True) is None


def test_a_name_is_only_the_name_of_a_part() -> None:
    assert named_part("Training day five: First talks") == ("day", 5, "First talks")
    assert named_part("Day 5 - First talks") == ("day", 5, "First talks")
    assert named_part("Day no. 5") == ("day", 5, "")
    assert named_part("पहिला दिवस: आमची गोष्ट") == ("day", 1, "आमची गोष्ट")
    for text in (
        "Follow up on day 3",
        "Can we deliver by day 5?",
        "What happens on the first day of a sale?",
        "5 days",
        "Day 1 to day 5",
        "Each day 5 calls",
        "Our story",
        "",
    ):
        assert named_part(text) is None, text


def test_numbered_parts_stand_by_their_number_and_all_else_where_it_was() -> None:
    typed = ["b", "Day three", "Play two", "Day one: x", "a", "Play one", "Day 2"]
    assert in_parts(typed, lambda _: "", lambda one: one) == [
        *("b", "Day one: x", "Play one", "Day 2", "a", "Play two", "Day three")
    ]
    # Two series, each under its own topic.
    rows = [("x", "Day 2"), ("y", "Day 1"), ("x", "Day 1")]
    assert in_parts(rows, lambda one: one[0], lambda one: one[1]) == [
        *(("x", "Day 1"), ("y", "Day 1"), ("x", "Day 2"))
    ]
