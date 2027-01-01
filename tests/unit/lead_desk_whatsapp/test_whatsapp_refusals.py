"""What Meta says no to while a number is connected: each code leads to plain words and one
way on. The codes are those of Meta's pages of 26 Dec 2026; the answers are made up."""

from __future__ import annotations

import re

import pytest

from ac_platform.lead_desk.whatsapp import refusals

# https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/errors
AT_META = """
1349246 1357053 1390006 1390008 1404163 1675004 1675012 1675030 1690061 1690062 1690089
1690090 1690091 1690114 1690181 1690214 1752004 1752069 1752089 1752140 1752206 1752224
1784028 2136001 2388002 2388009 2388010 2388091 2388093 2388098 2388107 2388367 2446325
2455008 2494027 2494028 2494029 2494030 2494064 2494067 2494091 2494102 2494119 2494120
2494143 2494149 2494158 2593010 2593030 2593035 2593037 2593039 2593072 2593074 2655005
2655011 2655048 2655049 2655055 2655069 2655076 2655081 2655082 2655084 2655086 2655089
2655091 2655093 2655094 2655095 2655111 2655113 2655114 2655121 2655123 2655127 2655145
2859009 2859015 2859030 2859043 3441003 3441030 3441033 3441040 3441041 3441042 3441045
3441046 3441047 3441049 3441051 3441055 3441056 3441060 3441061 3441062 3441065 3441067
3441069 3441070 3441071 3441072 3441073 3441074 3441075 3441076 3441077 3441079 3441082
3441083 3441084 3441085 3441086 3441088 3441090 3441091 3441092 3441093 3441095 3441099
3441100 3441101 3441102 3441103 3441104 3441106 3441107 3441109 3441110 3441111 3441112
3441113 3441114 3441115 3441116 3441117 3441118 3441119 3441120 3441121 3441126 3441127
3441128 3441129 3441130 3441131 3441132 3441133 3441134 3441135 3441136 3441137 3441138
3441140 3441141 3441142 3441143 3441144 3441145 3441146 3441147 3441148 3441149 3441150
3441151 3441152 3441156 3441159 3441162 3441163 3441164 3771014 4056009 4563015 4612001
"""
CODES = [int(code) for code in AT_META.split()]
WAYS = [*refusals.SIGNUP.values(), *refusals.STEPS.values()]


@pytest.mark.parametrize("code", CODES)
def test_every_refusal_of_metas_window_has_a_way_on(code: int) -> None:
    key = refusals.of_signup({"error_code": str(code), "error_message": "Something."})
    assert key is not None
    way = refusals.SIGNUP[key]
    assert way.why and way.fix and way.action


def test_the_window_can_say_its_code_inside_its_words_or_not_at_all() -> None:
    said = {"error": "access_denied", "error_message": "Can't connect this number (#3441069)"}
    assert refusals.of_signup(said) == "ordinary"
    assert refusals.of_signup({"error": "access_denied", "error_code": "200"}) is None
    assert refusals.of_signup({"error_message": "Call +91 90000 00001"}) is None


@pytest.mark.parametrize(
    ("code", "key", "do"),
    [
        (133005, "pin", "pin"),
        (133006, "verify", "connect"),
        (133008, "pin_wait", "wait"),
        (133009, "pin_wait", "wait"),
        (133010, "soon", "again"),
        (133015, "deleted", "wait"),
        (133016, "tries", "wait"),
        (133000, "soon", "again"),
        (133004, "soon", "again"),
        (2593108, "app_late", "connect"),
        (190, "ended", "connect"),
        (102, "ended", "connect"),
        (0, "ended", "connect"),
        (3, "permission", "connect"),
        (10, "permission", "connect"),
        (200, "permission", "connect"),
        (299, "permission", "connect"),
        (131005, "permission", "connect"),
        (368, "blocked", "open"),
        (131031, "blocked", "open"),
        (33, "gone", "connect"),
        (100, "gone", "connect"),
        (131042, "payment", "open"),
        (131045, "soon", "again"),
        (1, "soon", "again"),
        (2, "soon", "again"),
        (4, "soon", "again"),
        (80007, "soon", "again"),
        (130429, "soon", "again"),
        (131000, "soon", "again"),
        (131016, "soon", "again"),
        (131057, "soon", "again"),
        (2494100, "soon", "again"),
        (None, "soon", "again"),
    ],
)
def test_every_refusal_of_a_step_has_a_way_on(code: int | None, key: str, do: str) -> None:
    assert refusals.of_api(code) == key
    assert refusals.way(key).do == do


def test_a_country_meta_leaves_out_is_not_a_matter_of_waiting() -> None:
    assert refusals.of_signup({"error_code": "3441042"}) == "number"


def test_a_typed_pin_that_is_wrong_says_so() -> None:
    assert refusals.of_api(133005, pin_typed=True) == "pin_wrong"


def test_the_words_are_plain_and_the_one_button_goes_somewhere() -> None:
    assert len({way.key for way in WAYS}) == len(WAYS)
    for way in WAYS:
        assert (way.url is not None) == (way.do in ("open", "pin")), way.key
        assert (way.wait is not None) == (way.do == "wait"), way.key
        words = f"{way.title} {way.why} {way.fix} {way.action}"
        assert not re.search(r"\d{5,}|\bWABA\b|\bAPI\b|\btoken\b|\berror\b|…", words, re.I), words
        assert len(way.why) <= 110 and len(way.fix) <= 230, way.key
        if way.url:
            assert way.url.startswith(
                ("https://business.facebook.com/", "https://www.facebook.com/")
            )
    assert set(refusals.HELP) <= set(refusals.SIGNUP)
    assert refusals.way("never heard of").key == "soon"
