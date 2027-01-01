"""Asking kindly for money that is due, on WhatsApp.

By hand: one tap, from 8 in the morning to 8 in the evening, once a day for each customer.
Inside the 24 hours the words are ours, kind ones, with the UPI address; after them only the
company's own approved template goes, its name, business, amount and day filled in. By itself
(the ladder, off until a manager switches it on): two days before, on the day, three and seven
days after, from 10 to 7 inside the company's hours, never while a promised day is ahead.

Every message goes through ``inbox.send``: the STOP, the yes to WhatsApp, the monthly limit and
the approved template are its rules. Nobody who said stop, and nobody who paid, is asked."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Any, Final, Literal
from uuid import UUID, uuid5

from pydantic import Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import outreach
from ac_platform.lead_desk.company_marks import open_company
from ac_platform.lead_desk.contracts import Command, Model
from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import (
    Lead,
    LeadDeskSettings,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
    LeadWhatsAppTemplate,
)
from ac_platform.lead_desk.money import settings as rules
from ac_platform.lead_desk.money.amounts import PAISE, Paise, rupees
from ac_platform.lead_desk.money.book import (
    KEY,
    MOST_ASKS,
    Book,
    Once,
    Purse,
    day_of,
    is_test,
    read,
    today_of,
)
from ac_platform.lead_desk.products import wants
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import budget, chatfile, cloud, inbox, template_rules
from ac_platform.tenancy.models import Tenant

log = logging.getLogger(__name__)

Language = Literal["en", "hi", "mr"]
LANGUAGES: Final[tuple[Language, ...]] = ("en", "hi", "mr")
BY_HAND: Final = (time(8), time(20))
BY_ITSELF: Final = (time(10), time(19))
PER_PASS: Final = 20
# A reminder due on a day the company was closed still goes the day after, then no more.
STILL_GOES: Final = 1
QR_MOST: Final = 300 * 1024
CHANGED: Final = "Something changed meanwhile. Read it again, then send."

_MONTHS: Final[dict[Language, tuple[str, ...]]] = {
    "en": (
        "January",
        "February",
        "March",
        "April",
        "May",
        "June",
        "July",
        "August",
        "September",
        "October",
        "November",
        "December",
    ),
    "hi": (
        "जनवरी",
        "फ़रवरी",
        "मार्च",
        "अप्रैल",
        "मई",
        "जून",
        "जुलाई",
        "अगस्त",
        "सितंबर",
        "अक्टूबर",
        "नवंबर",
        "दिसंबर",
    ),
    "mr": (
        "जानेवारी",
        "फेब्रुवारी",
        "मार्च",
        "एप्रिल",
        "मे",
        "जून",
        "जुलै",
        "ऑगस्ट",
        "सप्टेंबर",
        "ऑक्टोबर",
        "नोव्हेंबर",
        "डिसेंबर",
    ),
}
Moment = Literal["ahead", "today", "late", "open"]
_WORDS: Final[dict[Language, dict[Moment, str]]] = {
    "en": {
        "ahead": "Hi {name}, a small reminder from {business}: {amount} is due on {day}."
        " Thank you!",
        "today": "Hi {name}, a small reminder from {business}: {amount} is due today. If you have"
        " already paid, thank you, please ignore this message.",
        "late": "Hi {name}, a small reminder from {business}: {amount} was due by {day}. If you"
        " have already paid, thank you, please ignore this message.",
        "open": "Hi {name}, a small reminder from {business}: {amount} is still to be paid. If you"
        " have already paid, thank you, please ignore this message.",
    },
    "hi": {
        "ahead": "नमस्ते {name}, {business} की ओर से एक छोटी याद: {amount} का भुगतान {day} को देना"
        " है। धन्यवाद!",
        "today": "नमस्ते {name}, {business} की ओर से एक छोटी याद: {amount} का भुगतान आज देना है।"
        " अगर आप भुगतान कर चुके हैं तो धन्यवाद, इस संदेश पर ध्यान न दें।",
        "late": "नमस्ते {name}, {business} की ओर से एक छोटी याद: {amount} का भुगतान {day} तक देना"
        " था। अगर आप भुगतान कर चुके हैं तो धन्यवाद, इस संदेश पर ध्यान न दें।",
        "open": "नमस्ते {name}, {business} की ओर से एक छोटी याद: {amount} का भुगतान बाकी है। अगर"
        " आप भुगतान कर चुके हैं तो धन्यवाद, इस संदेश पर ध्यान न दें।",
    },
    "mr": {
        "ahead": "नमस्कार {name}, {business} कडून एक छोटी आठवण: {amount} चे पेमेंट {day} ला"
        " द्यायचे आहे. धन्यवाद!",
        "today": "नमस्कार {name}, {business} कडून एक छोटी आठवण: {amount} चे पेमेंट आज द्यायचे"
        " आहे. पैसे भरले असतील तर धन्यवाद, या संदेशाकडे दुर्लक्ष करा.",
        "late": "नमस्कार {name}, {business} कडून एक छोटी आठवण: {amount} चे पेमेंट {day} पर्यंत"
        " द्यायचे होते. पैसे भरले असतील तर धन्यवाद, या संदेशाकडे दुर्लक्ष करा.",
        "open": "नमस्कार {name}, {business} कडून एक छोटी आठवण: {amount} चे पेमेंट बाकी आहे. पैसे"
        " भरले असतील तर धन्यवाद, या संदेशाकडे दुर्लक्ष करा.",
    },
}
_PAY_BY: Final[dict[Language, str]] = {
    "en": "You can pay by UPI: {upi} ({payee})",
    "hi": "UPI से भुगतान करें: {upi} ({payee})",
    "mr": "UPI ने पैसे द्या: {upi} ({payee})",
}


def day_words(day: date, language: Language = "en") -> str:
    return f"{day.day} {_MONTHS[language][day.month - 1]}"


@dataclass(frozen=True, slots=True)
class Asked:
    """What a reminder is about: these dues, together, and the day all of them are due by."""

    amount: int
    day: date | None
    dues: tuple[str, ...]


def asks_for(purse: Purse, today: date) -> Asked:
    """All that is past its day (or has none); with nothing past, the next day's dues."""
    found = purse.open()
    dated = [(due, left, day_of(due.get("due"))) for due, left in found]
    now = [one for one in dated if one[2] is None or one[2] <= today]
    if not now and dated:
        first = min(one[2] for one in dated if one[2] is not None)
        now = [one for one in dated if one[2] == first]
    days = [one[2] for one in now if one[2] is not None]
    return Asked(
        sum(left for _, left, _ in now),
        # With a due that has no day among them, no day is true for all.
        max(days) if days and len(days) == len(now) else None,
        tuple(due["id"] for due, _, _ in now),
    )


def words(
    language: Language, name: str, business: str, asked: Asked, today: date, setup: rules.Settings
) -> str:
    """Our own kind words, for inside the 24 hours."""
    moment: Moment = (
        "open"
        if asked.day is None
        else "ahead"
        if asked.day > today
        else "today"
        if asked.day == today
        else "late"
    )
    text = _WORDS[language][moment].format(
        name=name,
        business=business,
        amount=rupees(asked.amount),
        day=day_words(asked.day, language) if asked.day else "",
    )
    if setup.upi:
        text += "\n\n" + _PAY_BY[language].format(upi=setup.upi, payee=setup.payee or business)
    return text


def called(name: str) -> str:
    """How a customer is greeted: a shop by its whole name, "there" when we have none."""
    return "there" if inbox.first_name(name) == "there" else " ".join(name.split())[:60]


_SIGN_BEFORE: Final = re.compile(r"(?:₹|\brs\.?|\binr|\brupees)\s*$", re.IGNORECASE)
_SIGN_AFTER: Final = re.compile(r"^\s*(?:/-|₹|rs\b|inr\b|rupees?\b|रुपये|रुपए|रुपयां)", re.IGNORECASE)
# What a message that asks for money says, and one that thanks for it.
_ASKS: Final = re.compile(
    r"\b(?:due|dues|pending|outstanding|unpaid|overdue|balance|remaining|to be paid|to pay)\b"
    r"|बाकी|बकाया|देय|देना है|देना था|द्यायच|थकबाकी|थकीत|भरायच",
    re.IGNORECASE,
)
_THANKS: Final = re.compile(
    r"\b(?:received|credited|successful|successfully|refund\w*|receipt|we got)\b"
    r"|\bthank(?:s| you) for (?:your |the )?pay"
    r"|प्राप्त|मिल गया|मिल गए|मिळाल|जमा झाल|जमा हो गय",
    re.IGNORECASE,
)
_IF: Final = re.compile(r"\b(?:if|already|ignore)\b|अगर|यदि|असतील तर|असल्यास|दुर्लक्ष", re.IGNORECASE)


def asks_kindly(words: str) -> bool:
    """Whether these words ask for money that is due. A receipt names an amount and a day too
    ("we received your payment of ₹5,000 on 3 May") and must never go as a reminder."""
    said = [one for one in re.split(r"(?<=[.!?।])\s+|\n+", words) if not _IF.search(one)]
    text = "\n".join(said)
    return _ASKS.search(text) is not None and _THANKS.search(text) is None


def _around(components: Sequence[Any] | None) -> list[tuple[str, str]]:
    """The words before and after each part, in the order ``template_rules.blanks`` has them:
    the message's own, then the title's."""
    title = cloud.header_component(components)
    out: list[tuple[str, str]] = []
    for text in (
        cloud.template_text(list(components or [])),
        str(title.get("text") or "") if title is not None else "",
    ):
        for token in cloud.blanks(text):
            found = re.search(r"\{\{\s*" + re.escape(token) + r"\s*\}\}", text)
            out.append((text[: found.start()], text[found.end() :]) if found else ("", ""))
    return out


def fills(
    components: Sequence[Any] | None, name: str, business: str, amount: str, day: str | None
) -> list[str] | None:
    """A template's parts for this reminder, or None when it is no payment reminder: it must
    say the amount, and every part must be one of the four we know."""
    out: list[str] = []
    says_amount = False
    around = _around(components)
    for at, part in enumerate(template_rules.blanks(components)):
        label = part.label.casefold()
        if part.means == template_rules.NAME:
            out.append(name)
        elif part.means == template_rules.BUSINESS or label.endswith("to”"):
            out.append(business)  # "your payment of ₹5,000 to {{3}}", written in WhatsApp Manager
        elif "amount" in label:
            # "₹{{2}}" and "{{2}} rupees" have their own sign.
            before, after = around[at] if at < len(around) else ("", "")
            signed = _SIGN_BEFORE.search(before) or _SIGN_AFTER.search(after)
            out.append(amount.lstrip("₹") if signed else amount)
            says_amount = True
        elif label in ("due day", "day or time", "due date", "day", "date"):
            if day is None:
                return None
            out.append(day)
        else:
            return None
    return out if says_amount else None


def payment_templates(found: Sequence[LeadWhatsAppTemplate]) -> list[LeadWhatsAppTemplate]:
    """The approved templates that can remind of a payment, the likeliest name first."""
    fits = [
        one
        for one in found
        if one.category.upper() == "UTILITY"
        and cloud.media_header(one.components) is None
        and template_rules.cannot_send(one.components) is None
        and fills(one.components, "x", "x", "x", "x") is not None
        and asks_kindly(cloud.template_text(one.components))
    ]
    return sorted(fits, key=lambda one: ("pay" not in one.name and "due" not in one.name, one.name))


def language_of(lead: Lead) -> Language:
    spoken = (lead.language or "").casefold()
    return "hi" if spoken == "hindi" else "mr" if spoken == "marathi" else "en"


class AskView(Model):
    """The reminder as it would go now, or why it can't."""

    can_send: bool
    # "words" (ours, inside the 24 hours), "template", or None.
    how: Literal["words", "template"] | None
    text: str | None
    language: Language
    languages: tuple[Language, ...]
    amount: Paise
    day: date | None
    with_qr: bool  # a picture of the QR can go with it
    # What the QR says beside the amount, and the mark of all of this: what is sent comes with
    # it, so nothing goes that isn't what the person read.
    upi: str | None = None
    payee: str | None = None
    mark: str | None = None
    needs_yes: bool  # they never said yes to WhatsApp: say that they did, then it goes
    # With ``why`` "number", "template" or "day" the text is still ours: the person may send it
    # from their own WhatsApp and say so (``by_own``). Why not: "phone", "number", "template",
    # "stop", "today", "night", "nothing" or "limit".
    why: str | None = None
    words: str | None = None  # why, in words


class AskCommand(Command):
    command_id: UUID
    language: Language = "en"
    # The person says this customer agreed to get WhatsApp messages from the company.
    agreed: bool = False
    # A picture of the payment QR, made on the device (PNG, base64).
    qr: str | None = Field(default=None, max_length=QR_MOST * 4 // 3 + 4)
    # The preview's mark. A QR never goes without it.
    mark: str | None = Field(default=None, max_length=64)


@dataclass(frozen=True, slots=True)
class Ready:
    view: AskView
    number: LeadWhatsAppNumber | None = None
    template: LeadWhatsAppTemplate | None = None
    values: tuple[str, ...] = ()
    asked: Asked | None = None


def _mark_of(text: str, asked: Asked, setup: rules.Settings) -> str:
    parts = [text, asked.amount, str(asked.day), setup.upi, setup.payee]
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False).encode()).hexdigest()[:32]


def _between(now: datetime, span: tuple[time, time]) -> bool:
    return span[0] <= now.astimezone(IST).time() < span[1]


async def prepare(
    desk: LeadDesk, purse: Purse, language: Language | None, setup: rules.Settings
) -> Ready:
    """The reminder for this customer now: which words, from which number, and what stops it."""
    lead, today = purse.lead, today_of(desk.now)
    asked = asks_for(purse, today)
    wanted = language or language_of(lead)

    def no(why: str, said: str, text: str | None = None) -> Ready:
        return Ready(
            AskView(
                can_send=False,
                how=None,
                text=text,
                language=wanted,
                languages=LANGUAGES if text else (),
                amount=asked.amount,
                day=asked.day,
                with_qr=False,
                needs_yes=False,
                why=why,
                words=said,
            )
        )

    if asked.amount == 0:
        return no("nothing", "Nothing is left to pay here.")
    wa = cloud.wa_id(lead.phone)
    if wa is None or cloud.hidden(wa):
        return no("phone", "Add their WhatsApp number on the lead first.")
    numbers = await inbox.numbers(desk.db, desk.tenant_id)
    row = await inbox.answering(desk.db, lead, numbers, desk.now)
    if await inbox.said_no(desk.db, lead, by_hand=True):
        return no("stop", "They asked you to stop on WhatsApp. Call them instead.")
    guard = await outreach.for_lead(desk, lead, "whatsapp")
    if guard.verdict == "block":
        reason = next((one.words for one in guard.reasons if one.level == "block"), "")
        return no("limit", f"Held by your message limits. {reason}".strip())
    name = called(lead.name)
    business = setup.payee or await company_name(desk)
    reminded = purse.reminded_at()
    why = said = None
    if reminded is not None and today_of(reminded) == today:
        why, said = "today", "Reminded today already. Once a day is enough."
    elif not _between(desk.now, BY_HAND):
        why, said = "night", "Reminders go between 8 in the morning and 8 in the evening."

    def own(reason: str, told: str) -> Ready:
        """Not from the company's number: the words, for the person's own WhatsApp, by the
        same rules of once a day and never at night."""
        text = words(wanted, name, business, asked, today, setup)
        return no(why or reason, said or told, text)

    if row is None:
        return own("number", "Your company’s WhatsApp isn’t connected yet.")
    business = await inbox.business_name(desk.db, row) or business
    last_in = await inbox._last_inbound(desk.db, lead, row)
    template: LeadWhatsAppTemplate | None = None
    values: tuple[str, ...] = ()
    needs_yes = False
    languages: tuple[Language, ...]
    if cloud.window_open(last_in, desk.now):
        languages = LANGUAGES
        text = words(wanted, name, business, asked, today, setup)
    else:
        by: dict[Language, tuple[LeadWhatsAppTemplate, list[str]]] = {}
        fitting = payment_templates(await inbox.approved_templates(desk.db, row))
        for one in fitting:
            tongue = next(
                (code for code in LANGUAGES if one.language.lower().startswith(code)), None
            )
            if tongue is None or tongue in by:
                continue
            day = day_words(asked.day, tongue) if asked.day else None
            filled = fills(one.components, name, business, rupees(asked.amount), day)
            if filled is not None:
                by[tongue] = (one, filled)
        if not by:
            return (
                own("day", "Your approved reminder names the due day. Add the day first.")
                if fitting
                else own("template", "WhatsApp needs an approved payment reminder for this.")
            )
        languages = tuple(code for code in LANGUAGES if code in by)
        if wanted not in by:
            wanted = languages[0]
        template, filled = by[wanted]
        values = tuple(filled)
        text = cloud.fill(cloud.template_text(template.components), filled)
        agreed, _ = await inbox.opt_in_state(
            desk.db, lead, inbox.number_config(row)["first_reply"], by_hand=True
        )
        needs_yes = not agreed
    return Ready(
        AskView(
            can_send=why is None,
            how="words" if template is None else "template",
            text=text,
            language=wanted,
            languages=languages,
            amount=asked.amount,
            day=asked.day,
            with_qr=template is None and setup.upi is not None,
            upi=setup.upi if template is None else None,
            payee=setup.payee if template is None else None,
            mark=_mark_of(text, asked, setup),
            needs_yes=needs_yes,
            why=why,
            words=said,
        ),
        row,
        template,
        values,
        asked,
    )


async def company_name(desk: LeadDesk) -> str:
    return str(await desk.db.scalar(select(Tenant.name).where(Tenant.id == desk.tenant_id)) or "")


async def _setup(desk: LeadDesk) -> rules.Settings:
    return rules.read((await desk.settings())[1])


async def preview(desk: LeadDesk, lead_id: UUID, language: Language | None) -> AskView:
    book = Book(desk)
    purse = await book._purse(lead_id)
    if not book._may_change(purse.lead):
        raise DeskError(403, "Only their seller or a manager can remind them.")
    return (await prepare(desk, purse, language, await _setup(desk))).view


def _mark(purse: Purse, now: datetime, step: str, asked: Asked, by: UUID | None) -> None:
    money = purse.homes[0][1]
    money["asks"] = [
        *money["asks"],
        {
            "at": now.isoformat(),
            "step": step,
            "amount": asked.amount,
            "day": asked.day.isoformat() if asked.day else None,
            "dues": list(asked.dues),
            "by": str(by) if by else None,
        },
    ][-MOST_ASKS:]
    purse.save()


async def by_hand(
    desk: LeadDesk,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    lead_id: UUID,
    command: AskCommand,
    qr: bytes | None,
) -> LeadWhatsAppMessage:
    """Sends the reminder as ``preview`` showed it. The customer's row is held, so two people
    who tap at the same moment remind once."""
    book = Book(desk)
    purse = await book._purse(lead_id, lock=True)
    seen = await desk._command_seen(command.command_id)
    if seen is not None:
        message = await desk.db.get(
            LeadWhatsAppMessage, desk._uuid((seen.data or {}).get("message_id"))
        )
        if message is None:
            raise DeskError(409, "That request was already used.")
        return message
    ready = await prepare(desk, purse, command.language, await _setup(desk))
    if not ready.view.can_send or ready.asked is None or ready.number is None:
        raise DeskError(409, ready.view.words or "This reminder can't go now.")
    if (command.mark is not None or qr is not None) and command.mark != ready.view.mark:
        raise DeskError(409, CHANGED)
    if ready.view.needs_yes:
        if not command.agreed:
            raise DeskError(409, "They haven't agreed to WhatsApp yet.")
        await inbox.record_opt_in(
            desk,
            purse.lead.id,
            command_id=uuid5(command.command_id, "yes"),
            agreed=True,
            how="Agreed, said when a payment reminder was sent",
        )
    upload = None
    if qr is not None and ready.view.with_qr:
        upload = chatfile.identify(qr, "Pay by UPI.png")
        if upload.kind != "image":
            raise DeskError(422, "The QR must be a picture.")
    message = await inbox.send(
        desk,
        cfg,
        api,
        purse.lead.id,
        command_id=command.command_id,
        number_id=ready.number.id,
        body=ready.view.text if ready.template is None else None,
        template=ready.template.name if ready.template else None,
        language=ready.template.language if ready.template else None,
        values=ready.values,
        upload=upload,
    )
    if message.status != "failed":
        _mark(purse, desk.now, "hand", ready.asked, desk.viewer.person_id)
    await desk.db.flush()
    return message


async def by_own(desk: LeadDesk, lead_id: UUID, command: Once) -> None:
    """The person says that they sent it from their own WhatsApp: we never saw it, so it is on
    record as their word, and nobody reminds this customer again today."""
    book = Book(desk)
    purse = await book._purse(lead_id, lock=True)
    if await book._again(command.command_id, purse) is not None:
        return
    today = today_of(desk.now)
    reminded, asked = purse.reminded_at(), asks_for(purse, today)
    if asked.amount == 0:
        raise DeskError(409, "Nothing is left to pay here.")
    if reminded is not None and today_of(reminded) == today:
        return
    _mark(purse, desk.now, "own", asked, desk.viewer.person_id)
    book._line(purse.lead, "reminded", command.command_id, asked.amount)
    await desk.db.flush()


async def whatsapp_state(desk: LeadDesk) -> tuple[str, str | None, str | None]:
    """Whether a reminder can go outside the 24 hours at all, by which template, and how that
    one reads for a made-up customer."""
    numbers = await inbox.numbers(desk.db, desk.tenant_id)
    if not numbers:
        return "no_number", None, None
    found = payment_templates(await inbox.approved_templates(desk.db, numbers[0]))
    if not found:
        return "no_template", None, None
    # English first, as for a customer whose language we don't know (prepare_step).
    one = next((one for one in found if one.language.lower().startswith("en")), found[0])
    language: Language = next(
        (code for code in LANGUAGES if one.language.lower().startswith(code)), "en"
    )
    business = await inbox.business_name(desk.db, numbers[0]) or await company_name(desk)
    day = day_words(today_of(desk.now) + timedelta(days=2), language)
    values = fills(one.components, "Asha", business, rupees(5000 * PAISE), day) or []
    return "ready", one.name, cloud.fill(cloud.template_text(one.components), values)


async def settings_view(desk: LeadDesk) -> rules.SettingsView:
    revision, config = await desk.settings()
    setup = rules.read(config)
    state, template, sample = await whatsapp_state(desk)
    return rules.SettingsView(
        revision=revision,
        upi=setup.upi,
        payee=setup.payee,
        suggested_upi=None if setup.upi else rules.upi_in(config),
        company=await company_name(desk),
        ladder=setup.ladder,
        steps=setup.steps,
        whatsapp=state,
        template=template,
        sample=sample,
        can_set_upi=desk.viewer.can_delete,
        can_manage=desk.viewer.can_manage,
        pay_link=wants.connected(config),
    )


async def save_settings(desk: LeadDesk, command: rules.SettingsCommand) -> rules.SettingsView:
    await rules.save(desk, command, ready=(await whatsapp_state(desk))[0])
    return await settings_view(desk)


# ----- by itself -------------------------------------------------------------------------------


def step_now(purse: Purse, setup: rules.Settings, today: date) -> tuple[rules.Step, Asked] | None:
    """The reminder whose day is today (or was yesterday, when the company was closed), for the
    dues of one due day together; the latest step when two fall together."""
    # Nobody is asked by itself while a person still has to say how much is left.
    if setup.since is None or purse.same():
        return None
    first = today_of(setup.since)
    done = {
        (due, ask.get("step"), ask.get("day"))
        for _, money in purse.homes
        for ask in money["asks"]
        for due in ask.get("dues") or ()
    }
    found: dict[tuple[int, date], list[tuple[str, int]]] = {}
    for due, left in purse.open():
        day = day_of(due.get("due"))
        for step in setup.steps:
            if day is None or (due["id"], step, day.isoformat()) in done:
                continue
            on = day + timedelta(days=rules.STEPS[step])
            late = (today - on).days
            # The word before the day is no use on the day itself.
            if 0 <= late <= (0 if step == "before" else STILL_GOES) and on >= first:
                found.setdefault((rules.STEPS[step], day), []).append((due["id"], left))
    if not found:
        return None
    (after, day), dues = max(found.items(), key=lambda one: one[0])
    step = next(name for name, days in rules.STEPS.items() if days == after)
    return step, Asked(sum(left for _, left in dues), day, tuple(one for one, _ in dues))


async def ladder_pass(
    sessions: async_sessionmaker[AsyncSession],
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    *,
    now: datetime,
    stop: asyncio.Event | None = None,
) -> int:
    """The reminders that are due now, for the companies that switched them on; how many went."""
    if not _between(now, BY_ITSELF):
        return 0
    async with sessions() as db:
        on = [
            (row.tenant_id, rules.read(row.config), dict(row.config))
            for row in (
                await db.scalars(
                    select(LeadDeskSettings).where(
                        LeadDeskSettings.config[(rules.KEY, "ladder")].as_boolean().is_(True),
                        open_company(LeadDeskSettings.tenant_id),
                    )
                )
            ).all()
        ]
    sent = 0
    for tenant_id, setup, config in on:
        hours = work_hours.parse(config)
        if not setup.ladder or (hours is not None and not work_hours.inside(hours, now)):
            continue
        async with sessions() as db:
            book = Book(LeadDesk(db, _system(tenant_id, None), now=now))
            due = [
                purse.lead.id
                for purse in await book.purses(everyone=True)
                if purse.lead.archived_at is None
                and not is_test(purse.lead)
                and step_now(purse, setup, book.today) is not None
            ]
        for lead_id in due:
            if sent >= PER_PASS or (stop is not None and stop.is_set()):
                return sent
            async with sessions() as db:
                try:
                    went = await _one(db, cfg, api, tenant_id, lead_id, now)
                    await db.commit()
                except (DeskError, budget.LimitReached) as error:
                    await db.rollback()
                    log.info("money reminder for %s waits: %s", lead_id, error)
                    continue
                except Exception as error:  # noqa: BLE001 - one customer never stops the others
                    await db.rollback()
                    log.warning("money reminder for %s failed: %s", lead_id, type(error).__name__)
                    continue
            sent += went
    return sent


def _system(tenant_id: UUID, person_id: UUID | None) -> Viewer:
    return Viewer(
        person_id=person_id or tenant_id, tenant_id=tenant_id, role="system", name="WhatsApp"
    )


async def _one(
    db: AsyncSession,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    tenant_id: UUID,
    lead_id: UUID,
    now: datetime,
) -> bool:
    """One customer's reminder: everything is looked at again under their lock, and what goes is
    on record before it leaves, so nobody is ever asked twice for one step."""
    lead = await db.scalar(
        select(Lead)
        .where(Lead.id == lead_id, Lead.binned_at.is_(None), Lead.merged_into_id.is_(None))
        .with_for_update()
    )
    if lead is None:
        return False
    today = today_of(now)
    book = Book(LeadDesk(db, _system(tenant_id, None), now=now))
    purse = await book.whole(lead, lock=True)
    # As they are now: switched off, or another UPI, while this pass went on.
    setup = rules.read((await book.desk.settings())[1])
    if not setup.ladder or lead.archived_at is not None or is_test(lead):
        return False
    found = step_now(purse, setup, today)
    reminded, promised = purse.reminded_at(), purse.promised()
    if (
        found is None
        or (reminded is not None and today_of(reminded) == today)
        or (promised is not None and promised >= today)
    ):
        return False
    step, asked = found
    numbers = await inbox.numbers(db, tenant_id)
    row = await inbox.answering(db, lead, numbers, now)
    if row is None or await inbox.said_no(db, lead) or await inbox.may_stop(db, lead):
        return False
    agreed, _ = await inbox.opt_in_state(db, lead, inbox.number_config(row)["first_reply"])
    if not agreed:
        return False
    guard, limits, _ = await outreach.check_lead(db, tenant_id, lead, "whatsapp", "automation", now)
    holds = [
        one for one in guard.reasons if one.level in ("warn", "block") and one.code != "history"
    ]
    if guard.opted_out or (limits.saved and holds):
        return False
    desk = LeadDesk(db, _system(tenant_id, row.connected_by_person_id), now=now)
    ready = await prepare_step(desk, purse, row, asked, setup)
    if ready is None:
        return False
    body, template, values = ready

    async def on_record(_: LeadWhatsAppMessage) -> None:
        _mark(purse, now, step, asked, None)
        await db.commit()

    message = await inbox.send(
        desk,
        cfg,
        api,
        lead.id,
        command_id=uuid5(tenant_id, f"money:{lead.id}:{step}:{asked.day}:{'+'.join(asked.dues)}"),
        number_id=row.id,
        body=body,
        template=template.name if template else None,
        language=template.language if template else None,
        values=values,
        auto="drip",
        before=on_record,
    )
    if message.status != "failed":
        return True
    # It is on record as tried, so it never goes twice, but nobody was reminded: the page must
    # not say so, and a person may still write today.
    await db.flush()
    await db.refresh(lead, with_for_update=True)
    money = read(lead.payload)
    for ask in money["asks"]:
        if ask["at"] == now.isoformat() and ask["step"] == step:
            ask["failed"] = True
    lead.payload = {**lead.payload, KEY: money}
    return False


async def prepare_step(
    desk: LeadDesk,
    purse: Purse,
    row: LeadWhatsAppNumber,
    asked: Asked,
    setup: rules.Settings,
) -> tuple[str | None, LeadWhatsAppTemplate | None, Sequence[str]] | None:
    """The words of a reminder that goes by itself: ours inside the 24 hours, else the
    company's template in the customer's language, else in English."""
    lead = purse.lead
    language = language_of(lead)
    business = await inbox.business_name(desk.db, row)
    name = called(lead.name)
    if cloud.window_open(await inbox._last_inbound(desk.db, lead), desk.now):
        return words(language, name, business, asked, today_of(desk.now), setup), None, ()
    found = payment_templates(await inbox.approved_templates(desk.db, row))
    for code in dict.fromkeys((language, *LANGUAGES)):
        for one in found:
            if not one.language.lower().startswith(code):
                continue
            day = day_words(asked.day, code) if asked.day else None
            values = fills(one.components, name, business, rupees(asked.amount), day)
            if values is not None:
                return None, one, values
    return None
