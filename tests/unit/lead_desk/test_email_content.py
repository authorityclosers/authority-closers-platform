from __future__ import annotations

from datetime import UTC, datetime
from email import message_from_bytes
from email.policy import default
from uuid import uuid4

import pytest

from ac_platform.lead_desk.email.content import (
    MAX_ATTACHMENT_BYTES,
    Attachment,
    ContentError,
    Outgoing,
    Rendered,
    address,
    render,
)


@pytest.mark.parametrize(
    "value",
    [
        "a@example.com\r\nBcc: thief@example.com",
        "a@example.com,b@example.com",
        "A <a@example.com>",
        "a..b@example.com",
        ".a@example.com",
        "a@-example.com",
        "a@example..com",
        "a@localhost",
        "a\x00@example.com",
        "a@" + "x" * 64 + ".com",
    ],
)
def test_recipient_cannot_change_envelope_or_inject_headers(value: str) -> None:
    with pytest.raises(ContentError):
        address(value)


def test_domain_normalization_preserves_local_part() -> None:
    assert address("Sales+Lead@EXAMPLE.COM") == "Sales+Lead@example.com"


@pytest.mark.parametrize(
    "payload",
    [
        "<img src=x onerror=alert(1)>",
        "<svg/onload=alert(1)>",
        "</p><script>alert(1)</script>",
        '" onclick="alert(1)',
        "&lt;script&gt;alert(1)&lt;/script&gt;",
    ],
)
def test_lead_merge_values_never_become_markup(payload: str) -> None:
    result = render("Hello {{firstName}}", "<p>Hello {{firstName}}</p>", {"firstName": payload})
    assert "<img" not in result.html and "<script" not in result.html and "<svg" not in result.html
    assert payload in result.text


def test_rich_body_removes_tracking_assets_and_active_content() -> None:
    result = render(
        "Hi",
        '<p style="background:url(https://tracker.example/p)">Hello</p>'
        '<img src="https://tracker.example/pixel">'
        '<iframe src="https://evil.example">hidden</iframe>'
        "<script>secret()</script><style>bad</style>",
        {},
    )
    assert result.html == "<p>Hello</p>"
    assert result.text == "Hello"


@pytest.mark.parametrize(
    "url",
    [
        "javascript:alert(1)",
        "data:text/html,hello",
        "//tracker.example",
        "https://name:pass@example.com",
        "https://example.com/\nbody",
        "https://[broken",
    ],
)
def test_links_cannot_execute_or_smuggle_credentials(url: str) -> None:
    result = render("Hi", f'<p><a href="{url}">Hello</a></p>', {})
    assert "href=" not in result.html


def test_safe_links_and_formatting_survive_and_attributes_escape() -> None:
    result = render(
        "Hi",
        "<h2>Welcome</h2><ul><li><b>One</b></li></ul>"
        '<a href="https://example.com/?a=1&amp;b=2" onclick="oops()">Read</a>',
        {},
    )
    assert "<h2>Welcome</h2>" in result.html
    assert "<li><b>One</b></li>" in result.html
    assert 'href="https://example.com/?a=1&amp;b=2"' in result.html
    assert "onclick" not in result.html


@pytest.mark.parametrize(
    "body",
    [
        '<a href="{{email}}">Hi</a>',
        "<p>{{unknown}}</p>",
        "<p>{{firstName</p>",
        "<p>bad}}</p>",
        "<p></p>",
        "x" * 100_001,
    ],
)
def test_invalid_templates_fail_instead_of_sending_unresolved_content(body: str) -> None:
    with pytest.raises(ContentError):
        render("Hello", body, {})


def test_missing_optional_variable_is_blank_but_header_controls_fail() -> None:
    assert render("Hi {{firstName}}", "<p>Hello {{project}}</p>", {}).subject == "Hi"
    with pytest.raises(ContentError):
        render("Hi {{firstName}}", "<p>Hello</p>", {"firstName": "x\r\nBcc: x@example.com"})


def test_mime_is_stable_personalized_and_keeps_references_and_attachments() -> None:
    email = Outgoing(
        uuid4(),
        "sender@example.com",
        "lead@example.com",
        render("Hi {{firstName}}", "<p>नमस्कार {{firstName}}</p>", {"firstName": "आशा"}),
        cc=("copy@example.com",),
        bcc=("private@example.com",),
        attachments=(Attachment("guide.pdf", "application/pdf", b"%PDF-test"),),
        in_reply_to="<previous@example.com>",
    )
    now = datetime.now(UTC)
    wire = email.mime(at=now)
    assert email.mime(at=now) == wire
    parsed = message_from_bytes(wire, policy=default)
    assert str(parsed["To"]) == "lead@example.com"
    assert str(parsed["Bcc"]) == "private@example.com"
    assert str(parsed["Subject"]) == "Hi आशा"
    assert str(parsed["Message-ID"]) == email.internet_message_id
    assert str(parsed["In-Reply-To"]) == "<previous@example.com>"
    assert list(parsed.iter_attachments())[0].get_payload(decode=True) == b"%PDF-test"  # type: ignore[attr-defined]
    assert "%PDF-test" not in repr(email)


def test_direct_internal_dto_cannot_bypass_html_sanitization() -> None:
    email = Outgoing(
        uuid4(),
        "sender@example.com",
        "lead@example.com",
        Rendered("Hi", '<p onclick="bad()">Hello</p><img src=x>', "wrong"),
    )
    wire = email.mime(at=datetime.now(UTC))
    assert b"onclick" not in wire and b"<img" not in wire
    assert b"wrong" not in wire


@pytest.mark.parametrize(
    "name,mime,data",
    [
        ("../bad.pdf", "application/pdf", b"x"),
        ("bad\r\n.pdf", "application/pdf", b"x"),
        ("evil.html", "text/html", b"x"),
        ("evil.exe", "application/pdf", b"x"),
        ("empty.pdf", "application/pdf", b""),
        ("big.pdf", "application/pdf", b"x" * (MAX_ATTACHMENT_BYTES + 1)),
    ],
)
def test_unsafe_attachments_are_refused(name: str, mime: str, data: bytes) -> None:
    with pytest.raises(ContentError):
        Attachment(name, mime, data)


def test_total_attachment_and_recipient_limits() -> None:
    safe = render("Hi", "Hello", {})
    with pytest.raises(ContentError):
        Outgoing(uuid4(), "s@example.com", "a@example.com", safe, cc=("A@example.com",))
    with pytest.raises(ContentError):
        Outgoing(
            uuid4(),
            "s@example.com",
            "a@example.com",
            safe,
            cc=tuple(f"p{i}@example.com" for i in range(10)),
        )
    with pytest.raises(ContentError):
        Outgoing(
            uuid4(),
            "s@example.com",
            "a@example.com",
            safe,
            attachments=tuple(Attachment(f"a{i}.pdf", "application/pdf", b"x") for i in range(6)),
        )
    attachment = Attachment("a.pdf", "application/pdf", b"x" * (MAX_ATTACHMENT_BYTES // 2 + 1))
    with pytest.raises(ContentError):
        Outgoing(
            uuid4(), "s@example.com", "a@example.com", safe, attachments=(attachment, attachment)
        )


def test_reply_header_and_time_are_validated() -> None:
    with pytest.raises(ContentError):
        Outgoing(
            uuid4(),
            "s@example.com",
            "a@example.com",
            render("Hi", "Hello", {}),
            in_reply_to="<x@example.com>\r\nBcc: x@example.com",
        )
    email = Outgoing(uuid4(), "s@example.com", "a@example.com", render("Hi", "Hello", {}))
    with pytest.raises(ContentError):
        email.mime(at=datetime(2026, 12, 4))


@pytest.mark.parametrize("body", ["{{firstName}}" * 100, "<p>{{firstName}}</p>" * 100])
def test_variable_expansion_is_bounded_before_building_a_large_output(body: str) -> None:
    with pytest.raises(ContentError, match="too large"):
        render("Hi", body, {"firstName": "x" * 50_000})
