"""A provider's answer belongs to the workspace that made the request."""

from dataclasses import replace
from uuid import uuid4

import pytest
from fastapi import HTTPException, Request

from ac_platform.kernel.authz import ActorContext
from ac_platform.lead_desk.sender import require_same


def test_headerless_request_cannot_switch_company_or_person_between_transactions() -> None:
    request = Request({"type": "http", "headers": []})
    actor = ActorContext(person_id=uuid4(), session_id=uuid4(), tenant_id=uuid4())
    require_same(request, actor)
    for other in (replace(actor, tenant_id=uuid4()), replace(actor, person_id=uuid4())):
        with pytest.raises(HTTPException) as refused:
            require_same(request, other)
        assert refused.value.status_code == 425
    require_same(request, actor)
