"""Page visibility and lead history for the Meta setup wizard."""

import re
from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy import Select, func, select

from ac_platform.lead_desk.connectors import meta
from ac_platform.lead_desk.models import Lead, LeadSource
from ac_platform.lead_desk.store import LeadDesk

FORM_CACHE_SECONDS = 600
CANDIDATE_SECONDS = 3600
_TEST_NAME = re.compile(r"(?<!\w)(?:test|testing|tst|dummy|untitled|टेस्ट)(?!\w)", re.I)


class Rollup(BaseModel):
    last_lead_at: datetime | None = None
    leads_7: int = 0
    leads_30: int = 0
    ad_leads_30: int = 0
    ad_leads_90: int = 0
    organic_leads_30: int = 0
    last_campaign: str | None = None


def visible(source: LeadSource, desk: LeadDesk) -> bool:
    config = source.config or {}
    if (
        source.tenant_id != desk.tenant_id
        or config.get("removed") is True
        or not isinstance(config.get("token"), dict)
    ):
        return False
    if source.active:
        return True
    candidate = config.get("wizard_candidate")
    return (
        isinstance(candidate, dict)
        and candidate.get("by") == str(desk.viewer.person_id)
        and isinstance(candidate.get("until"), int)
        and desk.now.timestamp() < candidate["until"]
    )


def hidden_pages(connection: object, actor: str) -> int:
    if not isinstance(connection, Mapping) or connection.get("by") != actor:
        return 0
    count = connection.get("hidden_pages")
    return count if type(count) is int and count > 0 else 0


def scope_grants(
    pages: list[dict[str, str]], token_info: Mapping[str, Any]
) -> list[dict[str, str]]:
    """Intersect the Page grants Meta names for the permissions used by lead intake."""
    if token_info.get("is_valid") is not True:
        return []
    scopes = token_info.get("granular_scopes") or []
    grants = [
        {str(value) for value in scope["target_ids"]}
        for scope in scopes
        if isinstance(scope, dict)
        and scope.get("scope") in {"leads_retrieval", "pages_manage_metadata", "pages_manage_ads"}
        and isinstance(scope.get("target_ids"), list)
    ]
    if not grants:
        # The login can grant access at account level. Only an unambiguous Page
        # can appear in setup until the user selects specific assets in Facebook.
        return pages if len(pages) == 1 else []
    allowed = set.intersection(*grants)
    return [page for page in pages if page["id"] in allowed]


async def history(desk: LeadDesk, form_ids: set[str]) -> dict[str, Rollup]:
    """Tenant-scoped aggregate on instant-form IDs, which survive Page/form renames."""
    if not form_ids:
        return {}
    details = Lead.payload["meta"]
    form_id = details["form_id"].as_string()
    ad_id = details["ad_id"].as_string()
    campaign = details["campaign_name"].as_string()
    organic = details["is_organic"].as_string()
    ad = ad_id.is_not(None) & (ad_id != "") & (organic == "false")
    received = func.coalesce(Lead.received_at, Lead.created_at)
    week = desk.now - timedelta(days=7)
    month = desk.now - timedelta(days=30)
    quarter = desk.now - timedelta(days=90)
    # Read the latest actual campaign, including older leads for date context.
    campaign_candidates = (
        select(
            form_id.label("form_id"),
            campaign.label("campaign"),
            func.row_number()
            .over(partition_by=form_id, order_by=(received.desc(), Lead.id))
            .label("rank"),
        )
        .where(
            Lead.tenant_id == desk.tenant_id,
            Lead.source == "meta",
            Lead.test_data.is_(False),
            form_id.in_(form_ids),
            ad,
            campaign.is_not(None),
            campaign != "",
        )
        .subquery()
    )
    latest_campaign = (
        select(campaign_candidates.c.form_id, campaign_candidates.c.campaign)
        .where(campaign_candidates.c.rank == 1)
        .subquery()
    )
    rows = await desk.db.execute(
        select(
            form_id,
            func.max(received),
            func.count().filter(received >= week),
            func.count().filter(received >= month),
            func.count().filter(ad, received >= month),
            func.count().filter(ad, received >= quarter),
            func.count().filter(organic == "true", received >= month),
            latest_campaign.c.campaign,
        )
        .outerjoin(latest_campaign, form_id == latest_campaign.c.form_id)
        .where(
            Lead.tenant_id == desk.tenant_id,
            Lead.source == "meta",
            Lead.test_data.is_(False),
            form_id.in_(form_ids),
        )
        .group_by(form_id, latest_campaign.c.campaign)
    )
    return {
        key: Rollup(
            last_lead_at=latest,
            leads_7=week_count,
            leads_30=month_count,
            ad_leads_30=month_ads,
            ad_leads_90=quarter_ads,
            organic_leads_30=month_organic,
            last_campaign=campaign_name,
        )
        for (
            key,
            latest,
            week_count,
            month_count,
            month_ads,
            quarter_ads,
            month_organic,
            campaign_name,
        ) in rows
    }


def waiting_leads(tenant_id: UUID, page_id: str) -> Select[tuple[Lead]]:
    details = Lead.payload["meta"]
    return select(Lead).where(
        Lead.tenant_id == tenant_id,
        Lead.source == "meta",
        details["page_id"].as_string() == page_id,
        details["waiting_for_form_assignment"].as_string() == "yes",
        Lead.owner_person_id.is_(None),
        Lead.test_data.is_(False),
        Lead.archived_at.is_(None),
        Lead.binned_at.is_(None),
        Lead.merged_into_id.is_(None),
    )


def form_date(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        date = datetime.fromisoformat(value)
    except ValueError:
        return None
    return date if date.tzinfo else None


def placement(
    form: Mapping[str, Any], stats: Rollup, *, page_running: bool, now: datetime
) -> tuple[Literal["suggested", "other", "old"], str | None]:
    status = form.get("status")
    if status != "ACTIVE":
        return "old", {
            "DRAFT": "Draft on Facebook",
            "ARCHIVED": "Archived on Facebook",
            "DELETED": "Deleted on Facebook",
            "PAUSED": "Paused on Facebook",
        }.get(str(status), "Inactive on Facebook")
    if stats.ad_leads_30:
        count = stats.ad_leads_30
        return "suggested", f"{count} ad {'lead' if count == 1 else 'leads'} in the last 30 days"
    if _TEST_NAME.search(str(form.get("name") or "")) and not stats.ad_leads_90:
        if stats.leads_30 > 0 and stats.organic_leads_30 == stats.leads_30:
            return "old", "Test form with organic leads only"
        return "old", "Name looks like a test"
    if stats.last_lead_at and not stats.ad_leads_90:
        return "old", "No ad leads in the last 90 days"
    made = form_date(form.get("created_time"))
    if page_running and made and now - timedelta(days=7) <= made <= now:
        return "suggested", "Made in the last 7 days on a Page already sending leads"
    if made and made < now - timedelta(days=30) and not stats.ad_leads_90:
        return "old", "No ad leads in the last 90 days"
    return "other", "No ad leads in the last 30 days"


def possible_copies(forms: list[dict[str, Any]]) -> dict[str, str]:
    """Flag a later form when its normalized name and its questions match."""
    prior: dict[tuple[str, tuple[tuple[str, str, str], ...]], tuple[str, datetime]] = {}
    result = {}
    dated = [
        (created, form)
        for form in forms
        if (created := form_date(form.get("created_time"))) is not None
    ]
    for created, form in sorted(dated, key=lambda item: item[0]):
        title = str(form["name"])
        name = re.sub(
            r"^(?:copy of\s+)|(?:\s*[-–·]?\s*copy\s*(?:\d+)?)$", "", title.casefold()
        ).strip()
        fields = tuple(
            (question.get("key", ""), question.get("label", ""), question.get("type", ""))
            for question in form.get("questions") or []
        )
        if not name or not fields:
            continue
        key = (name, fields)
        original = prior.setdefault(key, (title, created))
        if created > original[1]:
            result[str(form["id"])] = original[0]
    return result


def cached_forms(config: Mapping[str, Any], *, now: int) -> list[dict[str, Any]] | None:
    stamp = config.get("forms_read_at")
    rows = config.get("form_list")
    if isinstance(stamp, int) and now - stamp < FORM_CACHE_SECONDS and isinstance(rows, list):
        return rows
    return None


def duplicates_or_inactive(forms: list[str], listed: list[dict[str, Any]]) -> bool:
    active = {str(form["id"]) for form in listed if form.get("status") == "ACTIVE"}
    return not forms or len(forms) != len(set(forms)) or not set(forms) <= active


def same_forms(previous: object, requested: list[str] | str) -> bool:
    if isinstance(previous, list) and isinstance(requested, list):
        return set(previous) == set(requested)
    return previous == requested


def sending_ids(config: Mapping[str, Any], listed: list[dict[str, Any]]) -> list[str]:
    forms = config.get("forms", "all")
    return [
        str(form["id"])
        for form in listed[: meta.MAX_FORMS]
        if form.get("status") == "ACTIVE" and meta.wants_form(forms, str(form["id"]))
    ]


def delivery(config: Mapping[str, Any], form_id: str, *, enabled: bool) -> dict[str, Any]:
    if config.get("forms", "all") == "all":
        paused = set(config.get("paused_forms") or ())
        if enabled:
            paused.discard(form_id)
        else:
            paused.add(form_id)
        return {**config, "paused_forms": sorted(paused)}
    forms = set(config["forms"])
    if enabled:
        forms.add(form_id)
    else:
        forms.discard(form_id)
    return {**config, "forms": sorted(forms)}
