"""Ask Dipak's lesson videos behind one server switch, OFF until approved, on PostgreSQL (owner,
19 Nov 2026 23:36 IST: "the videos are not approved for Ask Dipak, so make sure they won't go
live on the app in the next update"; v1.88 showed them with no switch and was rolled back).

With no data step the app is sent no video. The admin CLI (scripts/data-changes/admin.py
``ask-dipak videos on|off``, ``add-video``, ``remove-video``) changes it as an owner-approved
data change: a dry run rolls back, an apply appends Dipak's lessons again with the videos and
one audit event, the same command replays. A video added while the switch is off is not sent;
switching off sends none again. A new import of Dipak's docs keeps the videos. The lessons and
their version never change. Disposable loopback PostgreSQL; fictional people and addresses.
"""

from __future__ import annotations

import asyncio
import copy
import importlib.util
import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from pydantic import AnyHttpUrl, SecretStr
from sqlalchemy import func, select, update

from ac_platform.ask_dipak import catalogue, library, r2_media, videos
from ac_platform.ask_dipak.chat_http import install_ask_dipak_chat_http
from ac_platform.ask_dipak.coaching_http import install_ask_dipak_coaching_http
from ac_platform.ask_dipak.models import SalesXrayAskDipakLibraryVersion
from ac_platform.audit.models import AuditEvent
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup

ROOT = Path(__file__).resolve().parents[2]
CLIP_FIXTURE = ROOT / "tests/fixtures/ask_dipak_answer_clips.json"
BASE = "/v1/sales-xray/ask-dipak"
NOW = datetime(2026, 11, 20, 6, 0, tzinfo=UTC)
PB03_MEDIA = {
    "src": "/dev-media/ask-dipak/lessons/pb03-lesson.mp4",
    "poster": "/dev-media/ask-dipak/lessons/pb03-lesson-poster.jpg",
    "seconds": 61,
}
PB03 = {**PB03_MEDIA, "video_source": "ai_character", "approval_state": "approved"}
AI_PREVIEW = {
    "placeholder": True,
    "video_source": "ai_character",
    "voice": "clone",
    "approval_state": "pending",
    "not_reviewed_by_dipak": True,
}


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def _admin() -> Any:
    spec = importlib.util.spec_from_file_location(
        "admin_cli_videos", ROOT / "scripts/data-changes/admin.py"
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_a_video_is_checked_before_it_is_kept() -> None:
    assert videos.check_video("PB03", PB03["src"], PB03["poster"], 61) == {
        **PB03,
        "approval_state": "pending",
    }
    for bad in (
        ("ZZ99", PB03["src"], PB03["poster"], 61),
        ("PB03", "//evil.test/x.mp4", PB03["poster"], 61),
        ("PB03", "http://plain.test/x.mp4", PB03["poster"], 61),
        ("PB03", "/a/../x.mp4", PB03["poster"], 61),
        ("PB03", PB03["src"], "/x.gif", 61),
        ("PB03", PB03["src"], PB03["poster"], 0),
        ("PB03", PB03["src"], PB03["poster"], True),
    ):
        with pytest.raises(videos.VideoError):
            videos.check_video(*bad)
    # Anything unreadable in a stored row is OFF.
    assert videos.state_of(None) == {"enabled": False, "videos": {}}
    assert videos.state_of(
        {library.VIDEOS: {"enabled": "yes", "videos": {"PB03": PB03_MEDIA}}}
    ) == {
        "enabled": False,
        "videos": {"PB03": {**PB03, "approval_state": "pending"}},
    }
    assert videos.state_of({library.VIDEOS: {"enabled": True, "videos": {"PB03": 1}}}) == {
        "enabled": True,
        "videos": {},
    }


def test_videos_stay_off_until_switched_on_and_each_is_added_by_the_cli(
    postgres_harness: Any, tmp_path: Path
) -> None:
    tool = _admin()

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        operator = setup.state.person_id
        async with setup.sessions() as db, db.begin():
            await db.execute(
                update(Person).where(Person.id == operator).values(email_verified_at=NOW)
            )
        settings = setup.settings.model_copy(
            update={
                "operations_tenant_id": setup.state.tenant_id,
                "public_learner_tenant_id": uuid4(),
            }
        )

        async def cli(*argv: str, apply: bool = False, write: bool = True) -> Any:
            given = [*argv, "--environment", "development"]
            if write:
                given += [
                    "--actor-person-id",
                    str(operator),
                    "--approver",
                    "owner-chat-20261119",
                    "--issue",
                    "orch:askdipak-videos-off-20261120",
                ]
            if apply:
                given.append("--apply")
            return await tool.execute(setup.sessions, settings, tool.parse(given))

        async def rows() -> int:
            async with setup.sessions() as db:
                return int(
                    await db.scalar(
                        select(func.count()).select_from(SalesXrayAskDipakLibraryVersion)
                    )
                    or 0
                )

        async def audits() -> int:
            async with setup.sessions() as db:
                return int(
                    await db.scalar(
                        select(func.count())
                        .select_from(AuditEvent)
                        .where(AuditEvent.action == tool.ACTION)
                    )
                    or 0
                )

        add = ("ask-dipak", "add-video", "--lesson", "PB03", "--src", PB03["src"])
        add += ("--poster", PB03["poster"], "--seconds", "61")
        try:
            install_ask_dipak_coaching_http(
                setup.app, RouteContext(setup.settings, setup.require_actor, setup.sessions)
            )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as http:
                http.cookies.set(setup.settings.session_cookie_name, setup.token)

                async def sent() -> dict[str, Any]:
                    answer = await http.get(f"{BASE}/videos")
                    assert answer.status_code == 200
                    assert answer.headers["cache-control"] == "private, no-store"
                    return cast(dict[str, Any], answer.json()["videos"])

                # No data step (a new staging or production): no video, and the switch reads off.
                assert await sent() == {}
                read = await cli("ask-dipak", "videos", write=False)
                assert read["mode"] == "read"
                assert read["lesson_videos"] == {"enabled": False, "videos": {}}
                version = (await http.get(f"{BASE}/lessons/PB03")).json()["version"]

                # A dry run of adding PB03's video rolls back: no row, no audit.
                approve = ("--approval-state", "approved")
                dry = await cli(*add, *approve)
                assert dry["mode"] == "dry_run" and dry["rolled_back"] is True
                assert dry["after"]["videos"] == {"PB03": PB03}
                assert (await rows(), await audits()) == (0, 0)

                # Applied while the switch is off: kept, audited, still not sent.
                done = await cli(*add, *approve, apply=True)
                assert done["status"] == "applied" and done["audit"] == "written"
                assert (await rows(), await audits()) == (1, 1)
                assert await sent() == {}
                again = await cli(*add, *approve, apply=True)
                assert again["status"] == "replayed"
                assert (await rows(), await audits()) == (1, 1)

                # Switched on: the approved video is sent; the lessons and their version stay.
                on = await cli("ask-dipak", "videos", "on", apply=True)
                assert on["status"] == "applied"
                assert on["before"]["enabled"] is False and on["after"]["enabled"] is True
                assert await sent() == {"PB03": PB03}
                assert (await http.get(f"{BASE}/lessons/PB03")).json()["version"] == version

                # A new import of Dipak's docs keeps the switch and the videos.
                edited = copy.deepcopy(dict(catalogue.bundled_lessons()))
                edited["DM02"]["cue"] = "Dipak का नया cue।"
                async with setup.sessions() as db, db.begin():
                    imported = await library.record_import(
                        db,
                        lessons=edited,
                        source={"docs": {}},
                        approved_by="Test Owner",
                        issue="TEST-2",
                        now=datetime.now(UTC),
                        apply=True,
                    )
                assert imported["applied"] is True
                assert await sent() == {"PB03": PB03}

                # Removed, then off: none sent again.
                gone = await cli("ask-dipak", "remove-video", "--lesson", "PB03", apply=True)
                assert gone["after"] == {"enabled": True, "videos": {}}
                assert await sent() == {}
                await cli(*add, "--command-id", str(uuid4()), apply=True)
                assert await sent() == {}
                await cli(*add, *approve, "--command-id", str(uuid4()), apply=True)
                assert await sent() == {"PB03": PB03}
                off = await cli("ask-dipak", "videos", "off", apply=True)
                assert off["after"]["enabled"] is False
                assert await sent() == {}

                # Nothing to do still keeps its receipt; a bad address is refused, nothing kept.
                same = await cli(
                    "ask-dipak", "videos", "off", "--command-id", str(uuid4()), apply=True
                )
                assert same["status"] == "already_set"
                count = await rows()
                with pytest.raises(tool.OrganisationCommandError):
                    await cli(
                        "ask-dipak",
                        "add-video",
                        "--lesson",
                        "PB03",
                        "--src",
                        "//x.test/a.mp4",
                        "--poster",
                        PB03["poster"],
                        "--seconds",
                        "55",
                        apply=True,
                    )
                assert await rows() == count
        finally:
            catalogue.use_lessons(catalogue.bundled_lessons())
            await setup.engine.dispose()

    run(exercise())


def test_answer_clips_follow_the_flag_and_recording_approval(
    postgres_harness: Any, tmp_path: Path
) -> None:
    tool = _admin()
    fixture = json.loads(CLIP_FIXTURE.read_text(encoding="utf-8"))["videos"]["PB03"]
    base = "https://clips.example.test/lesson-media"
    add = (
        "ask-dipak",
        "add-video",
        "--lesson",
        "PB03",
        "--src",
        PB03["src"],
        "--poster",
        PB03["poster"],
        "--seconds",
        "61",
        "--answer-clips-file",
        str(CLIP_FIXTURE),
    )

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        settings = setup.settings
        settings.operations_tenant_id = setup.state.tenant_id
        settings.public_learner_tenant_id = uuid4()
        settings.ask_dipak_answer_clips_media_base_url = base
        async with setup.sessions() as db, db.begin():
            await db.execute(
                update(Person)
                .where(Person.id == setup.state.person_id)
                .values(email_verified_at=NOW)
            )

        async def cli(*argv: str) -> Any:
            args = tool.parse(
                [
                    *argv,
                    "--environment",
                    "development",
                    "--apply",
                    "--actor-person-id",
                    str(setup.state.person_id),
                    "--approver",
                    "test-approval",
                    "--issue",
                    "TEST-CLIPS",
                ]
            )
            return await tool.execute(setup.sessions, settings, args)

        ctx = RouteContext(settings, setup.require_actor, setup.sessions)
        install_ask_dipak_coaching_http(setup.app, ctx)
        install_ask_dipak_chat_http(setup.app, ctx)
        try:
            first, retry = await asyncio.gather(cli(*add), cli(*add))
            applied, replayed = sorted((first, retry), key=lambda attempt: attempt["status"])
            assert applied["status"] == "applied" and replayed["status"] == "replayed"
            receipt = applied["after"]["videos"]["PB03"]
            assert receipt["clip_ids"] == [clip["id"] for clip in fixture["clips"]]
            assert "transcript" not in json.dumps(applied)

            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as http:
                http.cookies.set(settings.session_cookie_name, setup.token)
                thread = f"{BASE}/conversations/{uuid4()}"
                send = {
                    "request_id": str(uuid4()),
                    "text": "प्रतिस्पर्धी की कीमत कम है, ऐसे में क्या कहूँ?",
                    "language": "hi",
                }
                headers = {"origin": ORIGIN}

                async def sent() -> Any:
                    response = await http.get(f"{BASE}/videos")
                    assert response.status_code == 200
                    return response.json()

                async def messages() -> Any:
                    response = await http.get(thread)
                    assert response.status_code == 200
                    return response.json()["messages"]

                assert settings.ask_dipak_answer_clips_enabled is False
                assert await sent() == {"videos": {}}
                await cli("ask-dipak", "videos", "on")
                assert await sent() == {"videos": {}}

                response = await http.post(f"{thread}/messages", json=send, headers=headers)
                assert response.status_code == 200, response.text
                user, answer = response.json()["messages"]
                assert answer["lesson_id"] == "PB03"
                assert "clip" not in user and "clip" not in answer

                settings.ask_dipak_answer_clips_enabled = True
                expected = {
                    **fixture,
                    "src": f"{base}/{fixture['src']}",
                    "poster": f"{base}/{fixture['poster']}",
                }
                expected["clips"] = [
                    {**clip, "poster": f"{base}/{clip['poster']}"} if "poster" in clip else clip
                    for clip in fixture["clips"]
                ]
                assert await sent() == {"videos": {"PB03": expected}}
                user, enabled = await messages()
                assert "clip" not in user
                budget_pick = {
                    "lesson_id": "PB03",
                    "clip_id": "clarify-budget",
                    "start": 0,
                    "end": 5,
                    "transcript": fixture["transcript"][:1],
                }
                assert enabled["clip"] == budget_pick
                assert {key: value for key, value in enabled.items() if key != "clip"} == answer
                first = await http.post(
                    f"{BASE}/conversations/{uuid4()}/messages", json=send, headers=headers
                )
                assert first.status_code == 200
                assert first.json()["messages"][-1]["clip"] == enabled["clip"]
                retry = await http.post(f"{thread}/messages", json=send, headers=headers)
                assert retry.json()["messages"] == [user, enabled]
                save = await http.put(
                    f"{thread}/messages/{answer['id']}/saved", json={"saved": True}, headers=headers
                )
                assert save.json()["messages"][-1] == {**enabled, "saved": True}

                settings.ask_dipak_answer_clips_media_base_url = "/r2-media/"
                assert (await sent())["videos"]["PB03"]["src"] == f"/r2-media/{fixture['src']}"
                assert (await messages())[-1]["clip"] == enabled["clip"]

                for missing_or_invalid_base in (None, "//invalid.test", "http://invalid.test"):
                    settings.ask_dipak_answer_clips_media_base_url = missing_or_invalid_base
                    assert await sent() == {"videos": {}}
                    assert "clip" not in (await messages())[-1]

                settings.ask_dipak_answer_clips_media_base_url = base
                settings.ask_dipak_answer_clips_enabled = False
                assert await sent() == {"videos": {}}
                assert "clip" not in (await messages())[-1]

                settings.ask_dipak_answer_clips_enabled = True
                reviewed = copy.deepcopy(fixture)
                del reviewed["video_source"]
                approved, pending = reviewed["clips"]
                del approved["voice"]
                del approved["video_source"]
                approved["src"] = "synthetic/approved-cut.mp4"
                pending.update(
                    src="synthetic/pending-cut.mp4",
                    voice="clone",
                    video_source="ai_character",
                    approval_state="pending",
                )
                reviewed["clips"].extend(
                    [
                        {
                            **pending,
                            "id": "rejected",
                            "src": "synthetic/rejected-cut.mp4",
                            "video_source": "edit",
                            "approval_state": "rejected",
                        },
                        {
                            **pending,
                            "id": "no-video",
                            "src": "synthetic/no-video.mp4",
                            "video_source": "none",
                            "approval_state": "approved",
                        },
                    ]
                )
                mixed_file = tmp_path / "synthetic-mixed-approval.json"
                mixed_file.write_text(json.dumps({"videos": {"PB03": reviewed}}), encoding="utf-8")
                await cli(*add[:-1], str(mixed_file), "--command-id", str(uuid4()))
                assert await sent() == {
                    "videos": {
                        "PB03": {
                            "seconds": 61,
                            "title": reviewed["title"],
                            "video_source": "ai_character",
                            "transcript": reviewed["transcript"][:1],
                            "clips": [
                                {
                                    **approved,
                                    "video_source": "ai_character",
                                    "voice": "clone",
                                    "src": f"{base}/{approved['src']}",
                                    "poster": f"{base}/{approved['poster']}",
                                }
                            ],
                        }
                    }
                }
                assert (await messages())[-1]["clip"] == budget_pick

                next_step = {
                    "request_id": str(uuid4()),
                    "text": "How do I confirm the next step with a hesitant buyer?",
                    "language": "en",
                }
                pending_thread = f"{BASE}/conversations/{uuid4()}"
                response = await http.post(
                    f"{pending_thread}/messages", json=next_step, headers=headers
                )
                assert response.status_code == 200
                assert "clip" not in response.json()["messages"][-1]

                settings.ask_dipak_answer_clips_allowed_org_ids = frozenset({setup.state.tenant_id})
                allowed = (await sent())["videos"]["PB03"]
                assert "src" not in allowed
                assert [clip["id"] for clip in allowed["clips"]] == ["clarify-budget", "next-step"]
                assert allowed["clips"][1] == {
                    **{
                        key: value
                        for key, value in pending.items()
                        if key not in {"approved_at", "approved_by"}
                    },
                    "src": f"{base}/{pending['src']}",
                    "not_reviewed_by_dipak": True,
                }
                picked = await http.get(pending_thread)
                assert picked.json()["messages"][-1]["clip"] == {
                    "lesson_id": "PB03",
                    "clip_id": "next-step",
                    "start": 10,
                    "end": 15,
                    "transcript": reviewed["transcript"][1:],
                }
                no_match = await http.post(
                    f"{BASE}/conversations/{uuid4()}/messages",
                    json={"request_id": str(uuid4()), "text": "How do I find my invoice?"},
                    headers=headers,
                )
                assert no_match.status_code == 200
                assert "clip" not in no_match.json()["messages"][-1]

                stranger_path = tmp_path / "stranger"
                stranger_path.mkdir()
                stranger = await _setup(postgres_harness, stranger_path)
                other_ctx = RouteContext(settings, stranger.require_actor, stranger.sessions)
                install_ask_dipak_coaching_http(stranger.app, other_ctx)
                install_ask_dipak_chat_http(stranger.app, other_ctx)
                try:
                    async with httpx.AsyncClient(
                        transport=httpx.ASGITransport(app=stranger.app), base_url=ORIGIN
                    ) as other:
                        other.cookies.set(settings.session_cookie_name, stranger.token)
                        catalogue = await other.get(f"{BASE}/videos")
                        assert catalogue.status_code == 200
                        visible = catalogue.json()["videos"]["PB03"]
                        assert [clip["id"] for clip in visible["clips"]] == ["clarify-budget"]
                        assert visible["transcript"] == reviewed["transcript"][:1]
                        assert (await other.get(pending_thread)).status_code == 404
                        reply = await other.post(
                            f"{BASE}/conversations/{uuid4()}/messages",
                            json=next_step,
                            headers=headers,
                        )
                        assert reply.status_code == 200
                        assert "clip" not in reply.json()["messages"][-1]
                finally:
                    await stranger.engine.dispose()

                settings.ask_dipak_answer_clips_enabled = False
                assert await sent() == {"videos": {}}
                assert "clip" not in (await http.get(pending_thread)).json()["messages"][-1]
                settings.ask_dipak_answer_clips_enabled = True

                # A mixed shared recording has no safe full video or shared clip to send.
                approved.pop("src")
                reviewed["video_source"] = "recorded"
                approved.update(voice="own", video_source="recorded")
                mixed_file.write_text(json.dumps({"videos": {"PB03": reviewed}}), encoding="utf-8")
                await cli(*add[:-1], str(mixed_file), "--command-id", str(uuid4()))
                remaining = (await sent())["videos"]["PB03"]
                assert "src" not in remaining
                assert [clip["id"] for clip in remaining["clips"]] == ["next-step"]
                assert "clip" not in (await messages())[-1]

                await cli("ask-dipak", "videos", "off")
                assert await sent() == {"videos": {}}
                assert "clip" not in (await messages())[-1]
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_ob03_is_withdrawn_even_from_existing_catalogue_rows(
    postgres_harness: Any, tmp_path: Path
) -> None:
    fixture = json.loads(CLIP_FIXTURE.read_text(encoding="utf-8"))["videos"]["PB03"]
    # Use synthetic addresses to emulate a historical OB03 row.
    stale = {**PB03, "answer_clips": fixture}
    with pytest.raises(videos.VideoError, match="no approved video take"):
        videos.check_video("OB03", PB03["src"], PB03["poster"], 61, clips=fixture)

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        settings = setup.settings
        settings.ask_dipak_answer_clips_enabled = True
        settings.ask_dipak_answer_clips_media_base_url = "/litmus"
        settings.ask_dipak_answer_clips_allowed_org_ids = frozenset({setup.state.tenant_id})
        ctx = RouteContext(settings, setup.require_actor, setup.sessions)
        install_ask_dipak_coaching_http(setup.app, ctx)
        install_ask_dipak_chat_http(setup.app, ctx)
        lessons = dict(library.bundled().lessons)
        try:
            async with setup.sessions() as db, db.begin():
                db.add(
                    SalesXrayAskDipakLibraryVersion(
                        id=uuid4(),
                        content_sha256=library.content_sha256(lessons),
                        lessons=lessons,
                        source={
                            library.VIDEOS: {
                                "enabled": True,
                                "videos": {"OB03": stale, "PB03": PB03},
                            }
                        },
                        lesson_count=len(lessons),
                        approved_by="synthetic-owner",
                        issue="TEST-WITHDRAWAL",
                        created_at=NOW,
                    )
                )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as http:
                http.cookies.set(settings.session_cookie_name, setup.token)
                for enabled in (True, False):
                    settings.ask_dipak_answer_clips_enabled = enabled
                    response = await http.get(f"{BASE}/videos")
                    assert response.status_code == 200
                    expected = {"PB03": PB03, "OB03": AI_PREVIEW} if enabled else {"PB03": PB03}
                    assert response.json() == {"videos": expected}
                    answer = await http.post(
                        f"{BASE}/conversations/{uuid4()}/messages",
                        json={"request_id": str(uuid4()), "text": "OB03"},
                        headers={"origin": ORIGIN},
                    )
                    assert answer.status_code == 200, answer.text
                    assert answer.json()["messages"][-1]["lesson_id"] == "OB03"
                    assert "clip" not in answer.json()["messages"][-1]
            async with setup.sessions() as db, db.begin():
                edited = copy.deepcopy(lessons)
                edited["PB03"]["cue"] = "Synthetic updated cue"
                await library.record_import(
                    db,
                    lessons=edited,
                    source={},
                    approved_by="synthetic-owner",
                    issue="TEST-WITHDRAWAL",
                    now=datetime.now(UTC),
                    apply=True,
                )
                newest = await db.scalar(
                    select(SalesXrayAskDipakLibraryVersion.source)
                    .order_by(SalesXrayAskDipakLibraryVersion.created_at.desc())
                    .limit(1)
                )
                assert newest[library.VIDEOS]["videos"] == {"PB03": PB03}
        finally:
            catalogue.use_lessons(catalogue.bundled_lessons())
            await setup.engine.dispose()

    run(exercise())


def test_private_media_uses_the_active_workspace_and_current_catalogue(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    approved = json.loads(CLIP_FIXTURE.read_text(encoding="utf-8"))["videos"]["PB03"]
    for field in ("src", "poster"):
        approved[field] = f"ask-dipak/{approved[field]}"
    approved["clips"][0].pop("poster")
    preview = copy.deepcopy(approved)
    preview.update(
        src="ask-dipak/synthetic/preview.mp4",
        poster="ask-dipak/synthetic/preview.jpg",
        org_preview_only=True,
    )
    for clip in preview["clips"]:
        clip.update(approval_state="pending")
        clip.pop("approved_by")
        clip.pop("approved_at")
    approved_video = videos.check_video("PB03", PB03["src"], PB03["poster"], 61, clips=approved)
    preview_video = videos.check_video("OB03", PB03["src"], PB03["poster"], 61, clips=preview)

    class ClipBytes(httpx.AsyncByteStream):
        def __init__(self, body: bytes) -> None:
            self.body = body
            self.closed = False

        async def __aiter__(self) -> AsyncIterator[bytes]:
            yield self.body

        async def aclose(self) -> None:
            self.closed = True

    requests: list[httpx.Request] = []
    streams: list[ClipBytes] = []

    def storage(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        assert request.url.host == f"{'0' * 32}.r2.cloudflarestorage.com"
        assert request.url.path.startswith("/private-test/ask-dipak/")
        assert request.url.query == b""
        assert "cookie" not in request.headers
        assert request.headers["authorization"].startswith(
            "AWS4-HMAC-SHA256 Credential=synthetic-test-key/"
        )
        assert "/auto/s3/aws4_request" in request.headers["authorization"]
        headers = {"Cache-Control": "public, max-age=86400", "Set-Cookie": "upstream=fake"}
        byte_range = request.headers.get("range")
        if byte_range == "bytes=40-":
            return httpx.Response(416, headers={"Content-Range": "bytes */10"})
        if byte_range:
            assert "SignedHeaders=host;range;" in request.headers["authorization"]
            partial_body = {"bytes=2-4": b"234", "bytes=7-": b"789", "bytes=-3": b"789"}
            body = partial_body[byte_range]
            headers["Content-Range"] = (
                "bytes 2-4/10" if byte_range == "bytes=2-4" else "bytes 7-9/10"
            )
        else:
            body = b"poster" if request.url.path.endswith(".jpg") else b"0123456789"
        headers["Content-Length"] = str(len(body))
        stream = ClipBytes(b"" if request.method == "HEAD" else body)
        streams.append(stream)
        return httpx.Response(206 if byte_range else 200, stream=stream, headers=headers)

    monkeypatch.setattr(
        r2_media, "AsyncClient", partial(httpx.AsyncClient, transport=httpx.MockTransport(storage))
    )

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        other_root = tmp_path / "other-workspace"
        other_root.mkdir()
        other = await _setup(postgres_harness, other_root)
        settings = setup.settings.model_copy(
            update={
                "environment": "production",
                "sales_xray_app_url": AnyHttpUrl("https://app.salesxray.in"),
                "ask_dipak_answer_clips_enabled": True,
                "ask_dipak_answer_clips_media_base_url": r2_media.BASE_PATH,
                "ask_dipak_answer_clips_allowed_org_ids": frozenset({setup.state.tenant_id}),
                "ask_dipak_media_r2_endpoint": f"https://{'0' * 32}.r2.cloudflarestorage.com",
                "ask_dipak_media_r2_bucket": "private-test",
                "ask_dipak_media_r2_access_key_id": SecretStr("synthetic-test-key"),
                "ask_dipak_media_r2_secret_access_key": SecretStr("synthetic-test-secret"),
            },
        )
        for app in (setup, other):
            install_ask_dipak_coaching_http(
                app.app, RouteContext(settings, app.require_actor, app.sessions)
            )
        state = {"enabled": True, "videos": {"PB03": approved_video, "OB03": preview_video}}

        async def store(changed: dict[str, Any]) -> None:
            async with setup.sessions() as db, db.begin():
                await videos.record(
                    db,
                    state=changed,
                    approved_by="synthetic-owner",
                    issue="TEST-PRIVATE-MEDIA",
                    note="Synthetic clip delivery",
                    now=datetime.now(UTC),
                )

        canonical = "https://app.salesxray.in"
        legacy = "https://salesxray.authorityclosers.com"
        media_path = f"{r2_media.BASE_PATH}/{preview['src']}"
        poster_path = f"{r2_media.BASE_PATH}/{preview['poster']}"
        try:
            await store(state)
            async with (
                httpx.AsyncClient(
                    transport=httpx.ASGITransport(app=setup.app), base_url=canonical
                ) as http,
                httpx.AsyncClient(
                    transport=httpx.ASGITransport(app=other.app), base_url=canonical
                ) as stranger,
            ):
                assert (await http.get(media_path)).status_code == 401
                http.cookies.set(settings.session_cookie_name, setup.token)
                stranger.cookies.set(settings.session_cookie_name, other.token)
                assert (await stranger.get(media_path)).status_code == 404
                assert (await stranger.get(poster_path)).status_code == 404
                assert "OB03" not in (await stranger.get(f"{BASE}/videos")).json()["videos"]
                assert (await http.get(f"https://api.salesxray.in{media_path}")).status_code == 404
                assert (
                    await http.get(f"{r2_media.BASE_PATH}/ask-dipak/not-listed.mp4")
                ).status_code == 404
                assert requests == []

                permitted = (await http.get(f"{BASE}/videos")).json()["videos"]["OB03"]
                assert (permitted["src"], permitted["poster"]) == (media_path, poster_path)
                assert {clip["approval_state"] for clip in permitted["clips"]} == {"pending"}
                assert all(clip["not_reviewed_by_dipak"] for clip in permitted["clips"])
                for origin, requested, result_range, body in (
                    (canonical, "bytes=2-4", "bytes 2-4/10", b"234"),
                    (legacy, "bytes=7-", "bytes 7-9/10", b"789"),
                    (legacy, "bytes=-3", "bytes 7-9/10", b"789"),
                ):
                    response = await http.get(f"{origin}{media_path}", headers={"Range": requested})
                    assert response.status_code == 206
                    assert response.content == body
                    assert response.headers["content-range"] == result_range
                    assert response.headers["content-length"] == "3"
                    assert response.headers["content-type"] == "video/mp4"
                    assert response.headers["accept-ranges"] == "bytes"
                    assert response.headers["cache-control"] == "private, no-store"
                    assert response.headers["cross-origin-resource-policy"] == "same-origin"
                    assert "set-cookie" not in response.headers
                bad = await http.get(media_path, headers={"Range": "bytes=40-"})
                assert bad.status_code == 416 and bad.headers["content-range"] == "bytes */10"
                before = len(requests)
                assert (
                    await http.get(media_path, headers={"Range": "bytes=0-1,3-5"})
                ).status_code == 416
                assert len(requests) == before
                assert (
                    await http.get(
                        media_path, headers={"Range": "bytes=2-4", "If-Range": '"stale"'}
                    )
                ).content == b"0123456789"
                head = await http.head(media_path)
                assert head.status_code == 200 and head.headers["content-length"] == "10"
                assert head.content == b"" and requests[-1].method == "HEAD"
                poster = await http.get(poster_path)
                assert (
                    poster.content == b"poster" and poster.headers["content-type"] == "image/jpeg"
                )
                assert all(stream.closed for stream in streams)

                approved_path = f"{r2_media.BASE_PATH}/{approved['src']}"
                assert (await stranger.get(approved_path)).status_code == 200
                before = len(requests)
                settings.ask_dipak_answer_clips_enabled = False
                assert (await http.get(media_path)).status_code == 404
                assert (await stranger.get(approved_path)).status_code == 404
                settings.ask_dipak_answer_clips_enabled = True
                await store({**state, "enabled": False})
                assert (await http.get(media_path)).status_code == 404
                rejected = copy.deepcopy(state)
                rejected["videos"]["OB03"]["answer_clips"]["clips"][0]["approval_state"] = (
                    "rejected"
                )
                await store(rejected)
                assert (await http.get(media_path)).status_code == 404
                assert (await http.get(f"{BASE}/videos")).json()["videos"]["OB03"] == AI_PREVIEW
                assert len(requests) == before
        finally:
            await setup.engine.dispose()
            await other.engine.dispose()

    run(exercise())
