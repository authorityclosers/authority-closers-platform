"""Per-route request fixtures the generic synthesiser cannot derive.

Each override is keyed by ``"METHOD /path"`` and may narrow by actor or
context.  Values: ``json`` (body), ``content``/``content_type`` (raw body),
``headers``, ``query``, ``path`` (fully resolved), ``etag_from`` (a GET whose
ETag feeds ``If-Match``; ``etag_json`` names a nested field) or ``skip`` (a
reason that records the row as unproven).  Callables receive the resources.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from scripts.ci.authorization_fixtures import command_uuid, stable_uuid

Override = dict[str, Any] | Callable[[dict[str, Any]], dict[str, Any]]


def _telemetry(_: dict[str, Any]) -> dict[str, Any]:
    return {
        "json": {
            "events": [
                {
                    "event_id": str(stable_uuid("telemetry-event")),
                    "event_name": "analytics.plan_viewed",
                    "payload": {"period": "2026-W03"},
                    "occurred_at": "2026-01-15T09:00:00Z",
                    "session_id": str(stable_uuid("telemetry-session")),
                }
            ]
        }
    }


def _coaching_context(resources: dict[str, Any]) -> dict[str, Any]:
    return {
        "json": {
            "command_id": command_uuid("coaching-context"),
            "focus_skill_id": "gate-skill",
            "mission_origin_submission_id": str(resources.get("submission_id", stable_uuid("x"))),
            "context": "Gate context note",
        }
    }


def _coaching_feedback(resources: dict[str, Any]) -> dict[str, Any]:
    return {
        "json": {
            "command_id": command_uuid("coaching-feedback"),
            "agreement": "agree",
            "focus_skill_id": "gate-skill",
            "mission_origin_submission_id": str(resources.get("submission_id", stable_uuid("x"))),
        }
    }


MEDIA_VERSION = {"params": {"version_id": "media_version_id"}}
STUDIO_ETAG = {
    "etag_from": "/v1/admin/studio/programs/{program_id}",
    "etag_json": "versions.0.etag",
}

LEGACY = {"params": {"recording_id": "legacy_recording_id", "run_id": "legacy_run_id"}}
DRAFT = {
    "params": {
        "version_id": "draft_version_id",
        "program_version_id": "draft_version_id",
        "module_id": "draft_module_id",
        "activity_id": "draft_activity_id",
    },
    "etag_from": "/v1/admin/studio/programs/{program_id}",
    "etag_json": "versions.status=draft.etag",
}
CALL_LABEL = {"headers": {"if-match": '"call-label-0"'}}
SOURCE_BYTES = {
    "content": b"RIFF" + bytes(1020),
    "content_type": "application/octet-stream",
    "headers": {"x-source-sha256": "0" * 64},
}


def _prospect(body: dict[str, Any]) -> dict[str, Any]:
    return {"json": body}


OVERRIDES: dict[str, Override] = {
    "GET /v1/conversation/recordings/{recording_id}": LEGACY,
    "GET /v1/conversation/recordings/{recording_id}/checkpoints": LEGACY,
    "GET /v1/conversation/recordings/{recording_id}/measurements": LEGACY,
    "GET /v1/conversation/recordings/{recording_id}/source": LEGACY,
    "GET /v1/conversation/recordings/{recording_id}/transcript": LEGACY,
    "DELETE /v1/conversation/recordings/{recording_id}": LEGACY,
    "PUT /v1/conversation/recordings/{recording_id}/source": {**LEGACY, **SOURCE_BYTES},
    "GET /v1/conversation/runs/{run_id}": LEGACY,
    "GET /v1/conversation/runs/{run_id}/report": LEGACY,
    "GET /v1/conversation/runs/{run_id}/report.docx": LEGACY,
    "PUT /v1/conversation/acquisition/submissions/{submission_id}/source": SOURCE_BYTES,
    "PATCH /v1/conversation/acquisition/submissions/{submission_id}/label": CALL_LABEL,
    "PUT /v1/conversation/acquisition/submissions/{submission_id}/speaker-map": CALL_LABEL,
    "POST /v1/conversation/acquisition/submissions/{submission_id}/c5-benchmark": lambda r: {
        "json": {"quote_id": str(r.get("quote_id", stable_uuid("quote")))}
    },
    "POST /v1/conversation/prospects/calls/{submission_id}/create": _prospect({"display_name": "Gate prospect"}),
    "POST /v1/conversation/prospects/calls/{submission_id}/confirm": lambda r: _prospect(
        {"prospect_id": str(r.get("prospect_id", stable_uuid("prospect"))), "expected_membership_id": None}
    ),
    "POST /v1/conversation/prospects/calls/{submission_id}/detect": _prospect({}),
    "PUT /v1/conversation/prospects/calls/{submission_id}/outcome": _prospect({"outcome": "won", "expected_revision": 0}),
    "POST /v1/conversation/prospects/{prospect_id}/confirm": _prospect({"expected_revision": 1}),
    "PATCH /v1/conversation/prospects/{prospect_id}": _prospect({"display_name": "Gate prospect renamed", "expected_revision": 1}),
    "PATCH /v1/conversation/prospects/{prospect_id}/tags": _prospect({"tags": ["gate"], "expected_revision": 1}),
    "PUT /v1/conversation/prospects/{prospect_id}/fields": _prospect({"expected_revision": 1, "fields": {}}),
    "POST /v1/native/pair/decide": {"json": {"code": "ABCDEFGH", "decision": "approve"}},
    "GET /v1/organisation/domains/verification": {"query": "domain=gate-closers.example"},
    "POST /v1/admin/enrollment-grants": {"params": {"person_id": "learner_two_person_id"}},
    "POST /v1/admin/corrections": {
        "headers": {"if-match": '"submission-revision-0"'},
        "params": {"submission_id": "evidence_submission_id"},
    },
    "POST /v1/evidence/{submission_id}/review": {
        "headers": {"if-match": '"submission-revision-0"'},
        "params": {"submission_id": "evidence_submission_id"},
    },
    "POST /v1/practice/focus/runs/{run_id}/end": {"params": {"run_id": "focus_run_id"}},
    "GET /v1/admin/studio/programs/{program_id}/video-uploads/{upload_id}": {"params": {"upload_id": "studio_upload_id"}},
    "POST /v1/admin/studio/programs/{program_id}/activities/{activity_id}/video": lambda r: {
        "params": {"activity_id": "draft_activity_id"},
        "json": {
            "asset_id": str(r.get("asset_id", "")),
            "version_id": str(r.get("media_version_id", "")),
            "expected_binding_id": None,
            "approval_reference": "Authorization gate fixture review",
        },
    },
    "POST /v1/organisation/invites/{invite_id}/accept": {"params": {"invite_id": "own_invite_id"}},
    "POST /v1/auth/password/verify": lambda r: {"json": {"token": r.get("verification_token", "x" * 40)}},
    "POST /v1/auth/password/reset": lambda r: {
        "json": {"token": r.get("reset_token", "x" * 40), "new_password": "Gate-Fixture-Password-2027!"}
    },
    "POST /v1/checkout": {
        "json": {"kind": "subscription", "account": "organisation", "plan_key": "gate_team", "interval": "month", "seats": 1}
    },
    "POST /v1/platform/billing/accounts/{tenant_id}/{account_id}/credit-grants": {
        "json": {"quantity": "10", "reason": "Authorization gate fixture grant"}
    },
    "POST /v1/admin/conversation/runs/{run_id}/retained-c5/correct": {
        "json": {"corrections": [{"path": "/summary", "value": "Gate correction"}]}
    },
    "POST /v1/me/consent/renew": {"json": {"expected_version": "2026-01"}},

    "POST /v1/me/coaching/context": _coaching_context,
    "POST /v1/me/coaching/feedback": _coaching_feedback,
    "PUT /v1/me/coaching/sharing": {"json": {"shared": True, "expected_revision": 0}},
    "POST /v1/telemetry/batch": _telemetry,
    "POST /v1/telemetry/events": _telemetry,
    "POST /v1/analytics/events/batch": _telemetry,
    "POST /v1/conversation/acquisition/session": {"json": {"challenge_token": "gate-challenge"}},
    "POST /v1/media/uploads": {
        "json": {
            "purpose": "video",
            "filename": "gate.mp4",
            "content_type": "video/mp4",
            "content_length": 1000,
        }
    },
    "POST /v1/profile/avatar": {
        "json": {
            "purpose": "avatar",
            "filename": "gate.jpg",
            "content_type": "image/jpeg",
            "content_length": 1000,
        }
    },
    "PUT /v1/me/sales-xray-profile": {
        "json": {
            "full_name": "Gate Person",
            "phone_number_e164": "+15550100000",
            "expected_revision": 0,
        }
    },
    "PUT /v1/community/username": {"json": {"username": "gate_claimed"}},
    "PUT /v1/practice/profile": {"json": {"timezone": "Asia/Kolkata", "expected_revision": 0}},
    "POST /v1/admin/learners/lookup": {
        "json": {"query": "learner@example.test", "purpose": "learner_support"}
    },
    "POST /v1/admin/conversation-minute-accounts/resolve-target": {
        "json": {"query": "member@example.test"}
    },
    "PUT /v1/onboarding": {
        "headers": {"if-match": '"onboarding-revision-0"'},
        "json": {"status": "in_progress", "current_step": 1},
    },
    "PUT /v1/activities/{activity_id}/draft": {"headers": {"if-match": '"draft-revision-0"'}},
    "POST /v1/activities/{activity_id}/evidence": {
        "headers": {"if-match": '"activity-revision-0"'}
    },
    "POST /v1/admin/corrections": {"headers": {"if-match": '"submission-revision-0"'}},
    "GET /v1/admin/studio/programs/{program_id}/videos/{asset_id}/versions/{version_id}/preview": MEDIA_VERSION,
    "GET /v1/admin/studio/programs/{program_id}/videos/{asset_id}/versions/{version_id}/preview/bytes": MEDIA_VERSION,
    "HEAD /v1/admin/studio/programs/{program_id}/videos/{asset_id}/versions/{version_id}/preview/bytes": MEDIA_VERSION,
    "POST /v1/admin/program-versions/{program_version_id}/publish": STUDIO_ETAG,
    "POST /v1/admin/studio/program-versions/{version_id}/modules": STUDIO_ETAG,
    "PATCH /v1/admin/studio/program-versions/{version_id}/modules/{module_id}": STUDIO_ETAG,
    "POST /v1/admin/studio/program-versions/{version_id}/modules/{module_id}/activities": STUDIO_ETAG,
    "PATCH /v1/admin/studio/program-versions/{version_id}/activities/{activity_id}": STUDIO_ETAG,
    "POST /v1/admin/studio/program-versions/{version_id}/revision": STUDIO_ETAG,
}
ACTOR_OVERRIDES: dict[tuple[str, str], Override] = {}


def override(
    method: str, path: str, actor: str, context: str, resources: dict[str, Any]
) -> dict[str, Any] | None:
    key = f"{method} {path}"
    value = (
        ACTOR_OVERRIDES.get((key, actor))
        or ACTOR_OVERRIDES.get((key, context))
        or OVERRIDES.get(key)
    )
    if value is None:
        return None
    return value(resources) if callable(value) else value
