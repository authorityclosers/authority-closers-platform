"""Routing rules, saved and used (owner, 27 Oct 2026: lead rules should be "smarter, more
intelligent"; the leads setup audit found ``routing.py`` built but never wired).

A rule says **when** a new lead matches all its conditions, **give it to** one person or a group
in turn, within their limits. A group can instead split the leads by percent (``shares``, owner,
Wise Life, 19 Nov 2026), and a rule with no conditions is for every new lead. Conditions read what
a lead carries: its source (Google Ads lead forms apart from website forms), city, language,
product, the lead form it came through (``form``, by the form's id, so a Page's hiring form and
sales form can go to different people), one form answer, or its value: the answer the organisation
names as the value, read as a rupee band ("₹60,000 – ₹1,00,000", "2L+"). Rules are tried top to
bottom, and the first that can give the lead out does; a rule whose people are all away or at
their limit is passed over, and the lead's reason says so. A lead no rule gives out goes by the
lead rules as before (``allocation``). A returning lead still goes back to its seller first.

The rules live in the workspace's Lead Desk settings (``routing_rules``, under the same
revision as the other settings). ``routing.py`` decides; this module stores, checks, reads
a lead's facts and answers the API (journey/http.py):

    GET  /v1/lead-desk/routing-rules        the rules, the sources, the sellers
    PUT  /v1/lead-desk/routing-rules        replace them all (expected_revision)
    POST /v1/lead-desk/routing-rules/try    where a lead like this would go now, and why
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from typing import Any, Literal
from uuid import UUID, uuid4

from pydantic import Field, field_validator, model_validator

from ac_platform.lead_desk import routing
from ac_platform.lead_desk.contracts import SCHEMA, Command, Model
from ac_platform.lead_desk.facets import facets, value_band
from ac_platform.lead_desk.journey import pipelines

KEY = "routing_rules"
VALUE_KEY = "routing_value_answer"
MAX_RULES = 30
MAX_FORMS = 100
MAX_WORDS = 20
FORM_ID = re.compile(r"[0-9]{1,40}")
GOOGLE_ADS_LABEL = "Google Ads"


class Condition(Model):
    """One test on a new lead. ``source``, ``city``, ``language`` and ``interest`` match any
    of ``values``; ``form`` matches the lead form's id against ``values`` (Meta or Google Ads
    form ids); ``answer`` matches the form answer ``key`` against ``values``; ``value``
    compares the lead's value band (``op`` with ``low`` and/or ``high``, in rupees)."""

    field: Literal["source", "city", "language", "interest", "form", "answer", "value", "meta_page"]
    # Up to 20 words; a form condition may name up to MAX_FORMS forms.
    values: tuple[str, ...] = Field(default=(), max_length=MAX_FORMS)
    key: str | None = Field(default=None, max_length=80)
    op: Literal["at_least", "below", "between"] | None = None
    low: int | None = Field(default=None, ge=0)
    high: int | None = Field(default=None, ge=0)

    @field_validator("values")
    @classmethod
    def _clean(cls, values: tuple[str, ...]) -> tuple[str, ...]:
        return tuple(" ".join(value.split())[:120] for value in values if value.strip())

    @model_validator(mode="after")
    def _complete(self) -> Condition:
        if self.field == "value":
            needs = {
                "at_least": (self.low,),
                "below": (self.high,),
                "between": (self.low, self.high),
            }
            if self.op is None or any(item is None for item in needs[self.op]):
                raise ValueError("Give the value's amount.")
            if self.op == "between" and (self.low or 0) > (self.high or 0):
                raise ValueError("The lower amount comes first.")
            return self
        if not self.values:
            raise ValueError("Pick at least one value for each condition.")
        if self.field != "form" and len(self.values) > MAX_WORDS:
            raise ValueError("Pick at most 20 values for a condition.")
        if self.field in {"form", "meta_page"} and any(
            not FORM_ID.fullmatch(value) for value in self.values
        ):
            raise ValueError("Pick the forms from the list.")
        if self.field == "answer" and not (self.key or "").strip():
            raise ValueError("Pick the form question.")
        if self.field == "source" and any(value not in pipelines.SOURCES for value in self.values):
            raise ValueError("Pick the lead sources from the list.")
        return self


class Rule(Model):
    id: str | None = Field(default=None, max_length=40)
    name: str = Field(default="", max_length=60)
    enabled: bool = True
    # None: every new lead.
    when: tuple[Condition, ...] = Field(default=(), max_length=6)
    # One person, or a group taking turns in this order.
    give_to: tuple[UUID, ...] = Field(min_length=1, max_length=30)
    # A split by percent instead of turns: one share per person in ``give_to``, adding up
    # to 100; a share of 0 gets none. Empty: the group takes turns.
    shares: tuple[int, ...] = Field(default=(), max_length=30)
    strict: bool = False

    @model_validator(mode="after")
    def _split(self) -> Rule:
        if self.strict and (
            len(self.give_to) != 1
            or self.shares
            or not ({"form", "meta_page"} <= {condition.field for condition in self.when})
        ):
            raise ValueError("A fixed form assignment needs one salesperson and a Page.")
        if not self.shares:
            return self
        if len(self.shares) != len(self.give_to):
            raise ValueError("Give each person in the split a share.")
        if any(share < 0 or share > 100 for share in self.shares):
            raise ValueError("Each share is between 0 and 100 percent.")
        if sum(self.shares) != 100:
            raise ValueError("The shares add up to 100 percent.")
        if len(set(self.give_to)) != len(self.give_to):
            raise ValueError("Name each person in the split once.")
        return self


class RoutingCommand(Command):
    expected_revision: int = Field(ge=0)
    rules: tuple[Rule, ...] = Field(default=(), max_length=MAX_RULES)
    # The form question whose answer is a lead's value (a facet key); None: no value rules.
    value_answer: str | None = Field(default=None, max_length=80)


class Person(Model):
    person_id: UUID
    name: str
    available: bool
    on_leave: bool = False
    open_leads: int
    max_open: int | None


class Question(Model):
    """A form question recent leads answered (a facet key), for an "answer is" condition
    or as the value answer, with a few of its answers."""

    key: str
    label: str
    answered: int
    examples: tuple[str, ...]


class FormChoice(Model):
    """A lead form a condition can name: a Meta form of a connected Page (by its saved list
    of forms) or a Google Ads lead form seen on recent leads."""

    id: str
    name: str
    # Meta's word (ACTIVE, ARCHIVED, ...); empty when unknown.
    status: str = ""
    # Leads Meta holds for the form; None when unknown.
    leads: int | None = None
    page_id: str | None = None
    page_name: str


class RoutingView(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    revision: int
    rules: tuple[Rule, ...]
    value_answer: str | None
    # Sources a condition can name, with their words (Lead stages uses the same list).
    sources: dict[str, str]
    # Sellers a rule can give leads to; a rule naming someone no longer here passes them by.
    people: tuple[Person, ...]
    # What recent leads' forms asked, most answered first.
    questions: tuple[Question, ...] = ()
    # The workspace's lead forms a "form is" condition can name, Page by Page.
    forms: tuple[FormChoice, ...] = ()
    can_edit: bool


class TryLead(Model):
    """A made-up new lead: where it would go now, and why (nothing is saved)."""

    source: str | None = Field(default=None, max_length=40)
    city: str | None = Field(default=None, max_length=120)
    language: str | None = Field(default=None, max_length=40)
    interest: str | None = Field(default=None, max_length=200)
    value: str | None = Field(default=None, max_length=80)
    # The lead form's id, for a "form is" condition.
    form: str | None = Field(default=None, max_length=40)
    meta_page: str | None = Field(default=None, max_length=40)
    answers: dict[str, str] = Field(default_factory=dict, max_length=30)


class TryView(Model):
    person_id: UUID | None
    name: str | None
    # 1 for the first rule; None when the lead rules would decide.
    rule: int | None
    rule_name: str | None
    why: str
    passed_over: tuple[str, ...] = ()


def stored(config: Mapping[str, Any]) -> tuple[Rule, ...]:
    """The saved rules, read leniently: a rule that no longer reads is left out."""
    found: list[Rule] = []
    for item in config.get(KEY) or ():
        try:
            found.append(Rule.model_validate(item))
        except ValueError:
            continue
    return tuple(found)


def pure(rules: Iterable[Rule]) -> tuple[tuple[Rule, routing.Rule], ...]:
    """The switched-on rules, as ``routing.py`` decides with them."""
    made: list[tuple[Rule, routing.Rule]] = []
    for rule in rules:
        if not rule.enabled:
            continue
        conditions: list[routing.Condition] = []
        for item in rule.when:
            if item.field == "value" and item.op is not None:
                conditions.append(routing.ValueIs(item.op, low=item.low, high=item.high))
            elif item.field == "answer" and item.key:
                conditions.append(routing.AnswerIn(item.key, item.values))
            elif item.field in {"source", "city", "language", "interest", "form", "meta_page"}:
                conditions.append(routing.FieldIn(item.field, item.values))
        made.append(
            (
                rule,
                routing.Rule(
                    tuple(conditions),
                    rule.give_to,
                    rule.shares,
                    rule.id,
                    every=not rule.when,
                    strict=rule.strict,
                ),
            )
        )
    return tuple(made)


def lead_source(source: str | None, label: str | None) -> str | None:
    """A lead's source as a condition reads it: Google Ads lead forms apart from forms."""
    if source == "webhook" and (label or "").startswith(GOOGLE_ADS_LABEL):
        return "google_ads"
    return source


def lead_form(payload: Mapping[str, Any] | None) -> str | None:
    """The id of the lead form a lead came through: Meta's ``meta.form_id`` or the Google Ads
    lead form's ``google_ads.form_id`` (kept as text, so 1 and "1" are the same form)."""
    for part in ("meta", "google_ads"):
        details = (payload or {}).get(part)
        value = details.get("form_id") if isinstance(details, Mapping) else None
        if isinstance(value, (str, int)) and not isinstance(value, bool) and str(value).strip():
            return str(value).strip()
    return None


def facts(
    *,
    source: str | None,
    source_label: str | None = None,
    city: str | None,
    language: str | None,
    interest: str | None,
    payload: Mapping[str, Any] | None,
    value_answer: str | None,
    value: str | None = None,
    form: str | None = None,
    meta_page: str | None = None,
    form_names: Mapping[str, str] | None = None,
) -> routing.LeadFacts:
    """What a rule reads of a lead: never its name, number or free text. ``form`` overrides
    the form id read from the payload (a try); ``form_names`` maps form ids to names for
    the reason's words."""
    form_id = (form or "").strip() or lead_form(payload)
    answers = {item.key: item.value for item in facets(payload or {})}
    raw = value if value is not None else (answers.get(value_answer) if value_answer else None)
    details = (payload or {}).get("meta")
    page_id = details.get("page_id") if isinstance(details, Mapping) else None
    return routing.LeadFacts(
        meta_page=meta_page or (str(page_id) if page_id and source == "meta" else None),
        value=value_band(raw) if raw else None,
        answers=answers,
        source=lead_source(source, source_label),
        city=city,
        language=language,
        interest=interest,
        form=form_id,
        form_name=(form_names or {}).get(form_id) if form_id else None,
    )


def seats(people: Sequence[Any], exclude: Iterable[UUID] = ()) -> tuple[routing.Seat, ...]:
    """The team as rules see it; someone excluded (the lead's current owner) has no room."""
    out = frozenset(exclude)
    return tuple(
        routing.Seat(
            person_id=state.person_id,
            name=state.name,
            available=state.available and state.person_id not in out,
            open_leads=state.open_leads,
            cap=state.max_open,
            last_given_at=state.last_assigned_at,
        )
        for state in people
    )


def split_keys(config: Mapping[str, Any]) -> tuple[str, ...]:
    """The ids of the switched-on split rules, whose leads given so far the split counts."""
    return tuple(rule.id for rule, made in pure(stored(config)) if made.shares and rule.id)


def decide(
    config: Mapping[str, Any],
    lead_facts: routing.LeadFacts,
    team: Sequence[routing.Seat],
    given: Mapping[str, Mapping[UUID, int]] | None = None,
) -> tuple[routing.Decision, str | None] | None:
    """The routing decision for a lead, with the rule's name; None when no rule is on.
    ``given``: per split rule's id, the leads it gave each person so far."""
    rules = pure(stored(config))
    if not rules:
        return None
    decision = routing.decide(lead_facts, [rule for _, rule in rules], team, given)
    name = rules[decision.rule - 1][0].name if decision.rule else None
    return decision, name


def questions(payloads: Iterable[Mapping[str, Any] | None]) -> tuple[Question, ...]:
    """The form questions in these leads' answers, most answered first, with up to six of
    their most common answers each (choices only: ``facets`` leaves out free text)."""
    labels: dict[str, str] = {}
    answered: Counter[str] = Counter()
    answers: dict[str, Counter[str]] = {}
    for payload in payloads:
        for item in facets(payload or {}):
            labels.setdefault(item.key, item.label)
            answered[item.key] += 1
            answers.setdefault(item.key, Counter())[item.value] += 1
    return tuple(
        Question(
            key=key,
            label=labels[key],
            answered=count,
            examples=tuple(value for value, _ in answers[key].most_common(6)),
        )
        for key, count in answered.most_common(30)
    )


def forms_of_pages(pages: Iterable[tuple[str, str, Mapping[str, Any]]]) -> tuple[FormChoice, ...]:
    """The forms each connected Meta Page last listed (``form_list``), as (page id, page name,
    source config); a Page taken off (removed) lists none. Active forms come first."""
    found: dict[str, FormChoice] = {}
    for page_id, page_name, config in pages:
        if config.get("removed") is True or not isinstance(config.get("form_list"), list):
            continue
        for item in config["form_list"]:
            if not isinstance(item, Mapping) or not item.get("id"):
                continue
            form_id = str(item["id"])[:40]
            found.setdefault(
                form_id,
                FormChoice(
                    id=form_id,
                    name=str(item.get("name") or form_id)[:200],
                    status=str(item.get("status") or "")[:40],
                    leads=item["leads"] if isinstance(item.get("leads"), int) else None,
                    page_id=page_id or None,
                    page_name=page_name,
                ),
            )
    return tuple(sorted(found.values(), key=lambda form: form.status == "ARCHIVED"))


def google_forms(payloads: Iterable[Mapping[str, Any] | None]) -> tuple[FormChoice, ...]:
    """The Google Ads lead forms recent leads came through (Google's webhook names the id
    only), most leads first."""
    seen: Counter[str] = Counter()
    for payload in payloads:
        details = (payload or {}).get("google_ads")
        form_id = details.get("form_id") if isinstance(details, Mapping) else None
        if isinstance(form_id, (str, int)) and FORM_ID.fullmatch(str(form_id).strip()):
            seen[str(form_id).strip()] += 1
    return tuple(
        FormChoice(
            id=form_id,
            name=f"Google Ads form {form_id}",
            leads=count,
            page_name=GOOGLE_ADS_LABEL,
        )
        for form_id, count in seen.most_common(MAX_FORMS)
    )


def view(
    config: Mapping[str, Any],
    revision: int,
    people: Sequence[Any],
    *,
    questions: Sequence[Question] = (),
    forms: Sequence[FormChoice] = (),
    can_edit: bool,
) -> RoutingView:
    return RoutingView(
        revision=revision,
        rules=stored(config),
        value_answer=config.get(VALUE_KEY),
        sources=dict(pipelines.SOURCES),
        people=tuple(
            Person(
                person_id=state.person_id,
                name=state.name,
                available=state.available,
                on_leave=state.on_leave,
                open_leads=state.open_leads,
                max_open=state.max_open,
            )
            for state in people
        ),
        questions=tuple(questions),
        forms=tuple(forms),
        can_edit=can_edit,
    )


def saved(command: RoutingCommand, people: Iterable[UUID]) -> dict[str, Any]:
    """The rules as stored: every rule with an id, and only sellers of this workspace."""
    known = frozenset(people)
    rules: list[dict[str, Any]] = []
    for rule in command.rules:
        strangers = [person for person in rule.give_to if person not in known]
        if strangers:
            raise ValueError("A rule names someone who isn't a seller here. Reload the page.")
        rules.append(
            rule.model_copy(update={"id": rule.id or uuid4().hex[:12]}).model_dump(mode="json")
        )
    return {KEY: rules, VALUE_KEY: (command.value_answer or "").strip() or None}


__all__ = [
    "KEY",
    "VALUE_KEY",
    "Condition",
    "FormChoice",
    "Person",
    "Question",
    "Rule",
    "RoutingCommand",
    "RoutingView",
    "TryLead",
    "TryView",
    "decide",
    "facts",
    "forms_of_pages",
    "google_forms",
    "lead_form",
    "lead_source",
    "questions",
    "saved",
    "seats",
    "split_keys",
    "stored",
    "view",
]
