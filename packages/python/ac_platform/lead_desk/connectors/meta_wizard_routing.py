"""Translate a Page's plan to the workspace's existing lead routing rules."""

from collections import defaultdict
from typing import Any, Literal
from uuid import UUID, uuid5

from pydantic import BaseModel, ConfigDict, Field, model_validator

from ac_platform.lead_desk import routing_rules
from ac_platform.lead_desk.models import LeadSource
from ac_platform.lead_desk.store import DeskError, LeadDesk


class Plan(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["one", "team", "forms"]
    revision: int = Field(ge=0)
    people: tuple[UUID, ...] = Field(default=(), max_length=30)
    by_form: dict[str, UUID] = Field(default_factory=dict, max_length=500)
    shares: tuple[int, ...] = Field(default=(), max_length=30)

    @model_validator(mode="after")
    def complete(self) -> "Plan":
        if self.mode == "forms":
            if not self.by_form or self.people or self.shares:
                raise ValueError("Choose one salesperson per form.")
        elif (
            self.by_form
            or not self.people
            or (self.mode == "one" and len(self.people) != 1)
            or len(set(self.people)) != len(self.people)
        ):
            raise ValueError("Choose who gets leads from this Page.")
        if self.shares and (
            self.mode != "team"
            or len(self.shares) != len(self.people)
            or sum(self.shares) != 100
            or any(value < 0 or value > 100 for value in self.shares)
        ):
            raise ValueError("Set each person's share so they add up to 100 percent.")
        return self


def rules_for(source: LeadSource, plan: Plan, forms: str | list[str]) -> list[routing_rules.Rule]:
    if plan.mode == "forms" and (forms == "all" or set(forms) != set(plan.by_form)):
        raise DeskError(422, "Pick a salesperson for each selected form.")
    page_id = str(source.config["page_id"])
    scope = routing_rules.Condition(field="meta_page", values=(page_id,))
    name = str(source.config.get("page_name") or source.label)
    if plan.mode != "forms":
        return [
            routing_rules.Rule(
                id=uuid5(source.id, "page").hex,
                name=name[:60],
                give_to=plan.people,
                when=(scope,),
                shares=plan.shares,
                strict=plan.mode == "one",
            )
        ]
    by_person: dict[UUID, list[str]] = defaultdict(list)
    for form, person in sorted(plan.by_form.items()):
        by_person[person].append(form)
    added = []
    for person, ids in by_person.items():
        for i in range(0, len(ids), routing_rules.MAX_FORMS):
            condition = routing_rules.Condition(
                field="form", values=tuple(ids[i : i + routing_rules.MAX_FORMS])
            )
            added.append(
                routing_rules.Rule(
                    id=uuid5(source.id, f"{person}:{i}").hex,
                    name=f"{name} · form assignment"[:60],
                    give_to=(person,),
                    when=(scope, condition),
                    strict=True,
                )
            )
    return added


async def apply(desk: LeadDesk, source: LeadSource, plan: Plan, forms: Any) -> list[str]:
    view = await desk.routing_view()
    if view.revision != plan.revision:
        raise DeskError(409, "Lead rules changed while you were setting up. Review them again.")
    added = rules_for(source, plan, forms)
    # Replace only this wizard's rules. Leave other Pages and manually written rules intact.
    previous = set(source.config.get("wizard_rules") or ())
    kept = [rule for rule in view.rules if rule.id not in previous]
    if len(added) + len(kept) > routing_rules.MAX_RULES:
        raise DeskError(422, "This setup would exceed your workspace's 30 lead rules.")
    await desk.save_routing(
        routing_rules.RoutingCommand(
            expected_revision=view.revision,
            rules=tuple(added + kept),
            value_answer=view.value_answer,
        )
    )
    return [rule.id for rule in added if rule.id]
