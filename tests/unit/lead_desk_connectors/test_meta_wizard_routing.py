from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest

from ac_platform.lead_desk import routing, routing_rules
from ac_platform.lead_desk.connectors import meta, meta_wizard, meta_wizard_routing
from ac_platform.lead_desk.store import DeskError


def source() -> Any:
    return SimpleNamespace(id=uuid4(), label="Example Homes", config={"page_id": "12345"})


def test_whole_page_rule_takes_future_forms_but_only_on_that_page() -> None:
    first, second = uuid4(), uuid4()
    plan = meta_wizard_routing.Plan(mode="team", revision=0, people=(first, second))
    rows = meta_wizard_routing.rules_for(source(), plan, "all")
    rule = routing_rules.pure(rows)[0][1]
    assert routing.matches(rule, routing.LeadFacts(meta_page="12345", form="99999"))
    assert not routing.matches(rule, routing.LeadFacts(meta_page="54321", form="99999"))
    assert not routing.matches(rule, routing.LeadFacts(source="webhook"))


def test_form_assignment_stays_with_the_named_salesperson_on_leave() -> None:
    person = uuid4()
    plan = meta_wizard_routing.Plan(mode="forms", revision=0, by_form={"11111": person})
    rows = meta_wizard_routing.rules_for(source(), plan, ["11111"])
    rule = routing_rules.pure(rows)[0][1]
    lead = routing_rules.facts(
        source="meta",
        city=None,
        language=None,
        interest=None,
        value_answer=None,
        payload={"meta": {"page_id": "12345", "form_id": "11111"}},
    )
    decision = routing.decide(lead, [rule], [routing.Seat(person, "Asha", False, 5, 5)])
    assert decision.person_id == person
    with pytest.raises(DeskError):
        meta_wizard_routing.rules_for(source(), plan, ["11111", "22222"])


def test_form_delivery_toggle_and_undo_keep_the_page_policy() -> None:
    paused = meta_wizard.delivery({"forms": "all"}, "12345", enabled=False)
    assert not meta.wants_page_form(paused, "12345")
    assert meta.wants_page_form(paused, "99999")
    restored = meta_wizard.delivery(paused, "12345", enabled=True)
    assert restored["forms"] == "all"
    assert meta.wants_page_form(restored, "12345")
    off = meta_wizard.delivery({"forms": ["12345"]}, "12345", enabled=False)
    assert not meta.wants_page_form(off, "12345")
    assert not meta.wants_page_form(off, "99999")
    assert meta_wizard.delivery(off, "12345", enabled=True)["forms"] == ["12345"]


@pytest.mark.asyncio
async def test_saving_a_page_plan_preserves_the_other_workspaces_rules() -> None:
    person = uuid4()
    previous = routing_rules.Rule(id="before", name="Old plan", give_to=(person,))
    manual = routing_rules.Rule(id="manual", name="Other rule", give_to=(person,))
    src = source()
    src.config["wizard_rules"] = [previous.id]
    commands: list[routing_rules.RoutingCommand] = []

    async def read() -> Any:
        return SimpleNamespace(revision=2, rules=(previous, manual), value_answer="price")

    async def save(command: routing_rules.RoutingCommand) -> None:
        commands.append(command)

    desk: Any = SimpleNamespace(routing_view=read, save_routing=save)
    plan = meta_wizard_routing.Plan(mode="one", revision=2, people=(person,))
    rule_ids = await meta_wizard_routing.apply(desk, src, plan, "all")
    assert [rule.id for rule in commands[0].rules] == [rule_ids[0], manual.id]
    assert commands[0].value_answer == "price"
    with pytest.raises(DeskError, match="Lead rules changed"):
        await meta_wizard_routing.apply(desk, src, plan.model_copy(update={"revision": 1}), "all")


def test_one_salesperson_plan_holds_leads_when_the_saved_person_has_left() -> None:
    person, other = uuid4(), uuid4()
    plan = meta_wizard_routing.Plan(mode="one", revision=0, people=(person,))
    rules = routing_rules.pure(meta_wizard_routing.rules_for(source(), plan, "all"))
    active = routing.Rule((), (other,), every=True)
    lead = routing.LeadFacts(meta_page="12345", form="11111")
    decision = routing.decide(
        lead, [rules[0][1], active], [routing.Seat(other, "Other", True, 0, None)]
    )
    assert decision.rule == 1
    assert decision.person_id is None
    assert "no longer" in decision.why
