"""Meta Lead Ads for the Sales Xray CRM: Continue with Meta, pick Pages and forms, leads arrive.

How it works:
1. A manager presses Continue with Meta. Meta's Facebook Login for Business asks which
   Pages to share (AC's Meta app, configuration ``AC_META_LOGIN_CONFIG_ID``).
2. The callback swaps the code for a long-lived user token and reads the Pages and
   their Page tokens. Each Page becomes a CRM source (kind ``meta``) with its token
   sealed by AES-GCM (``AC_LEAD_DESK_TOKEN_KEY``); it stays off until the manager
   connects it.
3. Connecting a Page subscribes AC's app to the Page's ``leadgen`` field and pulls
   the last week's leads, so the manager sees leads straight away; the rest of what
   Meta still keeps (90 days) follows in the background (``meta_backfill``). Every
   form on the Page is read, so a form made later comes in by itself.
4. For every new lead Meta posts a signed webhook (``X-Hub-Signature-256``, keyed by
   the app secret). The CRM fetches that lead with the Page token and files it through
   ``LeadDesk.ingest``; ``leadgen_id`` is the reference, so a lead is never added twice.
   A lead Meta's testing tools made is filed as test data (``is_test_lead``).

Nothing here runs until the app's settings exist; ``config()`` then returns None and
the Sources tab says it is waiting for AC's Meta app.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from collections.abc import AsyncIterator, Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Final, Literal
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import UUID

import httpx
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

GRAPH: Final[str] = "https://graph.facebook.com"
DIALOG: Final[str] = "https://www.facebook.com"
STATE_SECONDS: Final[int] = 15 * 60
LEAD_FIELDS: Final[str] = (
    "id,created_time,field_data,ad_id,ad_name,adset_id,adset_name,campaign_id,"
    "campaign_name,form_id,platform,is_organic"
)
MAX_PAGES: Final[int] = 50
# Meta keeps a form's leads for 90 days; "Bring in older leads" reads the last 7, 30 or
# all 90, as the manager picks (owner, 2 Nov 2026).
BACKFILL_DAYS: Final[int] = 90
OLDER_DAYS: Final[tuple[int, ...]] = (7, 30, 90)
# "How many older leads": the most read to count them; past it the page says "2,000+".
COUNT_MAX: Final[int] = 2000
# Connecting and the scheduled pull read the last week straight away.
PULL_DAYS: Final[int] = 7
PULL_MAX: Final[int] = 1000
PAGE_SIZE: Final[int] = 100
MAX_FORMS: Final[int] = 500
MAX_AD_ACCOUNTS: Final[int] = 50

ErrorKind = Literal["token", "permission", "lead_access", "other"]


class MetaError(ValueError):
    """Something about Meta failed; the message is safe to show a manager.

    ``kind`` says what the manager can do about it: connect again (``token``), allow
    the permission (``permission``), let Sales Xray read the Page's leads in Meta's
    Leads Access Manager (``lead_access``), or try again later (``other``).
    """

    def __init__(
        self,
        message: str,
        kind: ErrorKind = "other",
        code: int | None = None,
        *,
        detail: str | None = None,
        subcode: int | None = None,
    ) -> None:
        super().__init__(message)
        self.kind: ErrorKind = kind
        self.code = code
        # Meta's own words and subcode, for owners and admins (Settings → Connected apps).
        self.detail = detail
        self.subcode = subcode


@dataclass(frozen=True, slots=True)
class MetaConfig:
    app_id: str
    app_secret: str
    login_config_id: str
    verify_token: str
    token_key: bytes
    graph_version: str

    @property
    def graph(self) -> str:
        return f"{GRAPH}/{self.graph_version}"


@dataclass(frozen=True, slots=True)
class UserToken:
    """The token of one Continue with Meta, and when it stops working (None: never)."""

    token: str
    expires_at: int | None


def token_key(raw: str) -> bytes | None:
    """``AC_LEAD_DESK_TOKEN_KEY`` as the 32 bytes that seal tokens, or None if it isn't."""
    try:
        key = base64.urlsafe_b64decode(raw.strip() + "==")
    except (ValueError, TypeError):
        return None
    return key if len(key) == 32 else None


def config(env: Mapping[str, str] | None = None) -> MetaConfig | None:
    """AC's Meta app settings, or None while any is missing (the connector stays off)."""
    env = os.environ if env is None else env
    names = (
        "AC_META_APP_ID",
        "AC_META_APP_SECRET",
        "AC_META_LOGIN_CONFIG_ID",
        "AC_META_WEBHOOK_VERIFY_TOKEN",
        "AC_LEAD_DESK_TOKEN_KEY",
    )
    values = {name: (env.get(name) or "").strip() for name in names}
    if not all(values.values()):
        return None
    key = token_key(values["AC_LEAD_DESK_TOKEN_KEY"])
    if key is None:
        return None
    return MetaConfig(
        app_id=values["AC_META_APP_ID"],
        app_secret=values["AC_META_APP_SECRET"],
        login_config_id=values["AC_META_LOGIN_CONFIG_ID"],
        verify_token=values["AC_META_WEBHOOK_VERIFY_TOKEN"],
        token_key=key,
        graph_version=(env.get("AC_META_GRAPH_VERSION") or "v23.0").strip(),
    )


# ----- Page tokens at rest ---------------------------------------------------------


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def seal(key: bytes, token: str, *, page_id: str) -> dict[str, str]:
    """AES-GCM with the Page id as associated data: a token can't be moved to another Page."""
    nonce = secrets.token_bytes(12)
    sealed = AESGCM(key).encrypt(nonce, token.encode(), page_id.encode())
    return {"n": _b64(nonce), "c": _b64(sealed)}


def unseal(key: bytes, box: Mapping[str, Any], *, page_id: str) -> str:
    try:
        return (
            AESGCM(key)
            .decrypt(_unb64(str(box["n"])), _unb64(str(box["c"])), page_id.encode())
            .decode()
        )
    except Exception:  # noqa: BLE001 - any failure means the token can't be used
        raise MetaError("Connect this Page with Meta again.", "token") from None


# ----- OAuth state -------------------------------------------------------------------


def make_state(
    secret: str,
    *,
    tenant_id: UUID,
    person_id: UUID,
    now: float | None = None,
    app_challenge: str | None = None,
    card: str | None = None,
    hub_sources: bool = False,
    wizard: bool = False,
) -> str:
    """Signed state for a provider sign-in. ``app_challenge`` marks a Connect started
    in the Sales Xray app, which finishes there (see ``app_return``); ``card`` one
    started from Settings → Connected apps, which comes back there."""
    body = {
        "t": str(tenant_id),
        "p": str(person_id),
        "x": int((now or time.time()) + STATE_SECONDS),
        "n": secrets.token_urlsafe(12),
    }
    if app_challenge is not None:
        body["a"] = app_challenge
    if card is not None:
        body["r"] = card
    if hub_sources:
        body["hs"] = True
    if wizard:
        body["w"] = True
    raw = _b64(json.dumps(body, separators=(",", ":")).encode())
    mac = hmac.new(secret.encode(), raw.encode(), hashlib.sha256).digest()
    return f"{raw}.{_b64(mac)}"


def peek_state(secret: str, state: str, *, now: float | None = None) -> dict[str, Any]:
    """The state's body when it is ours and unexpired, whoever holds it."""
    try:
        raw, mac = state.split(".", 1)
        expected = hmac.new(secret.encode(), raw.encode(), hashlib.sha256).digest()
        if not hmac.compare_digest(expected, _unb64(mac)):
            raise ValueError("mac")
        body = json.loads(_unb64(raw))
        if not isinstance(body, dict):
            raise ValueError("shape")
    except (ValueError, TypeError, json.JSONDecodeError):
        raise MetaError("That Meta sign-in didn't come from this page. Start again.") from None
    if int(body.get("x", 0)) < (now or time.time()):
        raise MetaError("That Meta sign-in took too long. Start again.")
    return body


def read_state(
    secret: str, state: str, *, tenant_id: UUID, person_id: UUID, now: float | None = None
) -> dict[str, Any]:
    """The state must be ours, unexpired, and from the same person in the same workspace."""
    body = peek_state(secret, state, now=now)
    if body.get("t") != str(tenant_id) or body.get("p") != str(person_id):
        raise MetaError("Finish the Meta sign-in in the workspace where you started it.")
    return body


def dialog_url(cfg: MetaConfig, *, redirect_uri: str, state: str, switch: bool = False) -> str:
    """Meta's sign-in. ``switch`` asks Facebook to sign in again, so a person signed in to
    another Facebook account can choose the one that runs the Page (bug reports #7, #8)."""
    params = {
        "client_id": cfg.app_id,
        "redirect_uri": redirect_uri,
        "state": state,
        "config_id": cfg.login_config_id,
        "response_type": "code",
        "override_default_response_type": "true",
    }
    if switch:
        params["auth_type"] = "reauthenticate"
    query = urlencode(params)
    return f"{DIALOG}/{cfg.graph_version}/dialog/oauth?{query}"


# ----- Webhook -------------------------------------------------------------------------


def signature_ok(app_secret: str, body: bytes, header: str | None) -> bool:
    if not header or not header.startswith("sha256="):
        return False
    expected = hmac.new(app_secret.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header.removeprefix("sha256="))


@dataclass(frozen=True, slots=True)
class LeadEvent:
    leadgen_id: str
    page_id: str
    form_id: str | None
    ad_id: str | None


def lead_events(payload: Mapping[str, Any]) -> list[LeadEvent]:
    """The new-lead notices in one webhook delivery (Meta batches several)."""
    if payload.get("object") != "page":
        return []
    events: list[LeadEvent] = []
    for entry in payload.get("entry") or []:
        if not isinstance(entry, Mapping):
            continue
        for change in entry.get("changes") or []:
            if not isinstance(change, Mapping) or change.get("field") != "leadgen":
                continue
            value = change.get("value")
            if not isinstance(value, Mapping):
                continue
            leadgen_id = str(value.get("leadgen_id") or "").strip()
            page_id = str(value.get("page_id") or entry.get("id") or "").strip()
            if not leadgen_id or not page_id:
                continue
            form = str(value.get("form_id") or "").strip() or None
            ad = str(value.get("ad_id") or "").strip() or None
            events.append(LeadEvent(leadgen_id, page_id, form, ad))
    return events[:100]


def wants_form(forms: object, form_id: str | None) -> bool:
    """A Page connected for "all" forms takes every lead; otherwise only the chosen forms."""
    if forms in (None, "all"):
        return True
    return isinstance(forms, list) and form_id is not None and form_id in forms


def wants_page_form(config: Mapping[str, Any], form_id: str | None) -> bool:
    return (
        not config.get("wizard_paused")
        and form_id not in (config.get("paused_forms") or ())
        and wants_form(config.get("forms"), form_id)
    )


def lead_record(lead: Mapping[str, Any], *, page_name: str) -> dict[str, Any]:
    """One CRM record: every answer (``field_data``) plus Meta's ids, nothing else."""
    record: dict[str, Any] = {}
    if isinstance(lead.get("field_data"), list):
        record["field_data"] = lead["field_data"][:100]
    record["leadgen_id"] = str(lead.get("id") or "")[:200]
    details = {
        name: lead[name]
        for name in (
            "created_time",
            "form_id",
            "ad_id",
            "ad_name",
            "adset_id",
            "adset_name",
            "campaign_id",
            "campaign_name",
            "platform",
            "is_organic",
        )
        if isinstance(lead.get(name), (str, int, bool)) and str(lead[name]).strip()
    }
    if details:
        record["meta"] = details
    record["lead_source"] = f"Meta · {page_name}"[:120]
    return record


# Meta's Lead Ads Testing Tool, and a form's test lead made through the Graph API, fill
# the answers they make up with "<test lead: dummy data for full_name>" and the like
# (the email comes as test@meta.com). Meta's lead has no test flag of its own: such a
# lead reads as organic, with no platform and no ad, like a real organic lead.
TEST_LEAD_ANSWER: Final[str] = "<test lead:"


def is_test_lead(lead: Mapping[str, Any]) -> bool:
    """Whether Meta's testing tools made this lead: any answer is Meta's dummy data."""
    answers = lead.get("field_data")
    if not isinstance(answers, list):
        return False
    for answer in answers[:100]:
        values = answer.get("values") if isinstance(answer, Mapping) else None
        if isinstance(values, list) and any(
            isinstance(value, str) and value.strip().casefold().startswith(TEST_LEAD_ANSWER)
            for value in values
        ):
            return True
    return False


# ----- Graph API -----------------------------------------------------------------------

# Meta's Leads Access Manager lets a business choose which CRMs may read a Page's
# leads. Once it is in use, an app that isn't on the list gets a permission error that
# talks about lead access; the manager fixes it in Meta, not here.
LEAD_ACCESS_WORDS: Final[tuple[str, ...]] = ("lead access", "leads access", "leads_access")
LEAD_ACCESS_TEXT: Final[str] = (
    "Your business limits which apps can read this Page's leads (Meta's Leads Access "
    "Manager). Allow Sales Xray there, then press Check now."
)


def graph_error(error: Mapping[str, Any], status: int) -> MetaError:
    """A Graph error as a plain message, with what the manager can do about it."""
    raw, sub = error.get("code"), error.get("error_subcode")
    code = raw if isinstance(raw, int) and not isinstance(raw, bool) else None
    subcode = sub if isinstance(sub, int) and not isinstance(sub, bool) else None
    said = " ".join(str(error.get("error_user_msg") or error.get("message") or "").split())
    facts: dict[str, Any] = {"detail": said[:300] or None, "subcode": subcode}
    message = said.casefold()
    if code in (190, 102):
        return MetaError(
            "Meta ended this connection. Connect the Page again.", "token", code, **facts
        )
    if any(words in message for words in LEAD_ACCESS_WORDS):
        return MetaError(LEAD_ACCESS_TEXT, "lead_access", code, **facts)
    if code in (10, 200, 3, 294) or status == 403:
        return MetaError(
            "Meta didn't give permission for this. Continue with Meta again and allow "
            "the Page and its leads.",
            "permission",
            code,
            **facts,
        )
    return MetaError(
        "Meta refused the request. Try again, or connect the Page again.", code=code, **facts
    )


ATTRIBUTION: Final[tuple[str, ...]] = (
    "ad_name",
    "adset_id",
    "adset_name",
    "campaign_id",
    "campaign_name",
)


async def enrich_leads(
    graph: Any,
    leads: Iterable[dict[str, Any]],
    ads_token: str | None,
    *,
    ad_ids: Mapping[str, str] | None = None,
) -> None:
    """Fill a lead's campaign, ad set and ad where Meta's lead answer left them out.

    The webhook names the ad (``ad_ids``: lead id to ad id), and Graph's lead may name it
    without its ad set and campaign. The ad's lineage is then read once per ad with the
    organisation's ads_read token. Never raises: a lead without them is filed as it is.
    An organic lead has no ad and is left alone."""
    if not ads_token:
        return
    known: dict[str, dict[str, str]] = {}
    for lead in leads:
        ad_id = str(lead.get("ad_id") or (ad_ids or {}).get(str(lead.get("id"))) or "").strip()
        if not ad_id or all(lead.get(name) for name in ATTRIBUTION):
            continue
        if ad_id not in known:
            try:
                known[ad_id] = await graph.ad_lineage(ad_id, ads_token)
            except MetaError:
                known[ad_id] = {}
        lead["ad_id"] = ad_id
        for name, value in known[ad_id].items():
            lead.setdefault(name, value)


class Graph:
    """The few Graph calls the connector needs. Errors become plain MetaError messages."""

    def __init__(
        self, cfg: MetaConfig, client: httpx.AsyncClient | None = None, *, timeout: float = 20
    ) -> None:
        self.cfg = cfg
        self._client = client
        self.timeout = timeout

    async def _call(self, method: str, path: str, **params: Any) -> dict[str, Any]:
        url = f"{self.cfg.graph}/{path.lstrip('/')}"
        client = self._client or httpx.AsyncClient(timeout=self.timeout)
        try:
            response = await client.request(
                method,
                url,
                params=params if method == "GET" else None,
                data=params if method != "GET" else None,
            )
        except httpx.HTTPError:
            raise MetaError("Meta didn't answer. Try again in a minute.") from None
        finally:
            if self._client is None:
                await client.aclose()
        try:
            body = response.json()
        except ValueError:
            body = {}
        if response.status_code >= 400 or (isinstance(body, dict) and "error" in body):
            error = body.get("error", {}) if isinstance(body, dict) else {}
            raise graph_error(error if isinstance(error, dict) else {}, response.status_code)
        return body if isinstance(body, dict) else {}

    async def _page(
        self, path: str, *, limit: int, after: str | None = None, **params: Any
    ) -> tuple[list[dict[str, Any]], str | None]:
        """One page of a Graph list: its rows, and the cursor for the next page (or None)."""
        body = await self._call(
            "GET", path, limit=limit, **params, **({"after": after} if after else {})
        )
        rows = [dict(row) for row in body.get("data") or [] if isinstance(row, Mapping)]
        paging = body.get("paging")
        paging = paging if isinstance(paging, Mapping) else {}
        cursors = paging.get("cursors")
        cursors = cursors if isinstance(cursors, Mapping) else {}
        more = paging.get("next") and rows and cursors.get("after")
        return rows, str(cursors["after"]) if more else None

    async def _pages(
        self, path: str, *, limit: int, **params: Any
    ) -> AsyncIterator[list[dict[str, Any]]]:
        """A whole Graph list, page by page, at most ``limit`` rows."""
        after: str | None = None
        seen = 0
        while seen < limit:
            rows, after = await self._page(
                path, limit=min(PAGE_SIZE, limit - seen), after=after, **params
            )
            seen += len(rows)
            yield rows
            if after is None:
                return

    async def user_token(self, *, code: str, redirect_uri: str) -> UserToken:
        """The sign-in's token, made long-lived where Meta allows it. A business
        integration (system user) token from Login for Business never expires."""
        short = await self._call(
            "GET",
            "oauth/access_token",
            client_id=self.cfg.app_id,
            client_secret=self.cfg.app_secret,
            redirect_uri=redirect_uri,
            code=code,
        )
        token = str(short.get("access_token") or "")
        if not token:
            raise MetaError("Meta didn't finish the sign-in. Start again.")
        try:
            long = await self._call(
                "GET",
                "oauth/access_token",
                grant_type="fb_exchange_token",
                client_id=self.cfg.app_id,
                client_secret=self.cfg.app_secret,
                fb_exchange_token=token,
            )
        except MetaError:
            long = {}  # a token that can't be exchanged is already long-lived
        chosen = long if long.get("access_token") else short
        expires = chosen.get("expires_in")
        return UserToken(
            token=str(chosen.get("access_token") or token),
            expires_at=int(time.time()) + expires
            if isinstance(expires, int) and not isinstance(expires, bool) and expires > 0
            else None,
        )

    async def ad_accounts(self, user_token: str) -> list[dict[str, str]]:
        """The ad accounts the person shared with Sales Xray (id ``act_…``, name)."""
        out: list[dict[str, str]] = []
        async for rows in self._pages(
            "me/adaccounts", limit=MAX_AD_ACCOUNTS, fields="id,name", access_token=user_token
        ):
            out.extend(
                {"id": str(row["id"]), "name": str(row.get("name") or row["id"])[:120]}
                for row in rows
                if str(row.get("id") or "").startswith("act_")
            )
        return out

    async def datasets(self, user_token: str) -> list[dict[str, str]]:
        """The Meta datasets (pixels) of the shared ad accounts and businesses. An
        account or business Meta won't show is left out, not an error."""
        found: dict[str, dict[str, str]] = {}
        sources = [f"{account['id']}/adspixels" for account in await self.ad_accounts(user_token)]
        try:
            async for rows in self._pages(
                "me/businesses", limit=MAX_AD_ACCOUNTS, fields="id", access_token=user_token
            ):
                sources.extend(f"{row['id']}/owned_pixels" for row in rows if row.get("id"))
        except MetaError as error:
            if error.kind == "token":
                raise
        for path in sources[: MAX_AD_ACCOUNTS * 2]:
            try:
                async for rows in self._pages(
                    path, limit=MAX_AD_ACCOUNTS, fields="id,name", access_token=user_token
                ):
                    for row in rows:
                        if row.get("id"):
                            found.setdefault(
                                str(row["id"]),
                                {
                                    "id": str(row["id"]),
                                    "name": str(row.get("name") or row["id"])[:120],
                                },
                            )
            except MetaError as error:
                if error.kind == "token":
                    raise
        return sorted(found.values(), key=lambda item: item["name"].casefold())

    async def create_dataset(
        self, user_token: str, *, ad_account_id: str, name: str
    ) -> dict[str, str]:
        """A new dataset in the ad account, for the CRM's lead stages."""
        try:
            body = await self._call(
                "POST", f"{ad_account_id}/adspixels", name=name, access_token=user_token
            )
        except MetaError as error:
            if error.code in (6200, 6202):
                raise MetaError(
                    "That ad account already has a dataset Meta won't add to. Pick it from "
                    "the list instead.",
                    code=error.code,
                ) from None
            raise
        if not body.get("id"):
            raise MetaError("Meta didn't make the dataset. Try again.")
        return {"id": str(body["id"]), "name": name}

    @staticmethod
    def page_picture(picture: object) -> str | None:
        data = picture.get("data") if isinstance(picture, Mapping) else None
        if not isinstance(data, Mapping) or data.get("is_silhouette"):
            return None
        value = data.get("url")
        if not isinstance(value, str):
            return None
        try:
            url = urlsplit(value)
        except ValueError:
            return None
        if (
            url.scheme != "https"
            or not url.hostname
            or not url.hostname.endswith((".fbcdn.net", ".fbsbx.com", ".facebook.com"))
            or url.username is not None
            or "access_token" in parse_qs(url.query, keep_blank_values=True)
        ):
            return None
        return value

    async def pages(self, user_token: str) -> list[dict[str, str]]:
        out = []
        async for rows in self._pages(
            "me/accounts",
            limit=MAX_PAGES,
            fields="id,name,access_token,picture.width(80).height(80){url,is_silhouette}",
            access_token=user_token,
        ):
            for row in rows:
                if row.get("id") and row.get("access_token"):
                    photo = self.page_picture(row.get("picture"))
                    out.append(
                        {
                            "id": str(row["id"]),
                            "name": str(row.get("name") or row["id"])[:100],
                            "token": str(row["access_token"]),
                            **({"picture": photo} if photo else {}),
                        }
                    )
        return out[:MAX_PAGES]

    async def token_permissions(self, user_token: str) -> dict[str, Any]:
        body = await self._call(
            "GET",
            "debug_token",
            input_token=user_token,
            access_token=f"{self.cfg.app_id}|{self.cfg.app_secret}",
        )
        data = body.get("data")
        return data if isinstance(data, dict) else {}

    async def forms(self, page_id: str, page_token: str) -> list[dict[str, Any]]:
        """Every Instant Form on the Page, archived ones too (their leads stay readable),
        with how many leads Meta holds for each (``leads``)."""
        out: list[dict[str, Any]] = []
        async for rows in self._pages(
            f"{page_id}/leadgen_forms",
            limit=MAX_FORMS,
            fields="id,name,status,leads_count,created_time,questions{key,label,type}",
            filtering=FORM_STATUSES,
            access_token=page_token,
        ):
            out.extend(
                {
                    "id": str(row["id"]),
                    "name": str(row.get("name") or row["id"])[:120],
                    "status": str(row.get("status") or "")[:20],
                    "leads": _count(row.get("leads_count")),
                    **(
                        {"created_time": row["created_time"][:40]}
                        if isinstance(row.get("created_time"), str)
                        else {}
                    ),
                    **(
                        {
                            "questions": [
                                {
                                    "key": str(question.get("key") or "")[:160],
                                    "label": str(question.get("label") or "")[:500],
                                    "type": str(question.get("type") or "")[:80],
                                }
                                for question in row["questions"][:100]
                                if isinstance(question, dict)
                            ]
                        }
                        if isinstance(row.get("questions"), list)
                        else {}
                    ),
                }
                for row in rows
                if row.get("id")
            )
        return out[:MAX_FORMS]

    async def me(self, user_token: str) -> dict[str, str]:
        """Who signed in: their Facebook id, name and small photo; {} when Meta won't say.
        The Pages they shared show it, so a team sees which account runs which Page."""
        try:
            body = await self._call(
                "GET",
                "me",
                fields="id,name,picture.width(80).height(80){url}",
                access_token=user_token,
            )
        except MetaError:
            return {}
        picture = body.get("picture")
        data = picture.get("data") if isinstance(picture, Mapping) else None
        url = data.get("url") if isinstance(data, Mapping) else None
        return {
            key: value
            for key, value in (
                ("id", str(body.get("id") or "")[:40]),
                ("name", str(body.get("name") or "")[:100]),
                (
                    "picture",
                    str(url)[:1000] if isinstance(url, str) and url.startswith("https://") else "",
                ),
            )
            if value
        }

    async def require_lead_access(self, page_id: str, page_token: str) -> None:
        """Refuse in plain words when the Page's business uses Meta's Leads Access Manager
        and hasn't allowed this app. When Meta doesn't say, carry on: reading the leads
        will tell."""
        try:
            body = await self._call(
                "GET",
                page_id,
                fields=f"has_lead_access.app_id({self.cfg.app_id})",
                access_token=page_token,
            )
        except MetaError as error:
            if error.kind in ("token", "lead_access"):
                raise
            return
        access = body.get("has_lead_access")
        if (
            isinstance(access, Mapping)
            and access.get("enabled_lead_access_manager") is True
            and access.get("can_access_lead") is False
        ):
            raise MetaError(LEAD_ACCESS_TEXT, "lead_access")

    async def subscribe(self, page_id: str, page_token: str) -> None:
        body = await self._call(
            "POST",
            f"{page_id}/subscribed_apps",
            subscribed_fields="leadgen",
            access_token=page_token,
        )
        if body.get("success") is not True:
            raise MetaError("Meta didn't switch on leads for this Page. Try again.")

    async def lead_subscribed(self, page_id: str, page_token: str) -> bool:
        """Meta still sends this Page's new leads to this app (its webhook)."""
        body = await self._call("GET", f"{page_id}/subscribed_apps", access_token=page_token)
        for row in body.get("data") or []:
            if isinstance(row, Mapping) and str(row.get("id") or "") == self.cfg.app_id:
                fields = row.get("subscribed_fields")
                return isinstance(fields, list) and "leadgen" in fields
        return False

    async def unsubscribe(self, page_id: str, page_token: str) -> None:
        await self._call("DELETE", f"{page_id}/subscribed_apps", access_token=page_token)

    async def revoke(self, user_token: str) -> None:
        """Take back everything the person allowed Sales Xray at Meta (owner bug report
        111, 20 Nov 2026): their sign-in and every Page token made from it stop working."""
        await self._call("DELETE", "me/permissions", access_token=user_token)

    async def test_leads(self, form_id: str, page_token: str) -> list[str]:
        """The form's test leads (Meta keeps one at a time)."""
        old = await self._call("GET", f"{form_id}/test_leads", access_token=page_token)
        return [
            str(row["id"])
            for row in old.get("data") or []
            if isinstance(row, Mapping) and row.get("id")
        ]

    async def delete_lead(self, lead_id: str, page_token: str) -> None:
        await self._call("DELETE", lead_id, access_token=page_token)

    async def create_test_lead(self, form_id: str, page_token: str) -> str:
        """Meta's test lead on this form (Settings → Connected apps); its leadgen webhook
        brings it in. The form's earlier test lead must be deleted first."""
        made = await self._call("POST", f"{form_id}/test_leads", access_token=page_token)
        lead_id = str(made.get("id") or "")
        if not lead_id:
            raise MetaError("Meta didn't make the test lead. Try again.")
        return lead_id

    async def lead(self, leadgen_id: str, page_token: str) -> dict[str, Any]:
        return await self._call("GET", leadgen_id, fields=LEAD_FIELDS, access_token=page_token)

    async def ad_lineage(self, ad_id: str, token: str) -> dict[str, str]:
        """An ad's own name, its ad set and its campaign (ids and names), read with the
        organisation's ads_read connection. Empty when Meta won't say."""
        body = await self._call(
            "GET",
            ad_id,
            fields="name,adset{id,name},campaign{id,name}",
            access_token=token,
        )
        adset: Mapping[str, Any] = _mapping(body.get("adset"))
        campaign: Mapping[str, Any] = _mapping(body.get("campaign"))
        found = {
            "ad_name": body.get("name"),
            "adset_id": adset.get("id"),
            "adset_name": adset.get("name"),
            "campaign_id": campaign.get("id"),
            "campaign_name": campaign.get("name"),
        }
        return {key: str(value) for key, value in found.items() if value}

    async def leads_page(
        self, form_id: str, page_token: str, *, since: int, after: str | None = None
    ) -> tuple[list[dict[str, Any]], str | None]:
        """One page (up to 100) of a form's leads since ``since``, and the next cursor."""
        return await self._page(
            f"{form_id}/leads",
            limit=PAGE_SIZE,
            after=after,
            fields=LEAD_FIELDS,
            filtering=_since(since),
            access_token=page_token,
        )

    async def recent_leads(
        self, form_ids: Iterable[str], page_token: str, *, since: int, limit: int = PULL_MAX
    ) -> list[dict[str, Any]]:
        """Every form's leads since ``since``, page by page, at most ``limit`` in all."""
        out: list[dict[str, Any]] = []
        for form_id in form_ids:
            async for rows in self._pages(
                f"{form_id}/leads",
                limit=limit - len(out),
                fields=LEAD_FIELDS,
                filtering=_since(since),
                access_token=page_token,
            ):
                out.extend(rows)
            if len(out) >= limit:
                break
        return out[:limit]

    async def lead_times(
        self, form_ids: Iterable[str], page_token: str, *, since: int, limit: int = COUNT_MAX
    ) -> list[int]:
        """When each of the forms' leads since ``since`` was sent (epoch seconds), at most
        ``limit``: only the time is read, never a person's answers (for "how many")."""
        out: list[int] = []
        for form_id in form_ids:
            async for rows in self._pages(
                f"{form_id}/leads",
                limit=limit - len(out),
                fields="created_time",
                filtering=_since(since),
                access_token=page_token,
            ):
                for row in rows:
                    sent = _epoch(row.get("created_time"))
                    if sent is not None:
                        out.append(sent)
            if len(out) >= limit:
                break
        return out[:limit]


def _mapping(value: object) -> Mapping[str, Any]:
    return value if isinstance(value, Mapping) else {}


def _epoch(value: object) -> int | None:
    """Meta's created_time (2026-09-01T10:00:00+0000) as epoch seconds."""
    if not isinstance(value, str):
        return None
    try:
        return int(datetime.strptime(value, "%Y-%m-%dT%H:%M:%S%z").timestamp())
    except ValueError:
        return None


# Every form, whatever its state: Meta lists only some by default on some Pages.
FORM_STATUSES: Final[str] = json.dumps(
    [{"field": "status", "operator": "IN", "value": ["ACTIVE", "ARCHIVED", "DELETED", "DRAFT"]}]
)


def _count(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.isdigit():
        return int(value)
    return None


def _since(since: int) -> str:
    return json.dumps([{"field": "time_created", "operator": "GREATER_THAN", "value": since}])
