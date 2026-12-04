"""Bounded, transport-independent email content; no remote assets or open pixels.

Merge values are text, including inside rich HTML. Variables inside attributes
are refused: a lead field must never become a URL, CSS or executable markup.
Provider response bodies and credentials never enter these error messages.
"""

from __future__ import annotations

import base64
import html
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from email.message import EmailMessage
from email.policy import SMTP
from email.utils import format_datetime
from html.parser import HTMLParser
from urllib.parse import urlsplit
from uuid import UUID

MAX_BODY_BYTES = 100_000
MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024
MAX_ATTACHMENTS = 5
MAX_RECIPIENTS = 10
VARIABLES = frozenset(
    {
        "firstName",
        "lastName",
        "fullName",
        "email",
        "phone",
        "source",
        "status",
        "campaign",
        "project",
        "createdAt",
    }
)
_VARIABLE = re.compile(r"\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}")
_ADDRESS = re.compile(r"[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}\Z")
_MESSAGE_ID = re.compile(r"<[A-Za-z0-9.!#$%&'*+/=?^_`{|}~@-]+>\Z")
_TAGS = frozenset(
    {"p", "br", "strong", "b", "em", "i", "u", "s", "ul", "ol", "li", "h2", "h3", "blockquote", "a"}
)
_DROP = frozenset(
    {"script", "style", "iframe", "object", "embed", "svg", "math", "template", "noscript"}
)
_EXTENSIONS = {
    "application/pdf": {"pdf"},
    "text/plain": {"txt"},
    "image/png": {"png"},
    "image/jpeg": {"jpg", "jpeg"},
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": {"docx"},
}


class ContentError(ValueError):
    """Safe, actionable validation error; never contains original content."""


def address(value: str) -> str:
    """Accept an address only, with no display name, comments or extra recipients."""
    value = value.strip()
    if len(value) > 254 or not _ADDRESS.fullmatch(value):
        raise ContentError("Enter one valid email address without a display name.")
    local, domain = value.rsplit("@", 1)
    if (
        len(local) > 64
        or local.startswith(".")
        or local.endswith(".")
        or ".." in local
        or len(domain) > 253
        or ".." in domain
        or any(
            not label or len(label) > 63 or label.startswith("-") or label.endswith("-")
            for label in domain.split(".")
        )
    ):
        raise ContentError("Enter one valid email address without a display name.")
    return local + "@" + domain.lower()


def subject(value: str) -> str:
    if any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise ContentError("The subject cannot contain line breaks or control characters.")
    value = value.strip()
    if not value or len(value) > 256:
        raise ContentError("Write a subject of 1 to 256 characters.")
    return value


def message_id(value: str) -> str:
    if len(value) > 250 or not _MESSAGE_ID.fullmatch(value) or value.count("@") != 1:
        raise ContentError("The reply reference is invalid.")
    return value


def _merge(value: str, values: Mapping[str, str], *, escaped: bool) -> str:
    expanded_bytes = 0

    def replace(match: re.Match[str]) -> str:
        nonlocal expanded_bytes
        key = match.group(1)
        if key not in VARIABLES:
            raise ContentError("This template contains an unsupported variable.")
        text = values.get(key, "")
        if not isinstance(text, str) or len(text.encode("utf-8")) > MAX_BODY_BYTES:
            raise ContentError("A template value is too large or invalid.")
        replacement = html.escape(text, quote=True) if escaped else text
        expanded_bytes += len(replacement.encode("utf-8"))
        if expanded_bytes > MAX_BODY_BYTES:
            raise ContentError("The personalized email is too large.")
        return replacement

    result = _VARIABLE.sub(replace, value)
    if "{{" in result or "}}" in result:
        raise ContentError("Check the template variable brackets.")
    return result


class _RichBody(HTMLParser):
    def __init__(self, values: Mapping[str, str]) -> None:
        super().__init__(convert_charrefs=True)
        self.values = values
        self.parts: list[str] = []
        self.words: list[str] = []
        self.stack: list[str] = []
        self.dropped: list[str] = []
        self.size = 0

    def _emit(self, value: str) -> None:
        self.size += len(value.encode("utf-8"))
        if self.size > MAX_BODY_BYTES:
            raise ContentError("The personalized email is too large.")
        self.parts.append(value)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if self.dropped:
            if tag in _DROP:
                self.dropped.append(tag)
            return
        if tag in _DROP:
            self.dropped.append(tag)
            return
        if tag not in _TAGS:
            return
        if any("{{" in (v or "") or "}}" in (v or "") for _, v in attrs):
            raise ContentError("Template variables can appear in text, not in link addresses.")
        extra = ""
        if tag == "a":
            href = dict(attrs).get("href") or ""
            try:
                parsed = urlsplit(href)
            except ValueError:
                parsed = urlsplit("")
            if (
                parsed.scheme in {"https", "http"}
                and parsed.hostname
                and not parsed.username
                and not parsed.password
                and not any(ord(c) < 33 or ord(c) == 127 for c in href)
                and len(href) <= 2048
            ):
                extra = f' href="{html.escape(href, quote=True)}" rel="noopener noreferrer"'
        self._emit(f"<{tag}{extra}>")
        if tag == "br":
            self.words.append("\n")
        else:
            self.stack.append(tag)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.handle_starttag(tag, attrs)
        if tag != "br":
            self.handle_endtag(tag)

    def handle_endtag(self, tag: str) -> None:
        if self.dropped:
            if tag == self.dropped[-1]:
                self.dropped.pop()
            return
        if tag not in self.stack:
            return
        while self.stack:
            opened = self.stack.pop()
            self._emit(f"</{opened}>")
            if opened in {"p", "li", "h2", "h3", "blockquote"}:
                self.words.append("\n")
            if opened == tag:
                break

    def handle_data(self, data: str) -> None:
        if self.dropped:
            return
        merged = _merge(data, self.values, escaped=False)
        self._emit(html.escape(merged, quote=False))
        self.words.append(merged)

    def finish(self) -> tuple[str, str]:
        while self.stack:
            self._emit(f"</{self.stack.pop()}>")
        rendered, text = "".join(self.parts), "".join(self.words).strip()
        if not text or len(rendered.encode("utf-8")) > MAX_BODY_BYTES:
            raise ContentError("Write an email body of at most 100 KB.")
        return rendered, text


@dataclass(frozen=True, slots=True)
class Attachment:
    filename: str
    content_type: str
    content: bytes = field(repr=False)

    def __post_init__(self) -> None:
        if (
            not self.filename
            or len(self.filename) > 150
            or any(ord(c) < 32 or ord(c) == 127 or c in "/\\" for c in self.filename)
            or self.filename.rsplit(".", 1)[-1].lower()
            not in _EXTENSIONS.get(self.content_type, set())
            or not self.content
            or len(self.content) > MAX_ATTACHMENT_BYTES
        ):
            raise ContentError("Choose a supported attachment with a safe filename, up to 15 MB.")


@dataclass(frozen=True, slots=True)
class Rendered:
    subject: str
    html: str = field(repr=False)
    text: str = field(repr=False)


def render(template_subject: str, body_html: str, values: Mapping[str, str]) -> Rendered:
    if len(template_subject) > 1024:
        raise ContentError("The subject template is too large.")
    if len(body_html.encode("utf-8")) > MAX_BODY_BYTES:
        raise ContentError("Write an email body of at most 100 KB.")
    parser = _RichBody(values)
    parser.feed(body_html)
    parser.close()
    rich, plain = parser.finish()
    return Rendered(subject(_merge(template_subject, values, escaped=False)), rich, plain)


@dataclass(frozen=True, slots=True)
class Outgoing:
    id: UUID
    sender: str
    to: str
    rendered: Rendered = field(repr=False)
    cc: tuple[str, ...] = ()
    bcc: tuple[str, ...] = field(default=(), repr=False)
    attachments: tuple[Attachment, ...] = field(default=(), repr=False)
    in_reply_to: str | None = None

    def __post_init__(self) -> None:
        for value in (self.sender, self.to, *self.cc, *self.bcc):
            address(value)
        if len(self.cc) + len(self.bcc) + 1 > MAX_RECIPIENTS:
            raise ContentError("An email can have at most 10 recipients.")
        recipients = [address(v).casefold() for v in (self.to, *self.cc, *self.bcc)]
        if len(set(recipients)) != len(recipients):
            raise ContentError("An email address is listed more than once.")
        if (
            len(self.attachments) > MAX_ATTACHMENTS
            or sum(len(a.content) for a in self.attachments) > MAX_ATTACHMENT_BYTES
        ):
            raise ContentError("Attach up to five files, at most 15 MB in total.")
        if self.in_reply_to is not None:
            message_id(self.in_reply_to)
        subject(self.rendered.subject)
        # Rendered may be constructed directly by an internal caller: re-sanitize at
        # the final wire boundary rather than trusting a DTO's name.
        render(self.rendered.subject, self.rendered.html, {})

    @property
    def internet_message_id(self) -> str:
        return f"<{self.id}@mail.salesxray.in>"

    def mime(self, *, at: datetime) -> bytes:
        if at.tzinfo is None or at.utcoffset() is None:
            raise ContentError("The sending time must include a timezone.")
        safe = render(self.rendered.subject, self.rendered.html, {})
        mail = EmailMessage(policy=SMTP)
        mail["From"], mail["To"] = address(self.sender), address(self.to)
        mail["Subject"] = safe.subject
        mail["Date"] = format_datetime(at)
        mail["Message-ID"] = self.internet_message_id
        if self.cc:
            mail["Cc"] = ", ".join(address(v) for v in self.cc)
        # Provider MIME endpoints consume Bcc for the envelope and remove it from
        # recipient copies. Never expose Bcc through the CRM history response.
        if self.bcc:
            mail["Bcc"] = ", ".join(address(v) for v in self.bcc)
        if self.in_reply_to:
            mail["In-Reply-To"] = self.in_reply_to
            mail["References"] = self.in_reply_to
        mail.set_content(safe.text)
        mail.add_alternative(safe.html, subtype="html")
        for item in self.attachments:
            major, minor = item.content_type.split("/", 1)
            mail.add_attachment(item.content, maintype=major, subtype=minor, filename=item.filename)
        # Stable MIME boundaries keep retry payloads byte-identical. UUID is AC's
        # immutable send id, never content or a token.
        for index, part in enumerate(mail.walk()):
            if part.is_multipart():
                part.set_boundary(f"sx-{self.id.hex}-{index}")
        return mail.as_bytes()


def attachment_payload(item: Attachment) -> dict[str, str]:
    return {
        "filename": item.filename,
        "content": base64.b64encode(item.content).decode("ascii"),
        "content_type": item.content_type,
    }
