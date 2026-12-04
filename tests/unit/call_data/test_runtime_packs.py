"""Tenant opt-in is independent of provider activation and never generic profile writes."""

from uuid import uuid4

import pytest

from ac_platform.call_data import packs, policy, taxonomy
from ac_platform.call_data.settings import SettingsError, validate
from tests.unit.call_data.test_buyer_requirements import SEGMENTS, fact


def test_selection_requires_an_explicit_tenant_and_linked_lead() -> None:
    tenant, lead = uuid4(), uuid4()
    default = validate({})
    assert default["buyer_requirements"] == {"tenant_ids": []}
    assert not packs.select(default, tenant, lead).buyer
    config = validate({"buyer_requirements": {"tenant_ids": [str(tenant)]}})
    assert config["fast"] == default["fast"] and config["deep"] == default["deep"]
    assert not packs.select(config, uuid4(), lead).buyer
    assert not packs.select(config, tenant, None).buyer
    selected = packs.select(config, tenant, lead)
    assert selected.buyer
    for pipeline, base in (("fast", taxonomy.FAST_TYPES), ("deep", taxonomy.DEEP_EXTRACT_TYPES)):
        assert packs.Selection().extraction_types(pipeline) == base
        assert set(t.key for t in selected.extraction_types(pipeline)) == {
            *(t.key for t in base),
            *packs.BUYER_KEYS,
        }
        assert selected.provenance(pipeline)["packs"] == ["buyer-requirements/1"]
        assert len(selected.provenance(pipeline)["schema_sha256"]) == 64
    assert len(selected.version) <= 32


@pytest.mark.parametrize(
    "raw",
    [
        True,
        {},
        {"tenant_ids": "all"},
        {"tenant_ids": [1]},
        {"tenant_ids": ["*"]},
        {"tenant_ids": [str(uuid4())], "enabled": True},
    ],
)
def test_invalid_opt_in_is_rejected_and_direct_selection_fails_closed(raw: object) -> None:
    with pytest.raises(SettingsError):
        validate({"buyer_requirements": raw})
    assert not packs.select({"buyer_requirements": raw}, uuid4(), uuid4()).buyer
    tenant = str(uuid4())
    with pytest.raises(SettingsError):
        validate({"buyer_requirements": {"tenant_ids": [tenant, tenant]}})


def test_buyer_values_remain_observed_review_only_and_generic_fact_defaults_stay_base() -> None:
    selected = packs.Selection(buyer=True)
    drafts, dropped = selected.validate_response(
        {
            "facts": [
                fact("bhk", {"text": "2 BHK"}),
                fact("budget", {"text": "impossible"}),
                fact("finance", {"enum": "loan_required"}, basis="inferred"),
            ]
        },
        SEGMENTS,
        pipeline="fast",
        withheld=frozenset(),
    )
    assert [d.type_key for d in drafts] == ["pack.real_estate.bhk"]
    assert dropped == {"buyer_requirement_invalid": 2}
    plans = policy.plan(drafts, lead={"name": None}, auto_filled={}, types=selected.types)
    assert [p.action for p in plans] == ["keep"]
    assert not policy.auto_fill_allowed(drafts[0], types=selected.types)
    assert taxonomy.get(drafts[0].type_key) is None  # generic reads/decisions exclude buyer packs


def test_deep_does_not_retract_unselected_pack_history() -> None:
    from ac_platform.call_data import deep

    old = deep.Current(
        uuid4(),
        "pack.real_estate.bhk",
        "2 BHK",
        {"text": "2 BHK"},
        [],
        0.5,
        "observed",
        1,
        "fast",
        None,
    )
    base = deep.plan_merge([], [old], lead=None, auto_filled={}, rejected=frozenset())
    assert base.retract == []
    selected = deep.plan_merge(
        [],
        [old],
        lead=None,
        auto_filled={},
        rejected=frozenset(),
        types=packs.Selection(buyer=True).types,
    )
    assert selected.retract == [old]
