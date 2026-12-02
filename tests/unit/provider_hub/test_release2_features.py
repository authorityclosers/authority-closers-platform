"""Portable routed extraction preserves the default native schema and validators."""

from ac_platform.call_data import extraction, taxonomy
from ac_platform.provider_hub import features


def test_routed_schema_is_strict_without_mutating_native_schema_or_null_meaning() -> None:
    native = extraction.response_schema(taxonomy.FAST_TYPES)
    portable = features.analysis_schema()
    assert "additionalProperties" not in native
    assert extraction.response_schema(taxonomy.FAST_TYPES) == native
    value = portable["properties"]["facts"]["items"]["properties"]["value"]
    assert value["additionalProperties"] is False
    assert set(value["required"]) == set(value["properties"])
    assert {"type": "null"} in value["properties"]["text"]["anyOf"]
    raw = {key: None for key in value["properties"]}
    raw["text"] = "A synthetic name"
    segments = [extraction.Segment("s1", "My name is A synthetic name", 0, 1000, "prospect")]
    drafts, dropped = extraction.validate_response(
        {
            "facts": [
                {
                    "type": "person.name",
                    "value": raw,
                    "confidence": 0.9,
                    "basis": "observed",
                    "segments": ["s1"],
                }
            ]
        },
        segments,
        types=taxonomy.FAST_TYPES,
    )
    assert len(drafts) == 1 and drafts[0].value == {"text": "A synthetic name"} and not dropped
