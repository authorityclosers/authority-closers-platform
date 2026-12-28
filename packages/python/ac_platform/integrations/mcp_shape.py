"""What a connected AI app gets of an answer: the person's records, not the screen's workings.

``Reader`` answers the app's own pages, the API and the MCP tools alike, so its answers carry
what only a page needs: which buttons to show, photo addresses, page versions, ad click ids. A
connected app is not sent those (the ChatGPT and Claude directories ask for no more than a
request needs). Every id a tool takes (lead, task, person, pair, revision) stays. API keys and
``/v1/api`` answer as before.
"""

from __future__ import annotations

from typing import Any, Final

# Never useful outside the app's own screens, wherever they stand in an answer.
_ANYWHERE: Final = frozenset(
    {
        "schema",
        "owner_photo_url",
        "actor_photo_url",
        "created_by_photo_url",
        "why_kind",
        "sla",
        "gclid",
        "fbclid",
        "fbc",
        "fbp",
        "computed_at",
        # A business tax number: it is typed and read in Company settings.
        "gstin",
        "tenant_id",
    }
)
_PAGE: Final = frozenset(
    {"step_counts", "owner_counts", "view_counts", "older", "age_counts", "older_after_days"}
)
_LEAD: Final = frozenset(
    {
        "can_edit",
        "can_assign",
        "can_give",
        "reps",
        "call_mode",
        "first_call_minutes",
        "stage_choices",
        "stage_suggestion",
        "worked_before",
        "undo_result",
        "takes_follow_up_chosen",
        "takes_price",
        "work_hours",
        "outreach",
    }
)
_EVENT: Final = frozenset(
    {
        "actor_person_id",
        "fill_object_id",
        "event_id",
        "app_call_id",
        "can_hide",
        "private",
        "confirmation",
        "seconds_from",
    }
)
# How a fact was made and its place in our tables: nothing a person asked for, and no tool
# takes these ids.
_FACT: Final = frozenset({"object_id", "source", "ai_read", "prospect_field", "call"})
_WORDS: Final = frozenset({"speaker", "segment_id"})
_FACTS_PAGE: Final = frozenset({"taxonomy_version", "pipelines"})
# A report's and a transcript's own bookkeeping, and the notes a finding was written from.
_REPORT: Final = frozenset(
    {
        "numeric_publication",
        "transcript_revision",
        "revision",
        "review_status",
        "citations",
        "segment_id",
    }
)
_COACHING: Final = frozenset(
    {
        "recording_id",
        "segment_id",
        "source_sha256",
        "transcript_revision",
        "report_revision",
        "entitlement",
        "entitlement_policy",
        "authority",
        "sandbox",
    }
)


def _without(value: Any, names: frozenset[str]) -> Any:
    if isinstance(value, dict):
        return {key: _without(item, names) for key, item in value.items() if key not in names}
    if isinstance(value, (list, tuple)):
        return [_without(item, names) for item in value]
    return value


def _top(value: dict[str, Any], names: frozenset[str]) -> dict[str, Any]:
    return {key: item for key, item in value.items() if key not in names}


def _events(items: Any) -> list[Any]:
    """Each event with what it says: most of an event's fields are another kind's, so empty."""
    return [
        {key: value for key, value in _top(item, _EVENT).items() if value not in (None, [], {})}
        for item in items or ()
    ]


def lead(detail: dict[str, Any], *, moves: bool) -> dict[str, Any]:
    """One lead. ``moves``: where it may go next, for an app that may move it."""
    found = _top(detail, _LEAD if moves else _LEAD | {"moves"})
    if "events" in found:
        found["events"] = _events(found["events"])
    return found


def facts(items: Any) -> Any:
    """A call's facts: what was said, how sure we are and the words that show it."""
    if not isinstance(items, list):
        return items
    kept = [_top(item, _FACT) for item in items]
    for item in kept:
        if item.get("evidence"):
            item["evidence"] = [_top(words, _WORDS) for words in item["evidence"]]
    return kept


def for_app(name: str, answer: Any, scopes: frozenset[str]) -> Any:
    """A tool's answer as a connected app gets it."""
    if not isinstance(answer, dict):
        return answer
    if name == "whoami":
        kept = {key: answer[key] for key in ("person", "workspace") if key in answer}
        if isinstance(kept.get("workspace"), dict):
            kept["workspace"] = _top(kept["workspace"], frozenset({"id"}))
        kept["scopes"] = answer.get("key", {}).get("scopes", [])
        return kept
    if name == "list_leads":
        answer = _top(answer, _PAGE)
    elif name == "get_lead":
        answer = lead(answer, moves="leads:stage" in scopes)
    elif name in {"get_call", "call_facts"}:
        stages = (answer.get("pipelines") or {}).values()
        answer = {**_top(answer, _FACTS_PAGE), "facts": facts(answer.get("facts"))}
        if any(stage.get("state") == "running" for stage in stages):
            answer["more_facts_coming"] = True
    elif name in {"get_workspace", "get_setup"} and isinstance(answer.get("workspace"), dict):
        answer = {**answer, "workspace": _top(answer["workspace"], frozenset({"id"}))}
    elif name in {"get_report", "get_transcript"}:
        answer = _without(answer, _REPORT)
    elif name in {"my_coaching", "call_coaching", "team_coaching"}:
        answer = _without(answer, _COACHING)
    found: Any = _without(answer, _ANYWHERE)
    return found
