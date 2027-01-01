"""The company's lead calls, with the same privacy and evidence as activity."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from sqlalchemy import func, select

from ac_platform.lead_desk.call_evidence import call_started_at
from ac_platform.lead_desk.history import worked
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.lead_desk.store import (
    PHONE_SECONDS,
    LeadDesk,
    call_answered,
    call_seconds,
    outcome_known,
)
from ac_platform.lead_desk.vocabulary import OPEN_STAGES


async def company_calls(desk: LeadDesk, *, history: bool, week: bool) -> dict[str, Any]:
    team = desk.viewer.can_see_team
    start = desk._day_start()
    after = start - timedelta(days=6) if week else start
    end = start + timedelta(days=1)
    due = await desk.db.scalar(
        select(func.count(Lead.id)).where(
            desk._seen(),
            worked(),
            Lead.stage.in_(OPEN_STAGES),
            Lead.next_action_at < end,
            *await desk._counted_leads(),
        )
    )
    rows = [
        row
        async for row in desk._every_call(
            after, min(end, desk.now + timedelta(seconds=1)), team=team
        )
        if not row.data.get("simulated")
        and not row.data.get("for_call")
        and (
            history
            or row.actor != desk.viewer.person_id
            or (
                row.data.get("via") not in {"phone", "dialler_recording"}
                and row.data.get("confirmation") != "call_log"
                and PHONE_SECONDS not in row.data
            )
        )
    ]
    leads = {
        lead.id: lead
        for lead in (
            await desk.db.scalars(
                select(Lead).where(desk._seen(), Lead.id.in_({r.lead_id for r in rows}))
            )
        ).all()
    }
    attached = set(
        (
            await desk.db.scalars(
                select(LeadEvent.data["for_call"].as_string()).where(
                    LeadEvent.tenant_id == desk.tenant_id,
                    LeadEvent.kind == "call",
                    LeadEvent.data["for_call"].as_string().in_([str(r.event_id) for r in rows]),
                    LeadEvent.data["recording"].as_boolean().is_(True),
                )
            )
        ).all()
    )
    names = await desk._names({r.actor for r in rows if r.actor})
    questions = {q.event_id for q in await desk._unanswered(rows)}
    labels: dict[str, journeys.Journey] = {}
    calls = []
    for row in rows:
        lead = leads.get(row.lead_id)
        if lead is None:
            continue
        pipeline = journeys.pipeline_of(lead)
        if pipeline not in labels:
            labels[pipeline] = await desk._labels(pipeline)
        mine = row.actor == desk.viewer.person_id
        connected = call_answered(row.data)
        calls.append(
            {
                "id": row.event_id,
                "leadId": row.lead_id,
                "name": lead.name,
                "company": lead.company,
                "stage": labels[pipeline].label(lead.stage, lead.step),
                "seller": names.get(row.actor) if team and row.actor else None,
                "at": call_started_at(row.data, row.at),
                "direction": row.data.get("direction") or "outgoing",
                "seconds": call_seconds(row.data) if connected else 0,
                "outcome": "connected"
                if connected
                else "unanswered"
                if outcome_known(row.data)
                else "unknown",
                "ask": mine and (row.event_id in questions or not outcome_known(row.data)),
                "attach": mine
                and (connected or not outcome_known(row.data))
                and not (
                    str(row.event_id) in attached
                    or row.data.get("recording")
                    or row.data.get("submission_id")
                ),
            }
        )
    return {
        "tenantId": desk.tenant_id,
        "personId": desk.viewer.person_id,
        "team": team,
        "due": due,
        "calls": calls,
    }
