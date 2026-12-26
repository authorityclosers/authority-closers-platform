"""Plivo: the company number's second calling service, beside Exotel.

A call from the app goes like this. We ask Plivo to ring the seller. When the seller picks
up, Plivo asks our answer address what to do, and we tell it to record both sides, ring the
lead from the company number, and play the recording notice to the lead before the two are
joined. A lead who calls the company number back hears the same notice, then the seller's
phone rings (``http.py`` holds both addresses; the words Plivo reads are built here).

- **One account per company.** A company's calls, recordings and number live in its own
  Plivo account: either its own organisation at Plivo (``AC_TELEPHONY_PLIVO_ACCOUNTS``) or
  a subaccount of ours made by the set-up (``number_setup.py``). ``PlivoProvider`` does
  nothing by itself; ``for_company`` gives the one bound to that company's account, and a
  bound one refuses any address outside it. A subaccount's token is never stored: it is
  read from Plivo when needed and kept in memory for ten minutes.
- **Signed callbacks.** Every request from Plivo carries ``X-Plivo-Signature-V3``, made
  with that account's token over the exact address and form. Anything else is a 404.
- **Recordings** are read with the account's sign-in. By default Plivo leaves them open to
  anyone with the address, so before each call we check that they are locked.

Read 25 Dec 2026: plivo.com/docs/voice/api/calls, /voice/xml/routing, /voice/xml/record,
/voice/api/recordings, /voice/concepts/signature-validation, /account/api/subaccount.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
import re
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Final
from urllib.parse import parse_qsl, quote, urlsplit
from uuid import UUID, uuid4
from xml.sax.saxutils import escape, quoteattr

import httpx
import structlog

from ac_platform.lead_desk import outbound
from ac_platform.lead_desk.telephony.providers import (
    BridgeRequest,
    CallReport,
    ProviderCall,
    Recording,
    TelephonyError,
    download_recording,
    normal_status,
    whole,
)

events = structlog.get_logger(__name__)

API: Final = "https://api.plivo.com/v1/Account"
MEDIA: Final = "https://media.plivo.com/v1/Account"
# Where the set-up keeps a company's subaccount id, in the Lead Desk settings (number_setup).
SETUP_KEY: Final = "company_number"
_AUTH_ID: Final[re.Pattern[str]] = re.compile(r"^(MA|SA)[A-Z0-9]{10,30}$")
_ID: Final[re.Pattern[str]] = re.compile(r"^[A-Za-z0-9-]{1,64}$")
_TOKEN_FOR: Final = 600.0
_LOCKED_FOR: Final = 3600.0
# Plivo writes a call's details shortly after it ends; until then we ask again.
_DETAILS_WITHIN: Final = timedelta(seconds=90)
_BUSY: Final[frozenset[int]] = frozenset({3010, 3100})
_NOT_PICKED: Final[frozenset[int]] = frozenset({1000, 3000, 3020, 3110, 4000, 4010, 6010})

_tokens: dict[str, tuple[str, float]] = {}
_locked: dict[str, float] = {}

NOT_READY: Final = "The call's details aren't ready yet. Try again in a minute."
SETUP_WRONG: Final = "Company calling isn't set up right. Call from your own phone for now."
OPEN_RECORDINGS: Final = (
    "Company calls wait until their recordings are locked. Call from your own phone for now."
)


@dataclass(frozen=True, slots=True)
class PlivoAccount:
    auth_id: str
    token: str | None = field(default=None, repr=False)
    parent: PlivoAccount | None = field(default=None, repr=False)

    @property
    def base(self) -> str:
        return f"{API}/{quote(self.auth_id, safe='')}"

    def recording_url(self, recording_id: str) -> str:
        return f"{MEDIA}/{quote(self.auth_id, safe='')}/Recording/{recording_id}.mp3"


@dataclass(frozen=True, slots=True)
class PlivoAccounts:
    """Which Plivo account each company calls through."""

    own: Mapping[UUID, PlivoAccount] = field(default_factory=dict)
    parent: PlivoAccount | None = None

    def for_company(self, tenant_id: UUID, config: Mapping[str, Any]) -> PlivoAccount | None:
        mine = self.own.get(tenant_id)
        if mine is not None:
            return mine
        raw = config.get(SETUP_KEY)
        sub = str(raw.get("account") or "") if isinstance(raw, Mapping) else ""
        if self.parent is None or not sub.startswith("SA") or not _AUTH_ID.match(sub):
            return None
        return PlivoAccount(sub, parent=self.parent)


def accounts_from_env(env: Mapping[str, str] | None = None) -> PlivoAccounts | None:
    """The accounts this environment holds, or None (calls through Plivo stay off).

    ``AC_TELEPHONY_PLIVO_ACCOUNTS`` is ``company id:auth id:auth token``, comma-separated:
    companies with their own organisation at Plivo. ``AC_TELEPHONY_PLIVO_AUTH_ID`` and
    ``_AUTH_TOKEN`` are our main account, whose subaccounts the set-up makes."""
    env = os.environ if env is None else env
    own: dict[UUID, PlivoAccount] = {}
    used: set[str] = set()
    for part in (env.get("AC_TELEPHONY_PLIVO_ACCOUNTS") or "").split(","):
        bits = [bit.strip() for bit in part.split(":")]
        if len(bits) != 3 or not _AUTH_ID.match(bits[1]) or not bits[2]:
            continue
        try:
            tenant = UUID(bits[0])
        except ValueError:
            continue
        if bits[1] in used or tenant in own:  # one account, one company
            return None
        used.add(bits[1])
        own[tenant] = PlivoAccount(bits[1], bits[2])
    main_id = (env.get("AC_TELEPHONY_PLIVO_AUTH_ID") or "").strip()
    main_token = (env.get("AC_TELEPHONY_PLIVO_AUTH_TOKEN") or "").strip()
    parent = (
        PlivoAccount(main_id, main_token)
        if main_id.startswith("MA") and _AUTH_ID.match(main_id) and main_token
        else None
    )
    return PlivoAccounts(own, parent) if own or parent else None


# ----- signed callbacks -------------------------------------------------------------------


def signature(token: str, url: str, form: Mapping[str, Sequence[str]], nonce: str) -> str:
    """Plivo's V3 signature of a POST: the address, "?" and its query, "." and the form's
    sorted names and values, "." and the nonce, signed with the account's token."""
    parts = urlsplit(url)
    signed = f"{parts.scheme}://{parts.netloc}{parts.path}"
    first: dict[str, str] = {}
    for name, value in parse_qsl(parts.query, keep_blank_values=True):
        first.setdefault(name, value)
    query = "&".join(f"{name}={first[name]}" for name in sorted(first))
    if query or form:
        signed += f"?{query}"
    if query and form:
        signed += "."
    signed += "".join(f"{name}{value}" for name in sorted(form) for value in sorted(form[name]))
    digest = hmac.new(token.encode(), f"{signed}.{nonce}".encode(), hashlib.sha256).digest()
    return base64.b64encode(digest).decode()


def read_form(raw: bytes) -> dict[str, list[str]]:
    form: dict[str, list[str]] = {}
    try:
        pairs = parse_qsl(raw.decode("utf-8"), keep_blank_values=True, max_num_fields=200)
    except (UnicodeDecodeError, ValueError):
        return {}
    for name, value in pairs:
        form.setdefault(name, []).append(value)
    return form


# ----- the words Plivo reads --------------------------------------------------------------


def _response(*inner: str) -> str:
    return f'<?xml version="1.0" encoding="UTF-8"?><Response>{"".join(inner)}</Response>'


def play_xml(url: str) -> str:
    return _response(f"<Play>{escape(url)}</Play>")


def say_xml(words: str) -> str:
    # Plivo's own voices have no Indian English; an unknown language could end the call.
    return _response(f'<Speak language="en-GB">{escape(words)}</Speak>', "<Hangup/>")


def hangup_xml() -> str:
    return _response("<Hangup/>")


def _record(limit: int, status_url: str) -> str:
    # maxLength is 60 seconds unless it is said.
    return (
        '<Record startOnDialAnswer="true" redirect="false" fileFormat="mp3" '
        f'recordChannelType="stereo" maxLength="{int(limit)}" '
        f'callbackUrl={quoteattr(status_url)} callbackMethod="POST"/>'
    )


def bridge_xml(*, lead: str, caller_id: str, limit: int, notice_url: str, status_url: str) -> str:
    """The seller has picked up: ring the lead, play them the notice, join, record both."""
    return _response(
        _record(limit, status_url),
        f'<Dial callerId={quoteattr(caller_id)} timeLimit="{int(limit)}" timeout="40" '
        f'redirect="false" confirmSound={quoteattr(notice_url)} '
        f'callbackUrl={quoteattr(status_url)} callbackMethod="POST">'
        f"<Number>{escape(lead)}</Number></Dial>",
    )


def callback_xml(
    *, seller: str, caller_id: str, limit: int, notice_url: str, status_url: str, after_url: str
) -> str:
    """A lead called the company number: they hear the notice, then the seller's phone rings."""
    return _response(
        f"<Play>{escape(notice_url)}</Play>",
        _record(limit, status_url),
        f'<Dial callerId={quoteattr(caller_id)} timeLimit="{int(limit)}" timeout="30" '
        f'action={quoteattr(after_url)} method="POST" redirect="true" '
        f'callbackUrl={quoteattr(status_url)} callbackMethod="POST">'
        f"<Number>{escape(seller)}</Number></Dial>",
    )


# ----- one company's account --------------------------------------------------------------


def _refusal(response: httpx.Response) -> TelephonyError:
    try:
        body = response.json()
    except ValueError:
        body = {}
    said = str(body.get("error") or body.get("message") or "") if isinstance(body, dict) else ""
    # The words can hold a number, so only their kind is logged.
    about = "compliance" if "compliance" in said.lower() else None
    events.info(
        "lead_desk_company_call_refused",
        provider="plivo",
        http=response.status_code,
        about=about,
    )
    if response.status_code in {401, 403}:
        return TelephonyError(
            "Company calling isn't set up right: the calling service refused our keys.",
            status=503,
            code="keys",
        )
    if response.status_code == 429:
        return TelephonyError(
            "Too many calls at once. Try again in a minute.", status=429, code="busy"
        )
    if response.status_code == 404:
        return TelephonyError(
            "The calling service doesn't know this call.", status=404, code="unknown"
        )
    if about is not None:
        return TelephonyError(
            "The company number's papers aren't accepted yet. Call from your own phone for now.",
            status=409,
            code="papers",
        )
    if response.status_code < 500:
        return TelephonyError("The calling service couldn't place this call.", code="refused")
    return TelephonyError("The calling service had a problem. Try again in a minute.")


def _moment(raw: object) -> datetime | None:
    text = str(raw or "").strip()
    if not text or text.lower() == "none":
        return None
    try:
        found = datetime.fromisoformat(text)
    except ValueError:
        return None
    return found.replace(tzinfo=UTC) if found.tzinfo is None else found.astimezone(UTC)


def _picked_up(details: Mapping[str, Any]) -> bool:
    return _moment(details.get("answer_time")) is not None or bool(
        whole(details.get("bill_duration"))
    )


def _billed(details: Mapping[str, Any]) -> int:
    return whole(details.get("billed_duration")) or whole(details.get("bill_duration")) or 0


def _missed(details: Mapping[str, Any]) -> str:
    code = whole(details.get("hangup_cause_code"))
    if code in _BUSY:
        return "busy"
    return "no_answer" if code is None or code in _NOT_PICKED else "failed"


class PlivoProvider:
    """Plivo's calls API. Unbound, it only knows the accounts; ``for_company`` binds it."""

    name = "plivo"
    label = "Plivo"
    real = True

    def __init__(
        self,
        accounts: PlivoAccounts,
        client: httpx.AsyncClient | None = None,
        *,
        account: PlivoAccount | None = None,
        timeout: float = 15,
    ) -> None:
        self.accounts = accounts
        self.account = account
        self._client = client
        self.timeout = timeout

    def for_company(self, tenant_id: UUID, config: Mapping[str, Any]) -> PlivoProvider | None:
        found = self.accounts.for_company(tenant_id, config)
        return self.bound(found) if found is not None else None

    def bound(self, account: PlivoAccount) -> PlivoProvider:
        return PlivoProvider(self.accounts, self._client, account=account, timeout=self.timeout)

    def _mine(self) -> PlivoAccount:
        if self.account is None:
            raise TelephonyError(SETUP_WRONG, status=503, code="account")
        return self.account

    async def token(self) -> str:
        """This account's token; a subaccount's is read from Plivo, never stored."""
        account = self._mine()
        if account.token is not None:
            return account.token
        kept = _tokens.get(account.auth_id)
        if kept is not None and time.monotonic() - kept[1] < _TOKEN_FOR:
            return kept[0]
        if account.parent is None:
            raise TelephonyError(SETUP_WRONG, status=503, code="account")
        body = await self.bound(account.parent).request(
            "GET", f"/Subaccount/{quote(account.auth_id, safe='')}/"
        )
        token = str(body.get("auth_token") or "")
        if not token or body.get("auth_id") != account.auth_id or body.get("enabled") is False:
            raise TelephonyError(SETUP_WRONG, status=503, code="account")
        _tokens[account.auth_id] = (token, time.monotonic())
        return token

    async def signed(self, url: str, form: Mapping[str, Sequence[str]], headers: Any) -> bool:
        """Whether Plivo sent this request, for this company's account."""
        nonce = str(headers.get("x-plivo-signature-v3-nonce") or "")
        given = str(headers.get("x-plivo-signature-v3") or "")
        if not nonce or not given or len(given) > 1000 or len(nonce) > 200:
            return False
        wanted = signature(await self.token(), url, form, nonce).encode()
        return any(hmac.compare_digest(wanted, one.strip().encode()) for one in given.split(","))

    async def request(
        self,
        method: str,
        path: str,
        *,
        json: Mapping[str, Any] | None = None,
        params: Mapping[str, str] | None = None,
        data: Mapping[str, str] | None = None,
        files: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        account = self._mine()
        token = await self.token()
        client = self._client or httpx.AsyncClient(
            timeout=self.timeout, verify=await outbound.trusted()
        )
        try:
            response = await client.request(
                method,
                f"{account.base}{path}",
                json=json,
                params=params,
                data=data,
                files=files,
                auth=(account.auth_id, token),
                headers={"Accept": "application/json"},
                follow_redirects=False,
            )
        except httpx.HTTPError:
            raise TelephonyError(
                "The calling service didn't answer. Try again in a minute."
            ) from None
        finally:
            if self._client is None:
                await client.aclose()
        if response.status_code in {401, 403}:
            _tokens.pop(account.auth_id, None)
        if response.status_code >= 300:
            raise _refusal(response)
        if response.status_code == 204 or not response.content:
            return {}
        try:
            body = response.json()
        except ValueError:
            raise TelephonyError("The calling service answered in a way we can't read.") from None
        return body if isinstance(body, dict) else {}

    # ----- a call ---------------------------------------------------------------------------

    async def start_bridge(self, request: BridgeRequest) -> ProviderCall:
        # The notice and the recording's callbacks come from our addresses: without them no
        # call is placed (the notice is always played).
        if not (request.answer_url and request.status_url and request.notice_url):
            raise TelephonyError(SETUP_WRONG, status=503, code="addresses")
        if not await self.recordings_locked():
            raise TelephonyError(OPEN_RECORDINGS, status=503, code="recordings_open")
        body = await self.request(
            "POST",
            "/Call/",
            json={
                "from": request.caller_id,
                "to": request.seller,
                "answer_url": request.answer_url,
                "answer_method": "POST",
                "hangup_url": request.status_url,
                "hangup_method": "POST",
                "ring_timeout": 40,
                "time_limit": request.time_limit,
            },
        )
        sid = body.get("request_uuid")
        sid = str(sid[0] if isinstance(sid, list) and sid else sid or "")
        if not _ID.match(sid):
            raise TelephonyError("The calling service didn't start the call. Try again.")
        return ProviderCall(sid=sid, status="queued")

    async def _details(self, sid: str, *, live: bool = False) -> dict[str, Any] | None:
        if not _ID.match(sid):
            raise TelephonyError("The calling service doesn't know this call.", status=404)
        try:
            return await self.request(
                "GET",
                f"/Call/{quote(sid, safe='')}/",
                params={"status": "live"} if live else None,
            )
        except TelephonyError as error:
            if error.code == "unknown":
                return None
            raise

    async def _other(
        self, first: Mapping[str, Any], sid: str, other_leg: str | None
    ) -> dict[str, Any] | None:
        """The second phone's call: named by Plivo's signed callback, else found by its
        parent among the company number's calls of those minutes."""
        ended = _moment(first.get("end_time"))
        recent = ended is None or datetime.now(UTC) - ended < _DETAILS_WITHIN
        if other_leg:
            found = await self._details(other_leg)
            if found is None and recent:
                raise TelephonyError(NOT_READY, status=409, code="not_ready")
            if found is not None and found.get("parent_call_uuid") in (None, "", sid):
                return found
        number = first.get("to_number" if self._inbound(first) else "from_number")
        began = _moment(first.get("initiation_time"))
        if number and began is not None and ended is not None:
            body = await self.request(
                "GET",
                "/Call/",
                params={
                    "from_number": str(number).lstrip("+"),
                    "end_time__gte": f"{began - timedelta(minutes=1):%Y-%m-%d %H:%M:%S}",
                    "end_time__lte": f"{ended + timedelta(minutes=2):%Y-%m-%d %H:%M:%S}",
                    "limit": "20",
                },
            )
            rows = body.get("objects")
            for row in rows if isinstance(rows, list) else ():
                if isinstance(row, dict) and row.get("parent_call_uuid") == sid:
                    return row
        if recent:
            raise TelephonyError(NOT_READY, status=409, code="not_ready")
        return None

    @staticmethod
    def _inbound(details: Mapping[str, Any]) -> bool:
        return str(details.get("call_direction") or "").lower() == "inbound"

    async def report(self, sid: str, *, other_leg: str | None = None) -> CallReport:
        live = await self._details(sid, live=True)
        if live is not None and live.get("call_status"):
            state = normal_status(live.get("call_status"))
            inbound = str(live.get("direction") or "").lower() == "inbound"
            if state in {"queued", "ringing", "in_progress"}:
                return CallReport(
                    sid=sid,
                    status=state,
                    seller_answered=True if state == "in_progress" and not inbound else None,
                )
        first = await self._details(sid)
        if first is None:
            raise TelephonyError(NOT_READY, status=409, code="not_ready")
        source = str(first.get("hangup_source") or "").strip()[:40] or None
        if not _picked_up(first):
            return CallReport(
                sid=sid, status=_missed(first), seller_answered=False, hung_up_by=source
            )
        inbound = self._inbound(first)
        other = await self._other(first, sid, other_leg)
        joined = other is not None and _picked_up(other)
        talk = (whole(other.get("bill_duration")) or 0) if other is not None and joined else 0
        return CallReport(
            sid=sid,
            status="completed" if joined else _missed(other) if other else "no_answer",
            seller_answered=joined if inbound else True,
            lead_answered=joined,
            talk_seconds=talk,
            total_seconds=whole(first.get("bill_duration")),
            # Billed seconds, so our own rate counts what Plivo charges for. Its price is not
            # used until the pilot shows which currency the field is in.
            leg_seconds=tuple(
                seconds
                for seconds in (_billed(first), _billed(other) if other and joined else 0)
                if seconds
            ),
            recording_url=await self._recording_of(sid, _moment(first.get("end_time")))
            if joined
            else None,
            hung_up_by=source,
        )

    # ----- recordings -----------------------------------------------------------------------

    async def _recording_of(self, sid: str, ended: datetime | None) -> str | None:
        params = {"call_uuid": sid, "limit": "5"}
        if ended is not None:  # without a time Plivo looks only at the last seven days
            params["add_time__gte"] = f"{ended - timedelta(days=1):%Y-%m-%d %H:%M:%S}"
            params["add_time__lte"] = f"{ended + timedelta(days=7):%Y-%m-%d %H:%M:%S}"
        body = await self.request("GET", "/Recording/", params=params)
        rows = body.get("objects")
        for row in rows if isinstance(rows, list) else ():
            if isinstance(row, dict) and row.get("call_uuid") in (None, sid):
                found = str(row.get("recording_id") or "")
                if _ID.match(found):
                    # Our own address for it: the one Plivo names could be anywhere.
                    return self._mine().recording_url(found)
        return None

    def _recording_id(self, url: str) -> str:
        prefix = self._mine().recording_url("").removesuffix(".mp3")
        name = url.removeprefix(prefix).removesuffix(".mp3") if url.startswith(prefix) else ""
        if not _ID.match(name) or url != self._mine().recording_url(name):
            raise TelephonyError("That recording isn't from the calling service.", status=404)
        return name

    async def fetch_recording(self, url: str) -> Recording:
        self._recording_id(url)
        return await download_recording(
            url,
            auth=(self._mine().auth_id, await self.token()),
            client=self._client,
            redirect_to=(".plivo.com", ".amazonaws.com"),
        )

    async def delete_recording(self, url: str) -> None:
        """Plivo's own copy, once the person who owns the call erased it here."""
        try:
            await self.request("DELETE", f"/Recording/{self._recording_id(url)}/")
        except TelephonyError as error:
            if error.code != "unknown":  # already gone
                raise

    async def recordings_locked(self) -> bool:
        """Whether this account's recordings need its sign-in: asked without it for the newest
        one, or for one that isn't there while the account has none yet."""
        account = self._mine()
        if time.monotonic() - _locked.get(account.auth_id, -_LOCKED_FOR) < _LOCKED_FOR:
            return True
        since = datetime.now(UTC) - timedelta(days=29)  # Plivo searches at most 30 days
        body = await self.request(
            "GET",
            "/Recording/",
            params={"limit": "1", "add_time__gte": f"{since:%Y-%m-%d %H:%M:%S}"},
        )
        rows = body.get("objects")
        first = rows[0] if isinstance(rows, list) and rows and isinstance(rows[0], dict) else None
        name = str(first.get("recording_id") or "") if first else ""
        if not _ID.match(name):
            name = str(uuid4())
        client = self._client or httpx.AsyncClient(
            timeout=self.timeout, verify=await outbound.trusted()
        )
        try:
            async with client.stream(
                "GET", account.recording_url(name), follow_redirects=False
            ) as response:
                locked = response.status_code in {401, 403}
        except httpx.HTTPError:
            raise TelephonyError(
                "The calling service didn't answer. Try again in a minute."
            ) from None
        finally:
            if self._client is None:
                await client.aclose()
        if locked:
            _locked[account.auth_id] = time.monotonic()
        else:
            events.warning("lead_desk_company_recordings_open", provider="plivo")
        return locked


def forget() -> None:
    """Tests only: what this process remembers of tokens and locks."""
    _tokens.clear()
    _locked.clear()


__all__ = ["PlivoAccount", "PlivoAccounts", "PlivoProvider", "accounts_from_env"]
