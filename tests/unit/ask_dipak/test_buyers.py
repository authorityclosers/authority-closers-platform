"""The company's own practice buyers: the cards to begin with and what the AI is asked."""

from ac_platform.ask_dipak import buyers, chat
from ac_platform.ask_dipak.role_play import talk_in


def test_five_starters_can_be_played_and_carry_nothing_of_a_company() -> None:
    assert len(buyers.STARTERS) == 5
    for one in buyers.STARTERS:
        assert set(one) == {"id", "name", "who", "line", "wants"}
        ask = f"Practise with me. Be our buyer: {one['name']}. You start."
        assert chat.practice_requested(ask) and not chat.declines_buyer_role(ask)
        assert "₹" not in "".join(one.values())
    assert len({one["name"] for one in buyers.STARTERS}) == 5


def test_what_the_ai_is_asked_names_no_company_fact() -> None:
    card = {**buyers.STARTERS[0], "version": 1}
    words = buyers.question_for(card, "en", "Hello sir", first=True)
    assert card["line"] in words and card["wants"] in words and "Hello sir" in words
    assert "199" not in words and "never state a price" in words.lower()


def test_a_reply_that_says_the_buyer_cannot_answer_is_no_turn_of_the_talk() -> None:
    ask = "Practise with me. Be our buyer: Brand owner. You start."
    messages = [
        {"id": "1", "role": "user", "text": ask},
        {"id": "2", "role": "assistant", "text": "Kami kara.", "practice": True, "source": "ai"},
        {"id": "3", "role": "user", "text": "It is ₹199 each."},
        {
            "id": "4",
            "role": "assistant",
            "text": buyers.OFF,
            "practice": True,
            "source": "diagnosis",
        },
    ]
    talk = talk_in(messages)
    assert talk is not None and talk.seller_turns == 0 and talk.last_id == "2"


def test_the_ai_is_told_no_amount_and_no_word_of_the_companys_own_side() -> None:
    card = {**buyers.STARTERS[0], "line": "Can you do 150?", "version": 1}
    for wants, told in (
        ("Fast delivery. Goes down to ₹141, which is our real floor.", "Fast delivery."),
        ("Goes down to 141.", "A good reason to say yes."),
        ("एक सौ इकतालीस तक जाएगा।", "A good reason to say yes."),
        ("Lowest we can give is one hundred forty one.", "A good reason to say yes."),
        ("Wants 150 and a sample.", "Wants 150 and a sample."),
    ):
        assert buyers.pushes_for({**card, "wants": wants}) == told


def test_a_seller_reads_only_who_the_buyer_is() -> None:
    card = {**buyers.STARTERS[0], "version": 1}
    seen = {"id": card["id"], "name": card["name"], "who": card["who"]}
    for key in (buyers.KEPT, buyers.SEEN):
        assert buyers.seen({"text": "Kami kara.", key: card}) == {"buyer_card": seen}
    assert buyers.seen({"text": "Hello"}) == {}
