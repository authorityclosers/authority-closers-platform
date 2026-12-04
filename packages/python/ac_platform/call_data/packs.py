"""Tenant-scoped extraction selection; a pack never enables a provider or pipeline.

The empty allowlist is the default. Only linked leads in explicitly listed tenants
use buyer requirements. Generic fact reads/decisions keep their base taxonomy;
buyer objects are projected exclusively by lead_desk.buyer_call_review.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any
from uuid import UUID

from ac_platform.call_data import extraction, taxonomy
from ac_platform.call_data.buyer_requirements import BUYER_TYPES, PACK_VERSION, from_call

CONFIG_KEY = "buyer_requirements"
BUYER_KEYS = frozenset(kind.key for kind in BUYER_TYPES)
COMBINED_VERSION = "call-taxonomy/2+buyer/1"


def validate_config(raw: object) -> dict[str, Any]:
    if raw is None:
        return {"tenant_ids": []}
    if not isinstance(raw, dict) or set(raw) != {"tenant_ids"}:
        raise ValueError("buyer_requirements_shape")
    tenants = raw["tenant_ids"]
    if not isinstance(tenants, list) or len(tenants) > 100:
        raise ValueError("buyer_requirements_tenants")
    try:
        checked = [str(UUID(value)) for value in tenants if isinstance(value, str)]
    except ValueError:
        raise ValueError("buyer_requirements_tenants") from None
    if len(checked) != len(tenants) or len(set(checked)) != len(checked):
        raise ValueError("buyer_requirements_tenants")
    return {"tenant_ids": sorted(checked)}


def object_version(type_key: str) -> str:
    return PACK_VERSION if type_key in BUYER_KEYS else taxonomy.TAXONOMY_VERSION


@dataclass(frozen=True, slots=True)
class Selection:
    buyer: bool = False

    @property
    def types(self) -> Mapping[str, taxonomy.ObjectType]:
        if not self.buyer:
            return taxonomy.TYPES
        return MappingProxyType({**taxonomy.TYPES, **{kind.key: kind for kind in BUYER_TYPES}})

    @property
    def version(self) -> str:
        return COMBINED_VERSION if self.buyer else taxonomy.TAXONOMY_VERSION

    def extraction_types(self, pipeline: str) -> tuple[taxonomy.ObjectType, ...]:
        base = taxonomy.FAST_TYPES if pipeline == "fast" else taxonomy.DEEP_EXTRACT_TYPES
        return (*base, *BUYER_TYPES) if self.buyer else base

    def provenance(self, pipeline: str) -> dict[str, Any]:
        schema = extraction.response_schema(self.extraction_types(pipeline))
        return {
            "taxonomy": self.version,
            "packs": [PACK_VERSION] if self.buyer else [],
            "schema_sha256": hashlib.sha256(
                json.dumps(schema, sort_keys=True, separators=(",", ":")).encode()
            ).hexdigest(),
        }

    def validate_response(
        self,
        raw: object,
        segments: Sequence[extraction.Segment],
        *,
        pipeline: str,
        withheld: frozenset[str],
    ) -> tuple[list[extraction.Draft], dict[str, int]]:
        drafts, dropped = extraction.validate_response(
            raw, segments, types=self.extraction_types(pipeline), withheld=withheld
        )
        kept = []
        for draft in drafts:
            if draft.type_key in BUYER_KEYS:
                checked = from_call(
                    {
                        "facts": [
                            {
                                "type": draft.type_key,
                                "value": draft.value,
                                "confidence": draft.confidence,
                                "basis": draft.basis,
                                "segments": [e["segment_id"] for e in draft.evidence],
                            }
                        ]
                    },
                    segments,
                    withheld=withheld,
                )
                if not checked.candidates:
                    dropped["buyer_requirement_invalid"] = (
                        dropped.get("buyer_requirement_invalid", 0) + 1
                    )
                    continue
            kept.append(draft)
        return kept, dropped


def select(config: Mapping[str, Any], tenant_id: UUID, lead_id: UUID | None) -> Selection:
    # Settings are validated when read, but malformed direct callers also fail closed.
    try:
        tenants = validate_config(config.get(CONFIG_KEY))["tenant_ids"]
    except ValueError:
        return Selection()
    return Selection(buyer=lead_id is not None and str(tenant_id) in tenants)
