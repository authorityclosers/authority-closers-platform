"""Resend transactional-email adapter for the bounded AC alpha.

The adapter renders only the versioned service/security templates used by the
durable worker. It never accepts arbitrary subject or HTML input, and it sends
the worker's durable idempotency key to Resend as a second deduplication fence.
"""

from __future__ import annotations

import html
import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from email.utils import parseaddr
from typing import Any
from urllib.parse import urlsplit

import httpx

from ac_platform.lead_desk import outbound
from ac_platform.providers.ports import (
    AmbiguousDeliveryProviderError,
    ApprovedTemplateRegistry,
    DeliveryReceipt,
    EmailMessage,
    EmailMessageConflictError,
    PermanentProviderError,
    TransientProviderError,
)

RESEND_EMAIL_ENDPOINT = "https://api.resend.com/emails"


@dataclass(frozen=True, slots=True)
class RenderedEmail:
    subject: str
    text: str
    html: str
    # Where a reply goes, for a message that invites one (the tester welcome).
    reply_to: str | None = None


def _required_text(
    variables: Mapping[str, Any],
    name: str,
    *,
    maximum: int,
) -> str:
    value = variables.get(name)
    if not isinstance(value, str):
        raise PermanentProviderError(f"email template variable {name} must be text")
    normalized = value.strip()
    if not normalized or len(normalized) > maximum:
        raise PermanentProviderError(
            f"email template variable {name} must be non-blank and at most {maximum} characters"
        )
    return normalized


def _action_link(variables: Mapping[str, Any]) -> str:
    link = _required_text(variables, "action_link", maximum=2048)
    parsed = urlsplit(link)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc or parsed.username:
        raise PermanentProviderError("email action link must be an absolute HTTP(S) URL")
    if any(character in link for character in ("\r", "\n")):
        raise PermanentProviderError("email action link contains forbidden control characters")
    return link


def _expiry_label(variables: Mapping[str, Any]) -> str:
    value = _required_text(variables, "expires_at", maximum=64)
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as error:
        raise PermanentProviderError("email expiry must be an ISO-8601 timestamp") from error
    if parsed.tzinfo is None:
        raise PermanentProviderError("email expiry must include a timezone")
    return parsed.astimezone(UTC).strftime("%d %b %Y at %H:%M UTC")


def _email_layout(
    *,
    preheader: str,
    eyebrow: str,
    heading: str,
    greeting: str,
    paragraphs: tuple[str, ...],
    action_label: str,
    action_link: str,
    security_note: str,
) -> str:
    """Render a client-safe responsive transactional email shell.

    All caller-supplied values must already be escaped. The template uses
    tables and inline styles for broad email-client support while retaining a
    small mobile override for narrow screens.
    """

    paragraph_html = "".join(
        f'<p style="margin:0 0 16px;color:#435066;font-size:16px;line-height:1.65;">{item}</p>'
        for item in paragraphs
    )
    return (
        '<!doctype html><html lang="en"><head>'
        '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        '<meta name="x-apple-disable-message-reformatting">'
        "<title>Authority Closers</title>"
        "<style>"
        "@media screen and (max-width:620px){"
        ".ac-shell{padding:20px 10px!important}.ac-card{border-radius:14px!important}"
        ".ac-content{padding:30px 22px!important}.ac-title{font-size:30px!important}"
        ".ac-button{display:block!important;text-align:center!important}"
        "}"
        "</style></head>"
        '<body style="margin:0;padding:0;background:#f3f6fb;color:#0f1b33;'
        'font-family:Inter,-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Arial,sans-serif;">'
        '<div style="display:none;max-height:0;overflow:hidden;opacity:0;'
        f'color:transparent;">{preheader}</div>'
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" '
        'style="width:100%;background:#f3f6fb;"><tr><td class="ac-shell" align="center" '
        'style="padding:42px 16px;">'
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" '
        'style="width:100%;max-width:640px;">'
        '<tr><td style="padding:0 4px 18px;">'
        '<table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr>'
        '<td style="width:38px;height:38px;border-radius:10px;background:#18244a;color:#ffffff;'
        'font-size:13px;font-weight:800;letter-spacing:.08em;text-align:center;vertical-align:middle;">AC</td>'
        '<td style="padding-left:12px;color:#0f1b33;font-size:17px;'
        'font-weight:800;line-height:1.2;">'
        'Authority Closers<br><span style="color:#667085;font-size:12px;font-weight:600;">'
        "Learning &amp; Practice OS</span></td></tr></table></td></tr>"
        '<tr><td class="ac-card" style="overflow:hidden;border:1px solid #dfe5ee;'
        "border-radius:20px;"
        'background:#ffffff;box-shadow:0 16px 38px rgba(15,27,51,.08);">'
        '<div style="height:7px;background:#4f46e5;line-height:7px;">&nbsp;</div>'
        '<div class="ac-content" style="padding:44px 46px 40px;">'
        f'<p style="margin:0 0 18px;color:#4f46e5;font-size:12px;'
        f"font-weight:800;letter-spacing:.12em;"
        f'text-transform:uppercase;">{eyebrow}</p>'
        f'<h1 class="ac-title" style="margin:0 0 22px;color:#0f1b33;'
        f"font-size:38px;line-height:1.12;"
        f'letter-spacing:-.035em;">{heading}</h1>'
        f'<p style="margin:0 0 16px;color:#0f1b33;font-size:17px;line-height:1.55;">{greeting}</p>'
        f"{paragraph_html}"
        '<table role="presentation" cellspacing="0" cellpadding="0" border="0" '
        'style="margin:28px 0 26px;"><tr><td style="border-radius:9px;background:#4f46e5;">'
        f'<a class="ac-button" href="{action_link}" style="display:inline-block;padding:15px 24px;'
        f'color:#ffffff;font-size:15px;font-weight:800;text-decoration:none;">{action_label}</a>'
        "</td></tr></table>"
        '<div style="margin-top:8px;padding:15px 16px;border:1px solid #d9e0f5;border-radius:10px;'
        'background:#f6f7ff;color:#3f4b63;font-size:13px;line-height:1.55;">'
        f'<strong style="color:#18244a;">Security note</strong><br>{security_note}</div>'
        '<p style="margin:24px 0 0;color:#7a8495;font-size:12px;line-height:1.6;">'
        "If the button does not open, copy this secure link into your browser:<br>"
        f'<a href="{action_link}" style="color:#3730a3;word-break:break-all;">{action_link}</a></p>'
        "</div></td></tr>"
        '<tr><td style="padding:20px 8px 0;color:#7a8495;font-size:11px;'
        'line-height:1.55;text-align:center;">'
        "Authority Closers · Transactional service message<br>"
        "Sent only for account security or learner access. No marketing subscription was added."
        "</td></tr></table></td></tr></table></body></html>"
    )


# The Sales X-Ray tester welcome (owner, 13 Nov 2026): the owner's own email of that day, as
# a template. Every link is fixed here; only the first name and the address vary.
TESTER_OPT_IN_URL = "https://play.google.com/apps/testing/com.authorityclosers.salesxray"
TESTER_PLAY_URL = "https://play.google.com/store/apps/details?id=com.authorityclosers.salesxray"
TESTER_LOGO_URL = "https://app.salesxray.in/icons/icon-192.png"
TESTER_SITE_URL = "https://salesxray.in"
TESTER_REPLY_TO = "Suyash Kulkarni <admin@authorityclosers.com>"
_TESTER_EMAIL = re.compile(r"[A-Za-z0-9._%+\-]{1,64}@[A-Za-z0-9.\-]{1,253}\.[A-Za-z]{2,63}")
_INK, _BODY, _MUTED, _GREEN, _LINE = "#10201b", "#3b4a45", "#55635e", "#1f7a63", "#eef2f0"
_FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"


def _tester_step(number: int, title: str, words: str, button: str, link: str, solid: bool) -> str:
    action, gap = "", "0"
    if button:
        look = (
            f"background:{_GREEN};color:#ffffff;padding:11px 20px;"
            if solid
            else f"color:{_GREEN};padding:10px 19px;border:1px solid {_GREEN};"
        )
        action = (
            f'<a href="{link}" style="display:inline-block;{look}text-decoration:none;'
            f'font-size:14px;font-weight:600;border-radius:10px">{button}</a>'
        )
        gap = "12px"
    return (
        f'<tr><td style="padding:14px 0;border-top:1px solid {_LINE}">'
        f'<p style="margin:0 0 4px 0;font-size:15px;font-weight:600;color:{_INK}">'
        f"{number}. {title}</p>"
        f'<p style="margin:0 0 {gap} 0;font-size:14px;line-height:1.55;color:{_MUTED}">'
        f"{words}</p>{action}</td></tr>"
    )


def _tester_welcome(first_name: str, email: str) -> RenderedEmail:
    if _TESTER_EMAIL.fullmatch(email) is None:
        raise PermanentProviderError("tester welcome needs the tester's address")
    named = first_name if first_name.lower() != "there" else ""
    name = html.escape(named)
    address = html.escape(email, quote=True)
    mail = f'<a href="mailto:{address}" style="color:{_GREEN};text-decoration:none">{address}</a>'
    steps = "".join(
        (
            _tester_step(
                1,
                "Join the test",
                f"Open this while signed in as <b>{mail}</b>, then tap <b>Become a tester</b>.",
                "Become a tester",
                TESTER_OPT_IN_URL,
                True,
            ),
            _tester_step(
                2,
                "Install the app",
                "Open Google Play on your phone and install Sales XRay. Play must use the "
                "same Google account (tap your photo in Play to switch).",
                "Open in Google Play",
                TESTER_PLAY_URL,
                False,
            ),
            _tester_step(
                3,
                "Sign in",
                "Open the app and continue with Google using the same account.",
                "",
                "",
                False,
            ),
        )
    )
    heading = f"Your access is ready, {name}" if name else "Your access is ready"
    subject = (
        f"{named}, your Sales XRay access is ready" if named else "Your Sales XRay access is ready"
    )
    page = (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>{html.escape(subject)}</title></head>"
        f'<body style="margin:0;padding:0;background:#f6f8f7;font-family:{_FONT}">'
        '<div style="display:none;max-height:0;overflow:hidden">'
        "Three steps on your Android phone and you&#39;re in.</div>"
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
        f'style="padding:32px 12px;background:#f6f8f7;font-family:{_FONT}">'
        '<tr><td align="center">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
        'style="max-width:560px;background:#ffffff;border-radius:16px;border:1px solid #e3e8e6">'
        '<tr><td style="padding:36px 36px 8px 36px">'
        f'<img src="{TESTER_LOGO_URL}" width="56" height="56" alt="Sales XRay" '
        'style="display:block;border-radius:14px">'
        '<p style="margin:24px 0 6px 0;font-size:13px;letter-spacing:0.04em;'
        f'text-transform:uppercase;color:{_GREEN};font-weight:600">Sales XRay</p>'
        f'<h1 style="margin:0 0 14px 0;font-size:24px;line-height:1.3;color:{_INK};'
        f'font-weight:700">{heading}</h1>'
        f'<p style="margin:0 0 8px 0;font-size:15px;line-height:1.6;color:{_BODY}">'
        "You&#39;ve been added to the Sales XRay early-access group, and you have "
        "<b>3 hours of call analysis</b> to try. Three steps on your Android phone and "
        "you&#39;re in. It takes about two minutes.</p></td></tr>"
        '<tr><td style="padding:16px 36px 4px 36px">'
        f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0">{steps}'
        "</table></td></tr>"
        '<tr><td style="padding:12px 36px 28px 36px">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
        'style="border-radius:12px;background:#f1f7f4">'
        '<tr><td style="padding:16px 18px">'
        f'<p style="margin:0 0 6px 0;font-size:14px;font-weight:600;color:{_INK}">'
        "If Play says &quot;Item not found&quot;</p>"
        f'<p style="margin:0;font-size:13px;line-height:1.6;color:{_MUTED}">'
        f"Google can take a few minutes to recognise a new tester. Check that Play is on {mail}, "
        "wait five minutes, then try step 2 again. If it still shows, clear Google Play&#39;s "
        "cache (Settings, Apps, Google Play Store, Storage, Clear cache) and retry.</p>"
        "</td></tr></table>"
        f'<p style="margin:22px 0 0 0;font-size:14px;line-height:1.6;color:{_BODY}">'
        "Stuck at any step? Just reply to this email and we&#39;ll sort it out with you.</p>"
        f'<p style="margin:18px 0 0 0;font-size:14px;line-height:1.5;color:{_INK}">'
        f'Suyash Kulkarni<br><span style="color:{_MUTED}">Authority Closers</span></p>'
        "</td></tr></table>"
        '<p style="margin:18px 0 0 0;font-size:12px;color:#8a9893">'
        f'Sales XRay by Authority Closers · <a href="{TESTER_SITE_URL}" '
        'style="color:#8a9893">salesxray.in</a></p>'
        "</td></tr></table></body></html>"
    )
    text = (
        f"{heading}.\n\n"
        "You've been added to the Sales XRay early-access group, and you have 3 hours of call "
        "analysis to try. Three steps on your Android phone:\n\n"
        f"1. Join the test: open {TESTER_OPT_IN_URL} while signed in as {email} and tap "
        '"Become a tester".\n'
        f"2. Install the app: {TESTER_PLAY_URL} (Google Play must use the same Google "
        "account).\n"
        "3. Sign in: open the app and continue with Google using the same account.\n\n"
        'If Play says "Item not found": Google can take a few minutes to recognise a new '
        f"tester. Check that Play is on {email}, wait five minutes and try step 2 again. If it "
        "still shows, clear Google Play's cache (Settings, Apps, Google Play Store, Storage, "
        "Clear cache) and retry.\n\n"
        "Stuck at any step? Just reply to this email.\n\n"
        "Suyash Kulkarni\nAuthority Closers"
    )
    return RenderedEmail(subject=subject, text=text, html=page, reply_to=TESTER_REPLY_TO)


def _credit_runway(variables: Mapping[str, Any]) -> RenderedEmail:
    """The AI credit runway alert (owner, 13 Nov 2026), in the tester welcome's style:
    where to pay, how much and why. Every number is checked; none of them carries markup."""
    from datetime import date

    from ac_platform.ai_spend import credit_email

    values = credit_email.checked(variables)
    rupees = credit_email.rupees
    subject = credit_email.subject(values)
    provider = html.escape(values["provider"])
    account = html.escape(values["account"])
    add = rupees(values["add_inr"])
    topped = date.fromisoformat(values["topup_on"])
    days = values["days_left"]
    lasts = (
        "nothing was spent on it in the last 7 days"
        if days is None
        else f"that lasts <b>about {days} {'day' if days == 1 else 'days'}</b>"
    )
    summary = (
        f"Our ledger estimates <b>{rupees(max(values['balance_inr'], 0))} left</b> of the "
        f"{rupees(values['topup_inr'])} added on {topped.day} {topped:%b %Y}: "
        f"{rupees(values['spent_inr'])} spent since. At about "
        f"{rupees(values['burn_inr_per_day'])} a day over the last 7 days, {lasts}."
    )
    why = html.escape(credit_email.reason(values))
    truth = html.escape(credit_email.GOOGLE_IS_THE_TRUTH)
    steps = "".join(
        (
            _tester_step(
                1,
                "Open Google AI Studio",
                "Signed in with the Google account that owns the billing.",
                "Open AI Studio",
                credit_email.PAY_URL,
                True,
            ),
            _tester_step(
                2,
                "Billing, then Buy credits",
                f"Choose the billing account <b>{account}</b>.",
                "",
                "",
                False,
            ),
            _tester_step(3, f"Add {add}", why, "", "", False),
        )
    )
    page = (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>{html.escape(subject)}</title></head>"
        f'<body style="margin:0;padding:0;background:#f6f8f7;font-family:{_FONT}">'
        '<div style="display:none;max-height:0;overflow:hidden">'
        f"{html.escape(subject)}.</div>"
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
        f'style="padding:32px 12px;background:#f6f8f7;font-family:{_FONT}">'
        '<tr><td align="center">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
        'style="max-width:560px;background:#ffffff;border-radius:16px;border:1px solid #e3e8e6">'
        '<tr><td style="padding:36px 36px 8px 36px">'
        f'<img src="{TESTER_LOGO_URL}" width="56" height="56" alt="Sales XRay" '
        'style="display:block;border-radius:14px">'
        '<p style="margin:24px 0 6px 0;font-size:13px;letter-spacing:0.04em;'
        f'text-transform:uppercase;color:{_GREEN};font-weight:600">AI credit</p>'
        f'<h1 style="margin:0 0 14px 0;font-size:24px;line-height:1.3;color:{_INK};'
        f'font-weight:700">Add {add} of {provider} credit</h1>'
        f'<p style="margin:0 0 8px 0;font-size:15px;line-height:1.6;color:{_BODY}">'
        f"{summary}</p></td></tr>"
        '<tr><td style="padding:16px 36px 4px 36px">'
        f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0">{steps}'
        "</table></td></tr>"
        '<tr><td style="padding:12px 36px 28px 36px">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
        'style="border-radius:12px;background:#f1f7f4">'
        '<tr><td style="padding:16px 18px">'
        f'<p style="margin:0 0 6px 0;font-size:14px;font-weight:600;color:{_INK}">'
        "Google&#39;s figure is the truth</p>"
        f'<p style="margin:0;font-size:13px;line-height:1.6;color:{_MUTED}">{truth}</p>'
        "</td></tr></table>"
        f'<p style="margin:22px 0 0 0;font-size:14px;line-height:1.6;color:{_BODY}">'
        "Once it&#39;s paid, tell the team the amount, so the next estimate starts from it.</p>"
        "</td></tr></table>"
        '<p style="margin:18px 0 0 0;font-size:12px;color:#8a9893">'
        f'Sales XRay by Authority Closers · <a href="{TESTER_SITE_URL}" '
        'style="color:#8a9893">salesxray.in</a></p>'
        "</td></tr></table></body></html>"
    )
    text = (
        f"Add {values['provider']} credit: {add}.\n\n"
        f"Our ledger estimates {rupees(max(values['balance_inr'], 0))} left of the "
        f"{rupees(values['topup_inr'])} added on {topped.day} {topped:%b %Y}: "
        f"{rupees(values['spent_inr'])} spent since, about "
        f"{rupees(values['burn_inr_per_day'])} a day over the last 7 days.\n\n"
        f"1. Open Google AI Studio: {credit_email.PAY_URL}\n"
        f"2. Billing, then Buy credits, on the billing account {values['account']}.\n"
        f"3. Add {add}. {credit_email.reason(values)}\n\n"
        f"{credit_email.GOOGLE_IS_THE_TRUTH}\n\n"
        "Once it's paid, tell the team the amount, so the next estimate starts from it."
    )
    return RenderedEmail(subject=subject, text=text, html=page)


def _renewal_stops(message: EmailMessage) -> RenderedEmail:
    """Staff: renewals a provider hasn't confirmed as stopped (billing/renewal_stops.py)."""
    from datetime import date

    from ac_platform.billing import renewal_stop_email

    if message.communication_class != "verification_security":
        raise PermanentProviderError("renewal stops has the wrong communication class")
    if message.to.lower() != renewal_stop_email.EMAIL_TO:
        raise PermanentProviderError("renewal stops goes to staff only")
    values = renewal_stop_email.checked(message.variables)
    since = date.fromisoformat(values["since"])
    count = values["waiting"]
    plans = "1 ended plan" if count == 1 else f"{count} ended plans"
    link = _action_link(message.variables)
    subject = f"Renewals to stop by hand: {plans}"
    facts = (
        f"The payment provider hasn't confirmed that renewals have stopped for {plans}, the "
        f"oldest since {since.day} {since:%b %Y}. We keep asking every ten minutes.",
        "Open Admin, Platform, Billing and look for “Stop not confirmed yet”. Cancel that "
        "subscription in the provider's own dashboard, before its next renewal date. This "
        "email stops by itself once the provider confirms.",
    )
    return RenderedEmail(
        subject=subject,
        text="Hi team,\n\n" + "\n\n".join(facts) + f"\n\n{link}",
        html=_email_layout(
            preheader=html.escape(subject),
            eyebrow="Billing",
            heading="Renewals to stop by hand.",
            greeting="Hi team,",
            paragraphs=tuple(html.escape(item) for item in facts),
            action_label="Open Admin",
            action_link=html.escape(link, quote=True),
            security_note="Access and refunds are already settled. Only the renewal is open.",
        ),
    )


def _owners_email(message: EmailMessage, first_name: str) -> RenderedEmail:
    """A company's owners changed (organisations/owners_email.py): one mail per person told."""
    if message.communication_class != "verification_security":
        raise PermanentProviderError("owners notice has the wrong communication class")
    organisation = _required_text(message.variables, "organisation_name", maximum=200)
    person = _required_text(message.variables, "person_name", maximum=200)
    actor = _required_text(message.variables, "actor_name", maximum=200)
    support = _required_text(message.variables, "support_email", maximum=120)
    change, side = message.variables.get("change"), message.variables.get("side")
    try:
        changed = datetime.fromisoformat(
            _required_text(message.variables, "changed_at", maximum=64).replace("Z", "+00:00")
        )
    except ValueError as error:
        raise PermanentProviderError("owners notice time must be ISO-8601") from error
    if changed.tzinfo is None:
        raise PermanentProviderError("owners notice time must include a timezone")
    when = changed.astimezone(UTC).strftime("%d %b %Y at %H:%M UTC")
    equal = "All owners can do the same: everything there, including billing and who is an owner."
    now_owner = f"{person} is now an owner of {organisation} on Sales XRay"
    no_owner = f"{person} is no longer an owner of {organisation} on Sales XRay"
    match (change, side):
        case ("added", "subject"):
            subject = f"You are now an owner of {organisation} on Sales XRay"
            what = f"{actor} made you an owner of {organisation} on {when}. {equal}"
        case ("added", "actor"):
            subject = now_owner
            what = (
                f"You made {person} an owner of {organisation} on {when}. "
                f"You stay an owner. {equal}"
            )
        case ("added", "owner"):
            subject = now_owner
            what = f"{actor} made {person} an owner of {organisation} on {when}. {equal}"
        case ("stepped_down", "subject"):
            subject = f"You are no longer an owner of {organisation} on Sales XRay"
            by = "You stepped down" if actor == person else f"{actor} took you off"
            what = (
                f"{by} as owner of {organisation} on {when}. You are now an admin there. "
                "Bills and who is an owner are for the owners."
            )
        case ("stepped_down", "owner" | "actor"):
            subject = no_owner
            by = f"{person} stepped down" if actor == person else f"{actor} took {person} off"
            what = f"{by} as owner of {organisation} on {when}. {person} is now an admin there."
        case ("transferred", "owner"):
            subject = now_owner
            what = (
                f"{actor} moved ownership of {organisation} to {person} on {when}. "
                "You stay an owner."
            )
        case ("account_closed", "owner"):
            subject = no_owner
            what = (
                f"{person} closed their Sales XRay account on {when} and can no longer sign in. "
                f"You stay an owner of {organisation}."
            )
        case _:
            raise PermanentProviderError("owners notice names an unsupported change")
    link = _action_link(message.variables)
    not_you = f"Not expected? Write to {support} at once."
    return RenderedEmail(
        subject=subject,
        text=f"Hi {first_name},\n\n{what}\n\n{not_you}\n{link}",
        html=_email_layout(
            preheader=html.escape(subject) + ".",
            eyebrow="Organisation",
            heading=html.escape(subject) + ".",
            greeting=f"Hi {html.escape(first_name)},",
            paragraphs=(html.escape(what),),
            action_label="See your team",
            action_link=html.escape(link, quote=True),
            security_note=html.escape(not_you).replace(
                html.escape(support), f"<strong>{html.escape(support)}</strong>"
            ),
        ),
    )


def render_email(message: EmailMessage) -> RenderedEmail:
    """Render one exact approved template without accepting arbitrary markup."""

    if message.template_version != 1:
        raise PermanentProviderError("email template version is not implemented")
    first_name = _required_text(message.variables, "first_name", maximum=120)
    safe_name = html.escape(first_name)

    if message.template == "identity-email-login-code":
        if message.communication_class != "verification_security":
            raise PermanentProviderError("email sign-in code has the wrong communication class")
        code = _required_text(message.variables, "code", maximum=6)
        if re.fullmatch(r"[0-9]{6}", code) is None:
            raise PermanentProviderError("email sign-in code must contain six digits")
        expires = _expiry_label(message.variables)
        safe_expires = html.escape(expires)
        return RenderedEmail(
            subject="Your Authority Closers sign-in code",
            text=(
                f"Hi {first_name},\n\nYour Authority Closers sign-in code is {code}. "
                f"It expires {expires}. If you did not request this code, ignore this email."
            ),
            html=(
                '<!doctype html><html lang="en"><head><meta charset="utf-8">'
                '<meta name="viewport" content="width=device-width,initial-scale=1">'
                "<title>Authority Closers sign-in code</title></head>"
                '<body style="margin:0;padding:36px;background:#f3f6fb;color:#0f1b33;'
                'font-family:Arial,sans-serif;"><main style="max-width:560px;margin:auto;'
                'padding:32px;background:#fff;border:1px solid #dfe5ee;border-radius:16px;">'
                '<p style="color:#4f46e5;font-size:12px;font-weight:700;letter-spacing:.12em;'
                'text-transform:uppercase;">Authority Closers</p>'
                '<h1 style="font-size:28px;">Your sign-in code</h1>'
                f"<p>Hi {safe_name}, enter this code in the sign-in window you opened:</p>"
                f'<p style="padding:20px;border-radius:10px;background:#f6f7ff;color:#18244a;'
                f'font-size:32px;font-weight:800;letter-spacing:.2em;text-align:center;">{code}</p>'
                f"<p>This code expires {safe_expires} and can be used once.</p>"
                "<p>If you did not request this code, ignore this email. No account access "
                "is granted by the email alone.</p>"
                '<p style="color:#7a8495;font-size:12px;">'
                "Transactional account-security message.</p>"
                "</main></body></html>"
            ),
        )

    if message.template == "identity-email-verification":
        if message.communication_class != "verification_security":
            raise PermanentProviderError("verification template has the wrong communication class")
        link = _action_link(message.variables)
        safe_link = html.escape(link, quote=True)
        expires = _expiry_label(message.variables)
        safe_expiry = html.escape(expires)
        return RenderedEmail(
            subject="Verify your email — Authority Closers",
            text=(
                f"Hi {first_name},\n\nConfirm your email to activate your Authority Closers "
                f"learner account and protect your learning record.\n\nVerify my email:\n{link}"
                f"\n\nThis one-time link expires {expires}. If you did not create this account, "
                "ignore this message."
            ),
            html=_email_layout(
                preheader="Confirm your email to activate your learner account.",
                eyebrow="Account verification",
                heading="Your learning record starts here.",
                greeting=f"Hi {safe_name},",
                paragraphs=(
                    "Confirm this email address to activate your learner account and keep "
                    "course access, progress, and workbook evidence attached to you.",
                    f"This one-time link expires on <strong>{safe_expiry}</strong>.",
                ),
                action_label="Verify my email",
                action_link=safe_link,
                security_note=(
                    "If you did not create an Authority Closers account, ignore this message. "
                    "The link can be used only once."
                ),
            ),
        )

    if message.template == "identity-password-reset":
        if message.communication_class != "verification_security":
            raise PermanentProviderError(
                "password-reset template has the wrong communication class"
            )
        link = _action_link(message.variables)
        safe_link = html.escape(link, quote=True)
        expires = _expiry_label(message.variables)
        safe_expiry = html.escape(expires)
        return RenderedEmail(
            subject="Reset your password — Authority Closers",
            text=(
                f"Hi {first_name},\n\nA password reset was requested for your Authority "
                f"Closers learner account.\n\nChoose a new password:\n{link}\n\nThis "
                f"one-time link expires {expires}. If you did not request a reset, ignore "
                "this message; your current password stays unchanged."
            ),
            html=_email_layout(
                preheader="Use this one-time link to choose a new password.",
                eyebrow="Password recovery",
                heading="Reset access. Keep your work.",
                greeting=f"Hi {safe_name},",
                paragraphs=(
                    "A password reset was requested for your learner account. Your course "
                    "progress and saved evidence are not changed by this request.",
                    f"This one-time link expires on <strong>{safe_expiry}</strong>.",
                ),
                action_label="Choose a new password",
                action_link=safe_link,
                security_note=(
                    "If you did not request this reset, ignore this message. Your current "
                    "password remains active and this link will expire automatically."
                ),
            ),
        )

    if message.template == "enrollment-welcome":
        if message.communication_class != "enrollment_welcome_next_action":
            raise PermanentProviderError("welcome template has the wrong communication class")
        link = _action_link(message.variables)
        safe_link = html.escape(link, quote=True)
        return RenderedEmail(
            subject="Your Authority Closers course access is ready",
            text=(
                f"Hi {first_name},\n\nYour free Authority Closers course access is ready. "
                f"Continue with your next learning action:\n{link}\n\nYour progress and workbook "
                "evidence stay attached to your verified learner identity."
            ),
            html=_email_layout(
                preheader="Your free course access is ready. Start your next learning action.",
                eyebrow="Course access ready",
                heading="You’re in. Start the first honest rep.",
                greeting=f"Hi {safe_name},",
                paragraphs=(
                    "Your free Authority Closers course access is ready. Begin with the next "
                    "clear learning action, then reflect and put it to work.",
                    "Your progress and workbook evidence stay attached to your verified identity.",
                ),
                action_label="Continue learning",
                action_link=safe_link,
                security_note=(
                    "This link opens your learner workspace. Sign in only at the official "
                    "Authority Closers domain."
                ),
            ),
        )

    if message.template == "admin-staff-key-created":
        if message.communication_class != "verification_security":
            raise PermanentProviderError("staff key notice has the wrong communication class")
        prefix = _required_text(message.variables, "key_prefix", maximum=24)
        key_name = _required_text(message.variables, "key_name", maximum=80)
        link = _action_link(message.variables)
        safe_link = html.escape(link, quote=True)
        return RenderedEmail(
            subject="A staff key was created for you — Authority Closers Admin",
            text=(
                f'Hi {first_name},\n\nA staff key {prefix}… ("{key_name}") was created for '
                "your Authority Closers Admin account. It lets the Admin command line or an AI "
                "assistant read and change Admin settings for 30 days. The key itself is never "
                f"sent by email.\n\nIf this wasn't you, revoke it at once:\n{link}"
            ),
            html=_email_layout(
                preheader=f"A staff key {html.escape(prefix)}… was created for you.",
                eyebrow="Admin security",
                heading="A staff key was created for you.",
                greeting=f"Hi {safe_name},",
                paragraphs=(
                    f"A staff key <strong>{html.escape(prefix)}…</strong> "
                    f"(&ldquo;{html.escape(key_name)}&rdquo;) was created for your Authority "
                    "Closers Admin account.",
                    "It lets the Admin command line or an AI assistant read and change Admin "
                    "settings for 30 days. The key itself is never sent by email.",
                ),
                action_label="Review your staff keys",
                action_link=safe_link,
                security_note=(
                    "If you did not make this key, revoke it at once in Admin → Integrations "
                    "and tell the owner."
                ),
            ),
        )

    if message.template in {
        "identity-provider-linked",
        "identity-provider-removed",
        "identity-provider-connected",
    }:
        added = message.template != "identity-provider-removed"
        if message.communication_class != "verification_security":
            raise PermanentProviderError("sign-in notice has the wrong communication class")
        provider = _required_text(message.variables, "provider", maximum=20)
        by_email = message.template == "identity-provider-linked"
        if provider not in ({"Google", "Apple"} if by_email else {"Google", "Apple", "Facebook"}):
            raise PermanentProviderError("sign-in notice names an unsupported provider")
        support = _required_text(message.variables, "support_email", maximum=120)
        try:
            changed = datetime.fromisoformat(
                _required_text(message.variables, "changed_at", maximum=64).replace("Z", "+00:00")
            )
        except ValueError as error:
            raise PermanentProviderError("sign-in notice time must be ISO-8601") from error
        if changed.tzinfo is None:
            raise PermanentProviderError("sign-in notice time must include a timezone")
        when = changed.astimezone(UTC).strftime("%d %b %Y at %H:%M UTC")
        link = _action_link(message.variables)
        safe_link = html.escape(link, quote=True)
        safe_support = html.escape(support)
        if added:
            subject = f"{provider} sign-in was added to your Sales XRay account"
            what = f"{provider} sign-in was added to your Authority Closers account on {when}, " + (
                f"because that {provider} account uses the same verified email."
                if by_email
                else "from Settings in Sales XRay."
            )
            next_line = f"You can now sign in to Sales XRay with {provider}."
            not_you = (
                f"Not you? Remove {provider} in Settings → Security → Sign-in methods, or "
                f"write to {support} at once and we will remove it for you."
            )
        else:
            subject = f"{provider} sign-in was removed from your Sales XRay account"
            what = f"{provider} sign-in was removed from your Authority Closers account on {when}."
            next_line = f"You can no longer sign in to Sales XRay with {provider}."
            not_you = (
                "Not you? Sign in another way and check Settings → Security → Sign-in "
                f"methods, or write to {support} at once."
            )
        return RenderedEmail(
            subject=subject,
            text=f"Hi {first_name},\n\n{what} {next_line}\n\n{not_you}\n{link}",
            html=_email_layout(
                preheader=html.escape(subject) + ".",
                eyebrow="Account security",
                heading=html.escape(subject) + ".",
                greeting=f"Hi {safe_name},",
                paragraphs=(html.escape(what), html.escape(next_line)),
                action_label="Review your sign-in methods",
                action_link=safe_link,
                security_note=html.escape(not_you).replace(
                    html.escape(support), f"<strong>{safe_support}</strong>"
                ),
            ),
        )

    if message.template == "organisation-ownership":
        # Owner transfer (organisations/ownership_email.py): both people are told.
        if message.communication_class != "verification_security":
            raise PermanentProviderError("ownership notice has the wrong communication class")
        organisation = _required_text(message.variables, "organisation_name", maximum=200)
        new_owner = _required_text(message.variables, "new_owner_name", maximum=200)
        former_owner = _required_text(message.variables, "former_owner_name", maximum=200)
        recipient = message.variables.get("recipient")
        if recipient not in {"new_owner", "former_owner"}:
            raise PermanentProviderError("ownership notice names no recipient side")
        support = _required_text(message.variables, "support_email", maximum=120)
        try:
            changed = datetime.fromisoformat(
                _required_text(message.variables, "changed_at", maximum=64).replace("Z", "+00:00")
            )
        except ValueError as error:
            raise PermanentProviderError("ownership notice time must be ISO-8601") from error
        if changed.tzinfo is None:
            raise PermanentProviderError("ownership notice time must include a timezone")
        when = changed.astimezone(UTC).strftime("%d %b %Y at %H:%M UTC")
        link = _action_link(message.variables)
        safe_link = html.escape(link, quote=True)
        safe_support = html.escape(support)
        if recipient == "new_owner":
            subject = f"You are now an owner of {organisation} on Sales XRay"
            what = (
                f"{former_owner} gave you their ownership of {organisation} on {when}. You can "
                "now manage everything there, including billing and who else is an owner. "
                f"{former_owner} is now an admin."
            )
        else:
            subject = f"{new_owner} is now an owner of {organisation} on Sales XRay"
            what = (
                f"Ownership of {organisation} moved from you to {new_owner} on {when}. You are "
                "now an admin there. An owner can make you an owner again."
            )
        not_you = f"Not expected? Write to {support} at once."
        return RenderedEmail(
            subject=subject,
            text=f"Hi {first_name},\n\n{what}\n\n{not_you}\n{link}",
            html=_email_layout(
                preheader=html.escape(subject) + ".",
                eyebrow="Organisation",
                heading=html.escape(subject) + ".",
                greeting=f"Hi {safe_name},",
                paragraphs=(html.escape(what),),
                action_label="See your organisation",
                action_link=safe_link,
                security_note=html.escape(not_you).replace(
                    html.escape(support), f"<strong>{safe_support}</strong>"
                ),
            ),
        )

    if message.template == "organisation-owners":
        return _owners_email(message, first_name)

    if message.template in {"identity-account-closed", "identity-account-deletion-requested"}:
        # Settings -> Security -> Delete account (identity/account_deletion.py).
        if message.communication_class != "verification_security":
            raise PermanentProviderError("account deletion email has the wrong communication class")
        try:
            closed = datetime.fromisoformat(
                _required_text(message.variables, "closed_at", maximum=64).replace("Z", "+00:00")
            )
        except ValueError as error:
            raise PermanentProviderError("account deletion time must be ISO-8601") from error
        if closed.tzinfo is None:
            raise PermanentProviderError("account deletion time must include a timezone")
        when = closed.astimezone(UTC).strftime("%d %b %Y at %H:%M UTC")
        link = _action_link(message.variables)
        safe_link = html.escape(link, quote=True)
        if message.template == "identity-account-closed":
            support = _required_text(message.variables, "support_email", maximum=120)
            subject = "Your Sales XRay account is closed"
            what = (
                f"You asked on {when} for your Authority Closers account to be deleted, so we "
                "closed it and signed it out everywhere. Nobody can sign in to it now."
            )
            next_line = (
                "We delete its details, recordings, reports and leads within 2 days, as the "
                "data deletion page explains."
            )
            not_you = (
                f"Didn't ask for this, or changed your mind? Write to {support} at once, "
                "before the deletion is carried out."
            )
            return RenderedEmail(
                subject=subject,
                text=f"Hi {first_name},\n\n{what}\n\n{next_line}\n\n{not_you}\n{link}",
                html=_email_layout(
                    preheader="Your account is closed and will be deleted within 2 days.",
                    eyebrow="Account security",
                    heading=html.escape(subject) + ".",
                    greeting=f"Hi {safe_name},",
                    paragraphs=(html.escape(what), html.escape(next_line)),
                    action_label="How deletion works",
                    action_link=safe_link,
                    security_note=html.escape(not_you).replace(
                        html.escape(support), f"<strong>{html.escape(support)}</strong>"
                    ),
                ),
            )
        account = _required_text(message.variables, "account_email", maximum=320)
        person = _required_text(message.variables, "person_id", maximum=64)
        request_id = _required_text(message.variables, "request_id", maximum=64)
        closing = _required_text(message.variables, "organisations_closing", maximum=6)
        subject = f"Account deletion request: {account}"
        facts = (
            f"{account} asked in Sales XRay on {when} for their account to be deleted. "
            "The account is closed and signed out everywhere.",
            f"Person {person}, deletion request {request_id}. Organisations that close "
            f"with it: {closing}.",
            "Carry it out through the owner-approved deletion process within 2 days: list "
            "what will be deleted, get the owner's approval, take a snapshot, then complete "
            "the request. Audit history stays.",
        )
        return RenderedEmail(
            subject=subject,
            text="Hi team,\n\n" + "\n\n".join(facts) + f"\n\n{link}",
            html=_email_layout(
                preheader=html.escape(subject),
                eyebrow="Account deletion",
                heading="An account asked to be deleted.",
                greeting="Hi team,",
                paragraphs=tuple(html.escape(item) for item in facts),
                action_label="What we promised",
                action_link=safe_link,
                security_note=(
                    "Nothing has been deleted yet. Each deletion needs the owner's approval "
                    "of the exact list."
                ),
            ),
        )

    if message.template == "organisation-invitation":
        if message.communication_class != "verification_security":
            raise PermanentProviderError(
                "organisation invitation has the wrong communication class"
            )
        organisation = _required_text(message.variables, "organisation_name", maximum=80)
        safe_organisation = html.escape(organisation)
        link = _action_link(message.variables)
        safe_link = html.escape(link, quote=True)
        expires = _expiry_label(message.variables)
        join_on_sign_in = message.variables.get("join_on_sign_in") is True
        instructions = (
            "Your organisation administrator has arranged your membership. "
            "Sign in and verify this email address to join."
            if join_on_sign_in
            else "Sign in with this email address, then review and accept the invitation."
        )
        action_label = "Sign in to join" if join_on_sign_in else "Review invitation"
        return RenderedEmail(
            subject="Organisation invitation — Authority Closers",
            text=(
                f"Hi {first_name},\n\nYou’re invited to join {organisation} on Sales XRay. "
                f"{instructions}\n\n"
                f"{action_label}:\n{link}\n\nThis invitation expires {expires}. "
                "The email link alone does not grant membership. If you were not expecting "
                "this invitation, you can ignore it."
            ),
            html=_email_layout(
                preheader=instructions,
                eyebrow="Organisation invitation",
                heading="You’re invited to join an organisation.",
                greeting=f"Hi {safe_name},",
                paragraphs=(
                    f"You’re invited to join <strong>{safe_organisation}</strong> on Sales XRay.",
                    instructions,
                    f"This invitation expires on <strong>{html.escape(expires)}</strong>.",
                ),
                action_label=action_label,
                action_link=safe_link,
                security_note=(
                    "The link alone does not grant membership. If you were not expecting "
                    "this invitation, you can ignore it."
                ),
            ),
        )

    if message.template == "sales-xray-review-invitation":
        if message.communication_class != "verification_security":
            raise PermanentProviderError(
                "review invitation template has the wrong communication class"
            )
        link = _action_link(message.variables)
        safe_link = html.escape(link, quote=True)
        expires = _expiry_label(message.variables)
        safe_expiry = html.escape(expires)
        return RenderedEmail(
            subject="You’re invited to review a saved call — Authority Closers",
            text=(
                f"Hi {first_name},\n\nYou have been invited to review a saved Authority "
                "Closers call. Use this email address to sign in to the reviewer "
                "workspace.\n\nOpen reviewer invitation:\n"
                f"{link}\n\nThis invitation expires "
                f"{expires}. The email link alone does not grant access; your verified "
                "identity and exact review assignment are checked before the call opens."
            ),
            html=_email_layout(
                preheader="A saved call is ready for your bounded reviewer feedback.",
                eyebrow="Reviewer invitation",
                heading="A saved call is ready for your review.",
                greeting=f"Hi {safe_name},",
                paragraphs=(
                    "You have been invited to add source-linked sales, technical, or UX feedback "
                    "to one saved Authority Closers call.",
                    f"Sign in to the reviewer workspace with this email address. This invitation "
                    f"expires on <strong>{safe_expiry}</strong>.",
                ),
                action_label="Open reviewer invitation",
                action_link=safe_link,
                security_note=(
                    "Verify your email in the reviewer workspace to continue. Access is limited "
                    "to your assigned reviews. This invitation does not enroll you in a course."
                ),
            ),
        )

    if message.template == "reviewer-sign-in":
        if message.communication_class != "verification_security":
            raise PermanentProviderError("reviewer sign-in has the wrong communication class")
        link = _action_link(message.variables)
        safe_link = html.escape(link, quote=True)
        expires = _expiry_label(message.variables)
        safe_expiry = html.escape(expires)
        return RenderedEmail(
            subject="Sign in to your reviewer workspace — Authority Closers",
            text=(
                f"Hi {first_name},\n\nConfirm your email to open your assigned reviews.\n\n"
                f"Open reviewer workspace:\n{link}\n\nThis one-time sign-in link expires "
                f"{expires}. If you did not request it, ignore this email."
            ),
            html=_email_layout(
                preheader="Confirm your email to open your assigned reviews.",
                eyebrow="Reviewer sign-in",
                heading="Your reviews are ready when you are.",
                greeting=f"Hi {safe_name},",
                paragraphs=(
                    "Confirm your email to sign in to the Authority Closers reviewer workspace.",
                    f"This one-time link expires on <strong>{safe_expiry}</strong>.",
                ),
                action_label="Open reviewer workspace",
                action_link=safe_link,
                security_note=(
                    "If you did not request this sign-in link, ignore this email. "
                    "Access to each review is checked when you open it."
                ),
            ),
        )

    if message.template == "sales-xray-tester-welcome":
        if message.communication_class != "enrollment_welcome_next_action":
            raise PermanentProviderError("tester welcome has the wrong communication class")
        address = _required_text(message.variables, "email", maximum=320)
        if address.lower() != message.to.lower():
            raise PermanentProviderError("tester welcome names another address")
        return _tester_welcome(first_name, address)

    if message.template == "ai-credit-runway":
        if message.communication_class != "verification_security":
            raise PermanentProviderError("credit runway has the wrong communication class")
        if message.to.lower() != "admin@authorityclosers.com":
            raise PermanentProviderError("credit runway goes to the owner only")
        return _credit_runway(message.variables)

    if message.template == "billing-renewal-stops":
        return _renewal_stops(message)

    raise PermanentProviderError("email template is not implemented by the Resend adapter")


class ResendEmailAdapter:
    """Small Resend REST adapter with fail-closed error classification."""

    def __init__(
        self,
        *,
        api_key: str,
        from_address: str,
        approved_templates: ApprovedTemplateRegistry | None = None,
        http_client: httpx.AsyncClient | None = None,
        timeout_seconds: float = 15.0,
    ) -> None:
        normalized_key = api_key.strip()
        if len(normalized_key) < 12 or "\n" in normalized_key or "\r" in normalized_key:
            raise ValueError("Resend API key is not configured")
        normalized_from = from_address.strip()
        _display_name, parsed_address = parseaddr(normalized_from)
        if (
            not normalized_from
            or len(normalized_from) > 320
            or "\n" in normalized_from
            or "\r" in normalized_from
            or parsed_address.count("@") != 1
        ):
            raise ValueError("Resend sender address is invalid")
        if not 1 <= timeout_seconds <= 60:
            raise ValueError("Resend timeout must be between one and sixty seconds")
        self._api_key = normalized_key
        self._from_address = normalized_from
        self._registry = approved_templates or ApprovedTemplateRegistry()
        self._client = http_client
        self._timeout = httpx.Timeout(timeout_seconds)

    async def send(self, message: EmailMessage) -> DeliveryReceipt:
        message.validate(self._registry)
        rendered = render_email(message)
        payload = {
            "from": self._from_address,
            "to": [message.to],
            "subject": rendered.subject,
            "text": rendered.text,
            "html": rendered.html,
        }
        if rendered.reply_to:
            payload["reply_to"] = rendered.reply_to
        headers = {
            "Authorization": f"Bearer {self._api_key}",
            "Idempotency-Key": message.idempotency_key,
        }
        try:
            if self._client is None:
                async with httpx.AsyncClient(
                    timeout=self._timeout,
                    follow_redirects=False,
                    verify=await outbound.trusted(),
                ) as client:
                    response = await client.post(
                        RESEND_EMAIL_ENDPOINT,
                        headers=headers,
                        json=payload,
                    )
            else:
                response = await self._client.post(
                    RESEND_EMAIL_ENDPOINT,
                    headers=headers,
                    json=payload,
                )
        except (httpx.TimeoutException, httpx.NetworkError):
            # httpx cannot prove whether a timeout/disconnect happened before
            # or after Resend accepted the request. Quarantine the durable job
            # instead of silently replaying it, including after Resend's
            # finite idempotency window has elapsed.
            raise AmbiguousDeliveryProviderError(
                "Resend delivery outcome is unknown because no receipt was returned"
            ) from None

        provider_error = self._provider_error_name(response)
        if response.status_code == 409 and provider_error == "concurrent_idempotent_requests":
            raise AmbiguousDeliveryProviderError(
                "Resend delivery outcome is unknown while processing the same idempotent request"
            )
        if response.status_code == 409 and provider_error == "invalid_idempotent_request":
            raise EmailMessageConflictError(
                "Resend idempotency key was reused for different canonical content"
            )
        if response.status_code in {425, 429}:
            raise TransientProviderError(f"Resend returned retryable status {response.status_code}")
        if response.status_code == 408 or response.status_code >= 500:
            raise AmbiguousDeliveryProviderError(
                f"Resend returned status {response.status_code} with unknown delivery outcome"
            )
        if response.status_code < 200 or response.status_code >= 300:
            raise PermanentProviderError(
                f"Resend rejected the email request with status {response.status_code}"
            )

        try:
            body = response.json()
        except ValueError:
            raise AmbiguousDeliveryProviderError(
                "Resend accepted the request but returned unusable receipt evidence"
            ) from None
        provider_message_id = body.get("id") if isinstance(body, dict) else None
        if (
            not isinstance(provider_message_id, str)
            or not provider_message_id.strip()
            or len(provider_message_id) > 128
        ):
            raise AmbiguousDeliveryProviderError(
                "Resend accepted the request but returned unusable receipt evidence"
            )
        return DeliveryReceipt(
            idempotency_key=message.idempotency_key,
            provider_message_id=provider_message_id,
            accepted=True,
            deduplicated=False,
            accepted_at=datetime.now(UTC),
        )

    @staticmethod
    def _provider_error_name(response: httpx.Response) -> str | None:
        try:
            body = response.json()
        except ValueError:
            return None
        if not isinstance(body, dict):
            return None
        name = body.get("name")
        return name if isinstance(name, str) else None


__all__ = [
    "RESEND_EMAIL_ENDPOINT",
    "RenderedEmail",
    "ResendEmailAdapter",
    "render_email",
]
