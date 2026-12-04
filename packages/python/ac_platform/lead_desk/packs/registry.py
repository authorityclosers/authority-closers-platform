"""Versioned content from the owner's industry-packs/1 manifest.

The registry references existing journey profiles. Choosing a pack does not install
stages or alter call analysis; those continue through their existing reviewed flows.
Versions are immutable so older settings and values remain readable after upgrades.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from functools import cache
from importlib.resources import files
from types import MappingProxyType
from typing import Final, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from ac_platform.lead_desk.journey.templates import TEMPLATE_IDS
from ac_platform.tenancy.roles import ORG_ROLES

VERSION: Final = 1
FieldType = Literal[
    "text",
    "number",
    "money_inr",
    "percent",
    "select",
    "multi_select",
    "tags",
    "date",
    "datetime",
    "yes_no",
    "phone",
    "link_project",
    "select_dynamic",
]
Feature = Literal[
    "buyer_profile",
    "buyer_score",
    "projects",
    "site_visits",
    "portals",
    "project_performance",
    "real_estate_call_ai",
    "project_whatsapp_routing",
]
FEATURES: Final[tuple[Feature, ...]] = (
    "buyer_profile",
    "buyer_score",
    "projects",
    "site_visits",
    "portals",
    "project_performance",
    "real_estate_call_ai",
    "project_whatsapp_routing",
)


class FieldDefinition(BaseModel):
    """Shared contract for seeded and workspace-defined fields, never untyped JSON."""

    model_config = ConfigDict(extra="forbid", frozen=True, str_strip_whitespace=True)
    key: str = Field(
        min_length=1, max_length=100, pattern=r"^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$"
    )
    label: str = Field(min_length=1, max_length=120)
    type: FieldType
    group: str = Field(default="Details", min_length=1, max_length=80)
    options: tuple[str, ...] = Field(default=(), max_length=200)
    subtypes: tuple[str, ...] = ()
    sensitive: bool = False
    # Empty: every organisation role. Owners/admins always retain field administration.
    visible_to: tuple[str, ...] = ()
    archived: bool = False
    evidence: str = ""

    @model_validator(mode="after")
    def valid(self) -> Self:
        if self.type in {"select", "multi_select"} and not self.options:
            raise ValueError("A choice field needs options.")
        if self.options and self.type not in {"select", "multi_select", "select_dynamic"}:
            raise ValueError("Only choice fields have options.")
        if any(not v or len(v) > 120 for v in self.options) or len(set(self.options)) != len(
            self.options
        ):
            raise ValueError("Options must be distinct, nonempty and at most 120 characters.")
        if any(role not in ORG_ROLES for role in self.visible_to):
            raise ValueError("Choose organisation roles for field visibility.")
        if len(set(self.visible_to)) != len(self.visible_to):
            raise ValueError("Choose each role once.")
        return self

    def visible(self, role: str) -> bool:
        return not self.archived and (
            not self.visible_to or role in (*self.visible_to, "owner", "admin")
        )

    def can_export(self, role: str) -> bool:
        return self.visible(role) and not self.sensitive


class Subtype(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    id: str
    name: str
    note: str


class Words(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    lead: str
    leads: str
    appointment: str
    appointment_done: str
    won: str
    value: str
    product: str


class _SeedPack(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    id: str
    name: str
    icon: str
    subtypes: tuple[Subtype, ...]
    stage_profile: str
    words: Words
    stages: dict[str, tuple[str, ...]]
    lost_reasons: tuple[str, ...]
    fields: tuple[FieldDefinition, ...]
    sources: tuple[str, ...]
    features: tuple[str, ...]
    call_facts: tuple[str, ...]
    evidence: str


@dataclass(frozen=True, slots=True)
class Pack:
    id: str
    version: int
    name: str
    icon: str
    subtypes: tuple[Subtype, ...]
    stage_profiles: Mapping[str, str]
    words: Words
    fields: tuple[FieldDefinition, ...]
    stages: Mapping[str, tuple[str, ...]]
    lost_reasons: tuple[str, ...]
    sources: tuple[str, ...]
    feature_notes: tuple[str, ...]
    call_facts: tuple[str, ...]
    evidence: str

    def fields_for(self, subtype: str | None) -> tuple[FieldDefinition, ...]:
        self.require_subtype(subtype)
        return tuple(f for f in self.fields if not f.subtypes or subtype in f.subtypes)

    def require_subtype(self, subtype: str | None) -> None:
        if subtype not in {s.id for s in self.subtypes}:
            raise ValueError("Choose a sub-type for this business.")

    def enabled(self, feature: Feature) -> bool:
        return self.id == "real_estate" and feature in FEATURES


def build(raw: Mapping[str, object], version: int) -> Mapping[str, Pack]:
    """Validate a whole seed before making any pack available."""
    seeds = raw.get("packs")
    if not isinstance(seeds, list) or not seeds or version < 1:
        raise ValueError("Invalid pack registry.")
    packs: dict[str, Pack] = {}
    for item in seeds:
        seed = _SeedPack.model_validate(item)
        if seed.id in packs or seed.stage_profile not in TEMPLATE_IDS:
            raise ValueError("Duplicate pack or unknown stage profile.")
        subtypes = seed.subtypes
        # The owner explicitly keeps the existing automotive profile under Other
        # (§8), although the machine manifest omitted those two chips.
        if seed.id == "other" and not subtypes:
            subtypes = (
                Subtype(id="general", name="Anything else", note="Use your own fields and stages."),
                Subtype(
                    id="automotive",
                    name="Cars and bikes",
                    note="Use the existing automotive stages.",
                ),
            )
        subtype_ids = {s.id for s in subtypes}
        if len(subtype_ids) != len(subtypes) or not subtype_ids:
            raise ValueError("Each pack needs distinct sub-types.")
        if len({f.key for f in seed.fields}) != len(seed.fields):
            raise ValueError("Field keys must be unique within a pack.")
        if any(not set(f.subtypes) <= subtype_ids for f in seed.fields):
            raise ValueError("A field names an unknown sub-type.")
        profiles = {s.id: seed.stage_profile for s in subtypes}
        if seed.id == "other":
            profiles["automotive"] = "automotive"
        packs[seed.id] = Pack(
            id=seed.id,
            version=version,
            name=seed.name,
            icon=seed.icon,
            subtypes=subtypes,
            stage_profiles=MappingProxyType(profiles),
            words=seed.words,
            fields=tuple(
                f.model_copy(update={"key": f"pack.{seed.id}.{f.key}"}) for f in seed.fields
            ),
            stages=MappingProxyType(seed.stages),
            lost_reasons=seed.lost_reasons,
            sources=seed.sources,
            feature_notes=seed.features,
            call_facts=seed.call_facts,
            evidence=seed.evidence,
        )
    return MappingProxyType(packs)


@cache
def registry(version: int = VERSION) -> Mapping[str, Pack]:
    if version != 1:
        raise ValueError("This pack version is unavailable; existing data has been preserved.")
    raw = json.loads(files(__package__).joinpath("industry-packs-v1.json").read_text())
    return build(raw, version)


def pack(pack_id: str, version: int = VERSION) -> Pack:
    try:
        return registry(version)[pack_id]
    except KeyError:
        raise ValueError("Choose a known business type.") from None


def feature_enabled(
    pack_id: str | None,
    version: int,
    feature: Feature,
    overrides: Mapping[Feature, bool],
    *,
    legacy: bool,
) -> bool:
    """No selection preserves the caller's existing behavior exactly."""
    if pack_id is None:
        return legacy
    selected = pack(pack_id, version)
    return overrides.get(feature, selected.enabled(feature))
