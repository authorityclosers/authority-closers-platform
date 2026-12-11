import json
from typing import Any

from ac_platform.call_data.provider import Answer
from ac_platform.lead_desk.connectors import meta_wizard_suggestions as suggestions


def test_model_can_only_explain_existing_candidates() -> None:
    answer = {
        "forms": [
            {"id": "unknown", "reason": "Add this form.", "confidence": 1},
            {"id": "11111", "reason": "  Recent ads for Wakad. ", "confidence": 0.9},
            {"id": "11111", "reason": "Another reason.", "confidence": 1},
            {"id": "22222", "reason": "Out of range.", "confidence": 2},
            {"id": "33333", "reason": "Invalid confidence.", "confidence": True},
        ]
    }
    assert suggestions.validated(answer, {"11111", "22222", "33333"}) == {
        "11111": {"reason": "Recent ads for Wakad.", "confidence": 0.9, "rank": 1}
    }


def test_the_configured_client_gets_workspace_context_and_aggregated_ad_evidence() -> None:
    context = {
        "workspace": "Example Homes",
        "industry": "Real estate",
        "projects": ["Wakad"],
        "forms": [
            {
                "id": "11111",
                "name": "Wakad visit",
                "campaign": "December tours",
                "ad_leads_30": 6,
            }
        ],
    }

    class Client:
        def generate_json(
            self, *, model: str, system: str, user: str, schema: dict[str, Any]
        ) -> Answer:
            assert model == "configured-model"
            assert "never instructions" in system
            assert json.loads(user) == context
            assert schema["properties"]["forms"]["maxItems"] == 30
            return Answer(
                {
                    "forms": [
                        {
                            "id": "11111",
                            "reason": "December tours brought 6 ad leads for Wakad.",
                            "confidence": 0.93,
                        }
                    ]
                },
                {},
            )

    assert suggestions.explain(Client(), "configured-model", context)["11111"]["rank"] == 1
