"""A made-up Plivo for the tests: accounts, papers, numbers, calls and recordings in
memory, answering as Plivo's documentation says (read 25 Dec 2026). Nothing leaves here."""

from __future__ import annotations

import base64
import json
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs

import httpx

from ac_platform.lead_desk.telephony.plivo import signature

MAIN = "MAFICTIONAL00000001"
MAIN_TOKEN = "main-token"  # noqa: S105 - fictional
OWN = "MAFICTIONAL00000002"
OWN_TOKEN = "own-token"  # noqa: S105 - fictional
AUDIO = b"ID3 two sides, made up"


class MadeUpPlivo:
    def __init__(self) -> None:
        self.tokens = {MAIN: MAIN_TOKEN, OWN: OWN_TOKEN}
        self.subaccounts: list[dict[str, Any]] = []
        self.papers: list[dict[str, Any]] = []
        self.numbers: list[dict[str, Any]] = []
        self.apps: list[dict[str, Any]] = []
        self.placed: list[dict[str, Any]] = []
        self.live: dict[str, dict[str, Any]] = {}
        self.calls: dict[str, dict[str, Any]] = {}
        self.recordings: list[dict[str, Any]] = []
        self.recordings_open = False
        self.media_redirect: str | None = None
        self.lose_rent_answer = False
        self.asked: list[tuple[str, str]] = []
        self.media_auth: list[str | None] = []

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(self))

    # ----- what a call looks like once it ended --------------------------------------------

    def ended(
        self,
        account: str,
        sid: str,
        *,
        first: int,
        second: int | None,
        number: str = "912200000001",
        inbound: bool = False,
        cause: int = 4000,
        recording: bool = True,
        parent: bool = True,
        days_ago: int = 0,
    ) -> None:
        end = datetime.now(UTC) - timedelta(days=days_ago, minutes=10)
        began = end - timedelta(minutes=5)

        def details(uuid: str, seconds: int, **more: Any) -> dict[str, Any]:
            return {
                "owner": account,
                "call_uuid": uuid,
                "answer_time": f"{began + timedelta(seconds=5):%Y-%m-%d %H:%M:%S}+00:00"
                if seconds
                else None,
                "initiation_time": f"{began:%Y-%m-%d %H:%M:%S}+00:00",
                "end_time": f"{end:%Y-%m-%d %H:%M:%S}+00:00",
                "bill_duration": seconds,
                "billed_duration": -(-seconds // 60) * 60,
                "hangup_cause_code": cause if not seconds else 4000,
                "hangup_source": "Caller",
                "total_amount": "0.76",
                **more,
            }

        self.live.pop(sid, None)
        numbers = {"to_number": number} if inbound else {"from_number": number}
        self.calls[sid] = details(
            sid, first, call_direction="inbound" if inbound else "outbound", **numbers
        )
        if second is not None:
            self.calls[f"{sid}-b"] = details(
                f"{sid}-b",
                second,
                call_direction="outbound",
                from_number=number,
                parent_call_uuid=sid if parent else None,
            )
        if recording and second:
            self.recordings.insert(
                0,
                {
                    "owner": account,
                    "call_uuid": sid,
                    "recording_id": f"rec-{sid}",
                    "add_time": f"{end:%Y-%m-%d %H:%M:%S}",
                },
            )

    def sign(self, account: str, url: str, form: dict[str, str], nonce: str = "n-1") -> Any:
        return {
            "X-Plivo-Signature-V3": signature(
                self.tokens[account], url, {k: [v] for k, v in form.items()}, nonce
            ),
            "X-Plivo-Signature-V3-Nonce": nonce,
        }

    # ----- its API ---------------------------------------------------------------------------

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        self.asked.append((request.method, path))
        given = request.headers.get("authorization")
        if request.url.host != "api.plivo.com":
            return self._media(request, given)
        account = path.split("/")[3]
        wanted = f"{account}:{self.tokens.get(account)}".encode()
        if given != f"Basic {base64.b64encode(wanted).decode()}":
            return httpx.Response(401, json={"error": "authentication failed"})
        rest = path.split(f"/v1/Account/{account}", 1)[1]
        query = {k: v[0] for k, v in parse_qs(request.url.query.decode()).items()}
        return self._api(request, account, rest, query)

    def _media(self, request: httpx.Request, given: str | None) -> httpx.Response:
        self.media_auth.append(given)
        if request.url.host.endswith(".amazonaws.com"):
            return httpx.Response(
                200, content=AUDIO, headers={"content-type": "binary/octet-stream"}
            )
        if given is None and not self.recordings_open:
            return httpx.Response(401)
        if self.media_redirect is not None:
            return httpx.Response(302, headers={"location": self.media_redirect})
        return httpx.Response(200, content=AUDIO, headers={"content-type": "audio/mpeg"})

    def _api(
        self, request: httpx.Request, account: str, rest: str, query: dict[str, str]
    ) -> httpx.Response:
        post = request.method == "POST"
        kind = request.headers.get("content-type", "")
        body = json.loads(request.content) if post and kind.startswith("application/json") else {}
        parts = [part for part in rest.split("/") if part]
        if parts[0] == "Subaccount":
            if post:
                number = len(self.subaccounts) + 1
                row = {
                    "auth_id": f"SAFICTIONAL0000000{number}",
                    "auth_token": f"sub-token-{number}",
                    "name": body["name"],
                    "enabled": body["enabled"],
                }
                self.subaccounts.append(row)
                self.tokens[row["auth_id"]] = row["auth_token"]
                return httpx.Response(201, json={"message": "created", **row})
            if len(parts) == 2:
                for row in self.subaccounts:
                    if row["auth_id"] == parts[1]:
                        return httpx.Response(200, json=row)
                return httpx.Response(404, json={"error": "not found"})
            start = int(query.get("offset", 0))
            return httpx.Response(200, json={"objects": self.subaccounts[start : start + 20]})
        if parts[0] == "Call":
            if post:
                sid = f"call-{len(self.placed) + 1}"
                self.placed.append({"account": account, **body})
                self.live[sid] = {"owner": account, "call_status": "ringing", "call_uuid": sid}
                return httpx.Response(201, json={"message": "call fired", "request_uuid": sid})
            if len(parts) == 2:
                store = self.live if query.get("status") == "live" else self.calls
                row = store.get(parts[1])
                if row is None or row["owner"] != account:
                    return httpx.Response(404, json={"error": "not found"})
                return httpx.Response(200, json=row)
            rows = [
                row
                for row in self.calls.values()
                if row["owner"] == account
                and str(row.get("from_number", "")).lstrip("+") == query.get("from_number")
            ]
            return httpx.Response(200, json={"objects": rows})
        if parts[0] == "Recording":
            mine = [row for row in self.recordings if row["owner"] == account]
            if request.method == "DELETE":
                keep = [row for row in mine if row["recording_id"] != parts[1]]
                if len(keep) == len(mine):
                    return httpx.Response(404, json={"error": "not found"})
                self.recordings = [
                    row for row in self.recordings if row["recording_id"] != parts[1]
                ]
                return httpx.Response(204)
            wanted = query.get("call_uuid")
            # No time asked for: only the last seven days, as Plivo's page says.
            week = f"{datetime.now(UTC) - timedelta(days=7):%Y-%m-%d %H:%M:%S}"
            since = query.get("add_time__gte") or week
            until = query.get("add_time__lte") or "9999"
            rows = [
                row
                for row in mine
                if wanted in (None, row["call_uuid"]) and since <= row["add_time"] <= until
            ]
            return httpx.Response(200, json={"objects": rows[: int(query.get("limit", 20))]})
        if parts[0] == "Application":
            row = {"app_id": f"app-{len(self.apps) + 1}", "account": account, **body}
            self.apps.append(row)
            return httpx.Response(201, json={"message": "created", "app_id": row["app_id"]})
        if parts[0] == "Number":
            if post:
                for row in self.numbers:
                    if row["number"] == parts[1]:
                        row["app_id"] = body["app_id"]
                        return httpx.Response(202, json={"message": "changed"})
                return httpx.Response(404, json={"error": "not found"})
            sub = query.get("subaccount")
            rows = [
                row
                for row in self.numbers
                if row["account"] == account and row.get("subaccount") == sub
            ]
            return httpx.Response(200, json={"objects": rows})
        assert parts[0] == "PhoneNumber", rest
        if len(parts) == 1:
            free = [{"number": f"91220000000{n}"} for n in range(1, 4)]
            taken = {row["number"] for row in self.numbers}
            return httpx.Response(
                200, json={"objects": [row for row in free if row["number"] not in taken]}
            )
        if parts[1] != "Compliance":
            self.numbers.append(
                {
                    "number": parts[1],
                    "account": account,
                    "subaccount": body.get("subaccount"),
                    "papers": body.get("compliance_application_id"),
                }
            )
            if self.lose_rent_answer:
                self.lose_rent_answer = False
                raise httpx.ReadTimeout("made up", request=request)
            return httpx.Response(201, json={"message": "created", "status": "fulfilled"})
        return self._papers(request, parts, query)

    def _papers(
        self, request: httpx.Request, parts: list[str], query: dict[str, str]
    ) -> httpx.Response:
        if request.method == "POST":
            text = request.content.decode("latin-1")
            data = json.loads(text.split('name="data"\r\n\r\n', 1)[1].split("\r\n--", 1)[0])
            row = {
                "compliance_id": f"paper-{len(self.papers) + 1}",
                "status": "submitted",
                "alias": data["alias"],
                "subaccount": data["subaccount"],
                "data": data,
                "raw": request.content,
            }
            self.papers.append(row)
            return httpx.Response(201, json={"compliance_id": row["compliance_id"]})
        if parts[2:] == ["Requirements"]:
            return httpx.Response(
                200,
                json={
                    "document_types": [
                        {
                            "document_type_id": "type-certificate",
                            "name": "Registration Certificate",
                            "required_fields": [{"field_name": "business_name", "required": True}],
                        },
                        {
                            "document_type_id": "type-gst",
                            "name": "GST Certificate",
                            "required_fields": [],
                        },
                    ]
                },
            )

        def shown(row: dict[str, Any]) -> dict[str, Any]:
            return {k: v for k, v in row.items() if k not in {"data", "raw"}}

        if len(parts) == 3:
            for row in self.papers:
                if row["compliance_id"] == parts[2]:
                    return httpx.Response(200, json={"compliance": shown(row)})
            return httpx.Response(404, json={"error": "not found"})
        return httpx.Response(
            200,
            json={
                "compliances": [
                    shown(row)
                    for row in self.papers
                    if row["alias"] == query.get("alias")
                    and row["subaccount"] == query.get("subaccount")
                ]
            },
        )
