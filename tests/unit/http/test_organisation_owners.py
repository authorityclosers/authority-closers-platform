"""Two or more owners in one organisation (owner, 25 Dec 2026): who may make one, who may
step down, what is refused, who is told, and what each role may read."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from ac_platform.identity.models import DeletionRequest, Person
from ac_platform.lead_desk.models import Lead
from ac_platform.organisations.owners_email import OWNERS_EVENT, OWNERS_ROUTE
from ac_platform.outbox.models import OutboxEvent
from ac_platform.tenancy.models import Membership
from tests.unit.http.test_organisation import call, state  # noqa: F401
from tests.unit.http.test_organisation_member_writes import (
    audits,
    deactivate,
    other_organisation_member,
    roles,
)
from tests.unit.http.test_workspaces import OTHER_TOKEN, workspace_state  # noqa: F401

NAME = "Alpha"


def set_role(state, person_id, role):  # noqa: F811
    with Session(state.engine) as db, db.begin():
        db.get(Membership, (state.tenant, person_id)).role = role


def close(state, person_id):  # noqa: F811
    """The person asked for the account to be deleted; the membership is still active."""
    with Session(state.engine) as db, db.begin():
        db.add(
            DeletionRequest(
                id=uuid4(),
                person_id=person_id,
                status="requested",
                requested_at=datetime.now(UTC),
            )
        )


def told(state):  # noqa: F811
    """Who each queued mail is for; the queue holds ids only."""
    with Session(state.engine) as db:
        rows = list(db.scalars(select(OutboxEvent).where(OutboxEvent.event_type == OWNERS_EVENT)))
        for row in rows:
            assert OWNERS_ROUTE.normalize_payload(row.payload) == row.payload
            assert "@" not in str(row.payload)
        return sorted(row.payload["recipient_person_id"] for row in rows)


async def add(state, person_id, *, name=NAME, key=None, **options):  # noqa: F811
    return await call(
        state,
        "POST",
        "/owners",
        body={"person_id": str(person_id), "confirm_name": name},
        key=key or uuid4(),
        **options,
    )


async def step_down(state, *, name=NAME, key=None, **options):  # noqa: F811
    return await call(
        state,
        "POST",
        "/owners/step-down",
        body={"confirm_name": name},
        key=key or uuid4(),
        **options,
    )


async def test_an_owner_makes_another_and_nobody_shrinks(state):  # noqa: F811
    key = uuid4()
    first = await add(state, state.member, name="  alpha ", key=key)
    assert first.status_code == 200, first.text
    assert first.json() == {
        "person_id": str(state.member),
        "name": "Fictional Rep",
        "owner_count": 2,
    }
    after = roles(state)
    assert after[state.person] == after[state.member] == ("owner", "active")
    assert after[state.other] == ("admin", "active")
    (event,) = audits(state)
    assert event.action == "organisation.owner_added"
    assert event.actor_person_id == state.person and event.resource_id == str(state.member)
    assert event.payload["before"] == {
        "owners": [str(state.person)],
        "target_role": "member",
    }
    assert set(event.payload["after"]["owners"]) == {str(state.person), str(state.member)}
    # The new owner and the one who did it are told, once each, also after a retry.
    both = sorted([str(state.person), str(state.member)])
    assert told(state) == both
    assert (await add(state, state.member, key=key)).json() == first.json()
    assert len(audits(state)) == 1 and told(state) == both
    # The same key never stands for another person or another command.
    assert (await add(state, state.other, key=key)).status_code == 409
    assert (await step_down(state, key=key)).status_code == 409


async def test_a_second_time_says_who_already_is_one(state):  # noqa: F811
    assert (await add(state, state.member)).status_code == 200
    again = await add(state, state.member)
    assert again.status_code == 409 and again.json()["code"] == "already_owner"
    assert again.json()["detail"] == "Fictional Rep is already an owner."
    assert (await add(state, state.person)).json()["code"] == "already_owner"
    assert len(audits(state)) == 1


@pytest.mark.parametrize("role", ["admin", "manager", "member", "viewer", "finance"])
async def test_nobody_but_an_owner_changes_owners(state, role):  # noqa: F811
    assert (await add(state, state.member)).status_code == 200
    set_role(state, state.other, role)
    before, events = roles(state), len(audits(state))
    answers = [
        await add(state, state.other, token=OTHER_TOKEN),
        await step_down(state, token=OTHER_TOKEN),
        await call(
            state,
            "POST",
            "/owner",
            body={"person_id": str(state.other), "confirm_name": NAME},
            key=uuid4(),
            token=OTHER_TOKEN,
        ),
    ]
    assert [answer.status_code for answer in answers] == [403, 403, 403]
    for method, body in (("PATCH", {"role": "member"}), ("DELETE", None)):
        answer = await call(
            state, method, f"/members/{state.member}", body=body, key=uuid4(), token=OTHER_TOKEN
        )
        assert answer.status_code in {403, 409}
    assert roles(state) == before and len(audits(state)) == events


@pytest.mark.parametrize(
    "target", ["unknown", "left", "wrong_org", "suspended", "unchecked", "closing"]
)
async def test_everyone_who_may_not_become_one_gets_the_same_answer(state, target):  # noqa: F811
    outsider = other_organisation_member(state)
    if target == "left":
        deactivate(state, state.member)
    elif target == "closing":
        close(state, state.member)
    elif target in {"suspended", "unchecked"}:
        with Session(state.engine) as db, db.begin():
            person = db.get(Person, state.member)
            if target == "suspended":
                person.status = "suspended"
            else:
                person.email_verified_at = None
    person_id = {"unknown": uuid4(), "wrong_org": outsider}.get(target, state.member)
    before = roles(state)
    for path in ("/owners", "/owner"):
        answer = await call(
            state,
            "POST",
            path,
            body={"person_id": str(person_id), "confirm_name": NAME},
            key=uuid4(),
        )
        assert answer.status_code == 404 and answer.json()["detail"] == "Member not found."
    assert roles(state) == before and audits(state) == [] and told(state) == []


async def test_the_name_is_typed_each_time(state):  # noqa: F811
    for answer in (await add(state, state.member, name="Alfa"), await step_down(state, name="x")):
        assert answer.status_code == 422
        assert answer.json()["detail"] == "Type the organisation's name to confirm."
    missing = await call(
        state, "POST", "/owners", body={"person_id": str(state.member)}, key=uuid4()
    )
    assert missing.status_code == 422
    assert audits(state) == []


async def test_stepping_down_leaves_an_owner_and_takes_the_powers_at_once(state):  # noqa: F811
    assert (await add(state, state.other)).status_code == 200
    key = uuid4()
    done = await step_down(state, key=key)
    assert done.status_code == 200, done.text
    assert done.json() == {"person_id": str(state.person), "role": "admin", "owner_count": 1}
    assert roles(state)[state.person] == ("admin", "active")
    assert (await step_down(state, key=key)).json() == done.json()
    event = audits(state)[-1]
    assert event.action == "organisation.owner_stepped_down"
    assert event.payload["after"] == {"owners": [str(state.other)], "role": "admin"}
    # Two mails for the added owner, two for this step.
    assert told(state) == sorted([str(state.person), str(state.other)] * 2)
    # The tab he still has open can do nothing an owner does.
    assert (await call(state)).json()["role"] == "admin"
    assert (await add(state, state.member)).status_code == 403
    assert (await step_down(state)).status_code == 403
    assert (await call(state, path="/billing")).status_code == 403
    # The one who stayed is now the last.
    last = await step_down(state, token=OTHER_TOKEN)
    assert last.status_code == 409 and last.json()["code"] == "last_owner"


async def test_the_only_owner_stays(state):  # noqa: F811
    refused = await step_down(state)
    assert refused.status_code == 409 and refused.json()["code"] == "last_owner"
    assert refused.json()["detail"] == "You are the only owner. Make someone else an owner first."
    own = f"/members/{state.person}"
    leave = await call(state, "DELETE", own, key=uuid4())
    lower = await call(state, "PATCH", own, body={"role": "admin"}, key=uuid4())
    assert (leave.status_code, lower.status_code) == (409, 409)
    assert roles(state)[state.person] == ("owner", "active") and audits(state) == []


@pytest.mark.parametrize("why", ["closing", "suspended"])
async def test_an_owner_who_cannot_sign_in_does_not_count(state, why):  # noqa: F811
    set_role(state, state.member, "owner")
    if why == "closing":
        close(state, state.member)
    else:
        with Session(state.engine) as db, db.begin():
            db.get(Person, state.member).status = "suspended"
    assert (await step_down(state)).json()["code"] == "last_owner"
    seen = (await call(state, path="/owners")).json()
    assert seen["can_step_down"] is False and seen["why_not"] == "only_owner"
    assert {row["person_id"]: row["closing"] for row in seen["owners"]} == {
        str(state.person): False,
        str(state.member): True,
    }


async def test_owners_cannot_lower_or_remove_each_other(state):  # noqa: F811
    assert (await add(state, state.other)).status_code == 200
    path = f"/members/{state.person}"
    for method, body in (("PATCH", {"role": "member"}), ("DELETE", None)):
        answer = await call(state, method, path, body=body, key=uuid4(), token=OTHER_TOKEN)
        assert answer.status_code == 409, answer.text
    assert roles(state)[state.person] == ("owner", "active")


async def test_people_still_join_and_change_with_two_owners(state):  # noqa: F811
    assert (await add(state, state.other)).status_code == 200
    path = f"/members/{state.member}"
    changed = await call(state, "PATCH", path, body={"role": "manager"}, key=uuid4())
    assert changed.status_code == 200
    removed = await call(state, "DELETE", path, key=uuid4(), token=OTHER_TOKEN)
    assert removed.status_code == 204


async def test_the_old_transfer_moves_only_the_callers_ownership(state):  # noqa: F811
    set_role(state, state.other, "owner")
    body = {"person_id": str(state.member), "confirm_name": NAME}
    done = await call(state, "POST", "/owner", body=body, key=uuid4())
    assert done.status_code == 200, done.text
    assert set(done.json()) == {"owner", "former_owner"}
    after = roles(state)
    assert after[state.member][0] == after[state.other][0] == "owner"
    assert after[state.person][0] == "admin"
    # Its own two mails go as before; the owner who stays gets one too.
    assert told(state) == [str(state.other)]
    with Session(state.engine) as db:
        kinds = [row.event_type for row in db.scalars(select(OutboxEvent))]
    assert kinds.count("organisation.ownership_transferred.v1") == 2
    # To someone who is an owner already there is nothing to move.
    again = await call(
        state,
        "POST",
        "/owner",
        body={"person_id": str(state.member), "confirm_name": NAME},
        key=uuid4(),
        token=OTHER_TOKEN,
    )
    assert again.status_code == 409 and again.json()["code"] == "already_owner"


@pytest.mark.parametrize("role", ["owner", "admin", "manager", "member", "viewer", "finance"])
async def test_every_member_sees_who_the_owners_are_and_no_address(state, role):  # noqa: F811
    set_role(state, state.member, "owner")
    set_role(state, state.other, role)
    answer = await call(state, path="/owners", token=OTHER_TOKEN)
    assert answer.status_code == 200, answer.text
    assert answer.headers["cache-control"] == "private, no-store" and "@" not in answer.text
    seen = answer.json()
    is_owner = role == "owner"
    assert len(seen["owners"]) == 2 + is_owner
    assert [row["person_id"] for row in seen["owners"] if row["you"]] == (
        [str(state.other)] if is_owner else []
    )
    assert (seen["can_add"], seen["can_step_down"], seen["why_not"]) == (
        (True, True, None) if is_owner else (False, False, "not_owner")
    )
    # Only owners learn that an owner's account is closing; the others see who is left.
    close(state, state.member)
    seen = (await call(state, path="/owners", token=OTHER_TOKEN)).json()
    assert (str(state.member) in {row["person_id"] for row in seen["owners"]}) is is_owner


async def test_since_is_the_day_someone_became_an_owner(state):  # noqa: F811
    long_ago = datetime.now(UTC) - timedelta(days=300)
    with Session(state.engine) as db, db.begin():
        for person_id in (state.person, state.member):
            db.get(Membership, (state.tenant, person_id)).created_at = long_ago
    assert (await add(state, state.member)).status_code == 200
    rows = (await call(state, path="/owners")).json()["owners"]
    assert [row["person_id"] for row in rows] == [str(state.person), str(state.member)]
    since = [datetime.fromisoformat(row["since"]) for row in rows]
    assert since[0] == long_ago and datetime.now(UTC) - since[1] < timedelta(minutes=5)


def lead(state, owner, **over):  # noqa: F811
    now = datetime.now(UTC)
    return Lead(
        **{
            "id": uuid4(),
            "tenant_id": state.tenant,
            "revision": 1,
            "source": "manual",
            "payload": {},
            "name": "Fictional Lead",
            "stage": "follow_up",
            "owner_person_id": owner,
            "assigned_at": now,
            "attempts": 0,
            "calls": 0,
            "repeats": 0,
            "test_data": False,
            "created_at": now,
            "updated_at": now,
            **over,
        }
    )


async def test_before_someone_leaves_the_owner_sees_what_stays(state):  # noqa: F811
    now = datetime.now(UTC)
    with Session(state.engine) as db, db.begin():
        db.add_all(
            [
                lead(state, state.member, next_action_at=now - timedelta(days=2)),
                lead(state, state.member, next_action_at=now + timedelta(days=3)),
                lead(state, state.member, next_action_at=now + timedelta(days=30)),
                lead(state, state.member),
                lead(state, state.member, stage="won"),
                lead(state, state.member, archived_at=now),
                lead(state, state.other, next_action_at=now),
            ]
        )
    path = f"/members/{state.member}/leaving"
    facts = await call(state, path=path)
    assert facts.status_code == 200, facts.text
    assert facts.json() == {
        "person_id": str(state.member),
        "name": "Fictional Rep",
        "open_leads": 4,
        "expect_call_this_week": 2,
        "api_keys": 0,
        "connected_apps": 0,
    }
    assert (await call(state, path=f"/members/{uuid4()}/leaving")).status_code == 404
    set_role(state, state.other, "manager")
    assert (await call(state, path=path, token=OTHER_TOKEN)).status_code == 403
    assert (await call(state, path="/members/left", token=OTHER_TOKEN)).status_code == 403

    assert (await call(state, path="/members/left")).json() == {"people": []}
    removed = await call(state, "DELETE", f"/members/{state.member}", key=uuid4())
    assert removed.status_code == 204
    # Every lead still carries the name (owner, 11 Dec 2026).
    (gone,) = (await call(state, path="/members/left")).json()["people"]
    assert (gone["person_id"], gone["role"], gone["leads"], gone["calls"]) == (
        str(state.member),
        "member",
        6,
        0,
    )
    assert gone["email"] == "rep@example.test" and gone["left_at"] is not None
    assert (await call(state, path=path)).status_code == 404


async def test_the_people_of_another_organisation_are_never_shown(state):  # noqa: F811
    outsider = other_organisation_member(state)
    assert (await call(state, path=f"/members/{outsider}/leaving")).status_code == 404
    seen = (await call(state, path="/owners")).json()["owners"]
    assert [row["person_id"] for row in seen] == [str(state.person)]
