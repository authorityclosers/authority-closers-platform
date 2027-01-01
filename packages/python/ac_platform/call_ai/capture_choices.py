"""Keep ambiguous calls until their seller identifies the lead.

A phone can retire an unpinned row on a successful batch response. Store just
the replay fields, keyed by the original deduplication key, in that same
transaction. Recover the number only from the seller's still-visible leads.
"""

from __future__ import annotations

from collections import defaultdict
from copy import deepcopy
from datetime import timedelta
from typing import Any
from uuid import UUID, uuid5

from sqlalchemy import select

from ac_platform.lead_desk.contracts import PhoneLog, PhoneLogCall
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.list_tools import contact_numbers
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.store import PHONE_LOG_MAX_DAYS, LeadDesk

KEY = "call_log_choices"


def reference(desk: LeadDesk, number: str) -> str:
    return str(uuid5(desk.tenant_id, f"{desk.viewer.person_id}:{number}"))


async def hold(
    desk: LeadDesk,
    device: UUID,
    fresh: list[tuple[UUID, PhoneLogCall, str]],
    shared: dict[str, dict[UUID, Lead]],
    named: dict[str, tuple[Lead, Any]],
) -> None:
    row, _ = await desk._phones()
    people = dict(row.config.get(KEY) or {})
    person = str(desk.viewer.person_id)
    groups = deepcopy(people.get(person, {}))
    for key, call, number in fresh:
        if number not in shared:
            continue
        matches = shared[number]
        ids = sorted(map(str, matches))
        group = groups.setdefault(reference(desk, number), {})
        if group.get("ids") != ids:
            group.pop("chosen", None)
            group["ids"] = ids
        if group.get("chosen") in ids:
            lead = matches[UUID(group["chosen"])]
            named[number] = (lead, lead.created_at)
            continue
        if all(call.started_at < lead.created_at - timedelta(hours=1) for lead in matches.values()):
            continue
        group.setdefault("waiting", {})[str(key)] = {
            "device": str(device),
            "call": call.model_dump(mode="json", exclude={"number"}),
        }
    people[person] = groups
    row.config = {**row.config, KEY: people}
    await desk.db.flush()


async def pending(desk: LeadDesk) -> list[dict[str, Any]]:
    config = (await desk.settings())[1]
    groups = (config.get(KEY) or {}).get(str(desk.viewer.person_id), {})
    ids = {UUID(i) for g in groups.values() if g.get("waiting") for i in g["ids"]}
    if not ids:
        return []
    country = str(config.get("default_country") or "91")
    leads = {
        str(lead.id): lead
        for lead in (
            await desk.db.scalars(
                select(Lead).where(desk._visible(), Lead.id.in_(ids), Lead.binned_at.is_(None))
            )
        ).all()
    }
    result = []
    for ref, group in groups.items():
        waiting = group.get("waiting")
        if not waiting:
            continue
        # A reassignment can remove one or both candidates before the next check.
        # Keep the seller's call visible without showing an old name or guessing.
        available = [
            i
            for i in group["ids"]
            if i in leads
            and any(
                reference(desk, n) == ref
                for n in contact_numbers(leads[i].phone, leads[i].payload, default_country=country)
            )
        ]
        result.append(
            {
                "ref": ref,
                "calls": [
                    {
                        "at": item["call"]["started_at"],
                        "direction": item["call"]["direction"],
                        "seconds": item["call"]["duration_seconds"],
                    }
                    for item in waiting.values()
                ],
                "leads": [
                    {"id": i, "name": leads[i].name, "company": leads[i].company} for i in available
                ],
            }
        )
    return result


async def choose(desk: LeadDesk, ref: UUID, lead_id: UUID) -> None:
    person = str(desk.viewer.person_id)
    config = (await desk.settings())[1]
    group = (config.get(KEY) or {}).get(person, {}).get(str(ref))
    if not group or str(lead_id) not in group["ids"]:
        raise DeskError(404, "This call is unavailable.")
    country = str(config.get("default_country") or "91")
    lead = await desk._lead(lead_id)
    numbers = {
        n
        for n in contact_numbers(lead.phone, lead.payload, default_country=country)
        if reference(desk, n) == str(ref)
    }
    shared: dict[str, dict[UUID, Lead]] = {}
    if numbers:
        unique = await desk.number_leads(numbers, country, lock=True, shared=shared)
        for match, (only, _) in unique.items():
            shared[match] = {only.id: only}
    # Same lock order as phone-log: leads, then the settings row.
    row, _ = await desk._phones()
    people = dict(row.config.get(KEY) or {})
    groups = deepcopy(people.get(person, {}))
    current = groups.get(str(ref))
    number = next(iter(numbers), "")
    matches = shared.get(number, {})
    if not current or lead_id not in matches or str(lead_id) not in current["ids"]:
        raise DeskError(409, "These leads changed. Check your calls again.")
    if current.get("chosen") == str(lead_id):
        return
    if not current.get("waiting"):
        raise DeskError(409, "This call already has a lead.")
    batches: dict[UUID, list[PhoneLogCall]] = defaultdict(list)
    for item in current.pop("waiting").values():
        call = PhoneLogCall.model_validate({**item["call"], "number": number})
        if call.started_at < desk.now - timedelta(days=PHONE_LOG_MAX_DAYS):
            raise DeskError(409, "The call is outside the phone history window.")
        batches[UUID(item["device"])].append(call)
    current["ids"] = sorted(map(str, matches))
    current["chosen"] = str(lead_id)
    people[person] = groups
    row.config = {**row.config, KEY: people}
    await desk.db.flush()
    for device, calls in batches.items():
        for offset in range(0, len(calls), 200):
            receipt = await desk.log_phone_calls(
                PhoneLog(device_id=device, calls=tuple(calls[offset : offset + 200])), company=True
            )
            if receipt.skipped:
                raise DeskError(409, "Check the lead and try again.")
