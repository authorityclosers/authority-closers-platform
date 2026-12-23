"""One worker's readings of the leakage report: shared, one at a time, never older than what
was written, and nobody's sign-in stays open for them."""

from __future__ import annotations

import asyncio
import threading
from collections.abc import AsyncIterator, Coroutine
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

import pytest

from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.leakage import contracts as view
from ac_platform.lead_desk.leakage import read, service
from ac_platform.lead_desk.store import SEERS, Viewer
from tests.unit.lead_desk.test_leakage_engine import NOW, RULES, leads

ONE, TWO = UUID(int=101), UUID(int=102)
ADMIN, SELLER = UUID(int=1), UUID(int=2)
LATE = "late_first_call"
ASKED = service.Asked()
SEER, NOT_A_SEER = next(iter(SEERS)), "nobody"


class Office:
    """One worker and its made-up companies: what was written, who is signed in right now,
    and what was read."""

    def __init__(self) -> None:
        self.now = NOW
        self.settings = 1
        self.written = 0
        self.role = SEER
        self.signed_in = 0
        # The companies whose leads were read, in order; and how many at the same time.
        self.read: list[UUID] = []
        self.reading = self.most = 0
        self.fails: list[Exception] = []
        self.begun, self.go_on = asyncio.Event(), asyncio.Event()
        self.go_on.set()

    def signs_in(self, tenant: UUID = ONE, person: UUID = ADMIN) -> service.SignIn:
        @asynccontextmanager
        async def sign_in() -> AsyncIterator[Any]:
            self.signed_in += 1
            try:
                await asyncio.sleep(0)
                yield Desk(self, tenant, person)
            finally:
                self.signed_in -= 1

        return sign_in

    def report(self, tenant: UUID = ONE, asked: service.Asked = ASKED) -> asyncio.Task[Any]:
        return _task(service.report(self.signs_in(tenant), asked))

    def page(self, after: int = 0, person: UUID = ADMIN) -> asyncio.Task[Any]:
        return _task(service.leads(self.signs_in(ONE, person), ASKED, key=LATE, after=after))

    async def load(self, desk: Desk, now: datetime) -> read.Loaded:
        self.read.append(desk.tenant_id)
        self.reading += 1
        self.most = max(self.most, self.reading)
        self.begun.set()
        many = 100 + self.written
        try:
            await self.go_on.wait()
            if self.fails:
                raise self.fails.pop()
            # All of this quarter, and all of them had their time to buy.
            told = leads(many, 5, wait=400, since=NOW - timedelta(days=80), days=30)
            return read.Loaded(list(told), RULES, {SELLER: "Fictional"})
        finally:
            self.reading -= 1


class Desk:
    def __init__(self, office: Office, tenant: UUID, person: UUID) -> None:
        self.office, self.tenant_id, self.now, self.db = office, tenant, office.now, self
        self.viewer = Viewer(person, tenant, office.role, "Fictional Admin")

    def _require_team_view(self) -> None:
        if not self.viewer.can_see_team:
            raise DeskError(403, "Not yours to see.")

    async def execute(self, statement: Any, _: Any = None) -> Any:
        await asyncio.sleep(0)
        if statement is service._RULES:
            return Row((self.office.settings,))
        assert statement is service._MARK
        return Row((self.office.settings, self.office.written))


class Row(tuple[Any, ...]):
    def one(self) -> tuple[Any, ...]:
        return tuple(self)


def _task(work: Coroutine[Any, Any, Any]) -> asyncio.Task[Any]:
    """One request, with a limit of its own as its address has: nobody waits for ever."""

    async def within() -> Any:
        async with asyncio.timeout(30):
            return await work

    return asyncio.get_running_loop().create_task(within())


async def settled() -> None:
    """Everybody has come as far as they can."""
    for _ in range(50):
        await asyncio.sleep(0)


@pytest.fixture
async def office(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Office]:
    here = Office()

    async def nobody(*_: Any) -> dict[UUID, str]:
        return {}

    async def names(_: Any, ids: list[UUID]) -> dict[UUID, str]:
        return dict.fromkeys(ids, "Fictional")

    async def still_said(_: Any, page: Any, __: str) -> Any:
        return page

    monkeypatch.setattr(read, "load", here.load)
    monkeypatch.setattr(service, "photo_urls", nobody)
    monkeypatch.setattr(service, "_lead_names", names)
    monkeypatch.setattr(service, "_still_said", still_said)
    monkeypatch.setattr(service, "_kept", {})
    yield here
    assert (here.signed_in, here.reading) == (0, 0)
    await settled()
    assert not list(service._locks)


@pytest.fixture
def judging(monkeypatch: pytest.MonkeyPatch) -> tuple[threading.Event, threading.Event]:
    """The first judging of the leads: it has begun, and it may go on."""
    begun, go_on = threading.Event(), threading.Event()
    work = service._work

    def held(*given: Any) -> Any:
        begun.set()
        assert go_on.wait(30)
        return work(*given)

    monkeypatch.setattr(service, "_work", held)
    return begun, go_on


# ----- shared ---------------------------------------------------------------------------


async def test_looks_at_the_same_time_share_one_reading(office: Office) -> None:
    office.go_on.clear()
    first = office.report()
    await office.begun.wait()
    others = [office.report(), office.page(), office.report(asked=service.Asked("month"))]
    await settled()
    # Only the reading itself is signed in; whoever waits for it is not.
    assert office.signed_in == 1
    office.go_on.set()
    told, same, page, month = await asyncio.gather(first, *others)
    assert office.read == [ONE]
    assert told == same and told.basis.leads == 100
    assert (page.total, len(page.leads), page.next) == (100, service.PAGE, service.PAGE)
    assert (month.period.key, month.basis) == ("month", told.basis)


async def test_nobody_is_signed_in_while_the_leads_are_judged(
    office: Office, judging: tuple[threading.Event, threading.Event]
) -> None:
    begun, go_on = judging
    looks = [office.report(), office.report()]
    assert await asyncio.to_thread(begun.wait, 30)
    await settled()
    assert office.signed_in == 0 and not any(look.done() for look in looks)
    go_on.set()
    told, same = await asyncio.gather(*looks)
    assert told == same and office.read == [ONE]


async def test_when_a_reading_fails_one_of_the_others_reads_again(office: Office) -> None:
    office.go_on.clear()
    office.fails.append(ConnectionError("gone"))
    first = office.report()
    await office.begun.wait()
    others = [office.report(), office.page(), office.report()]
    await settled()
    office.go_on.set()
    with pytest.raises(ConnectionError):
        await first
    told, page, same = await asyncio.gather(*others)
    assert office.read == [ONE, ONE]
    assert told == same and page.total == 100


async def test_when_the_judging_fails_one_of_the_others_reads_again(
    office: Office, monkeypatch: pytest.MonkeyPatch
) -> None:
    work, failed = service._work, threading.Event()

    def once(*given: Any) -> Any:
        if not failed.is_set():
            failed.set()
            raise MemoryError
        return work(*given)

    monkeypatch.setattr(service, "_work", once)
    first, second = await asyncio.gather(office.report(), office.report(), return_exceptions=True)
    assert isinstance(first, MemoryError)
    assert isinstance(second, view.LeakageReport)
    assert office.read == [ONE, ONE]


async def test_a_reading_that_has_begun_ends_also_when_who_began_it_is_gone(
    office: Office,
) -> None:
    office.go_on.clear()
    first = office.report()
    await office.begun.wait()
    second, third = office.report(), office.report()
    await settled()
    first.cancel()
    await settled()
    assert first.cancelled() and not second.done()
    office.go_on.set()
    told, same = await asyncio.gather(second, third)
    assert told == same and office.read == [ONE]


async def test_a_reading_nobody_waits_for_any_more_serves_the_next_look(office: Office) -> None:
    office.go_on.clear()
    first = office.report()
    await office.begun.wait()
    first.cancel()
    office.go_on.set()
    # As the web asks again after it was told that Sales XRay is busy.
    assert (await office.report()).basis.leads == 100
    assert first.cancelled() and office.read == [ONE]


async def test_a_reading_that_never_ends_is_given_up_in_time(
    office: Office, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(service, "BUDGET", 0.05)
    office.go_on.clear()
    first, second = office.report(), office.report()
    with pytest.raises(TimeoutError):
        await first
    office.go_on.set()
    assert (await second).basis.leads == 100
    assert office.read == [ONE, ONE]


async def test_when_the_one_who_waits_goes_away_nothing_changes(office: Office) -> None:
    office.go_on.clear()
    first = office.report()
    await office.begun.wait()
    second, third = office.report(), office.report()
    await settled()
    second.cancel()
    office.go_on.set()
    told, same = await asyncio.gather(first, third)
    assert second.cancelled() and told == same and office.read == [ONE]


async def test_leads_already_read_are_still_judged_for_the_others(
    office: Office, judging: tuple[threading.Event, threading.Event]
) -> None:
    begun, go_on = judging
    first, second = office.report(), office.report()
    assert await asyncio.to_thread(begun.wait, 30)
    first.cancel()
    elsewhere = office.report(TWO)
    await settled()
    # Its thread is still at work: until that ends no other company's leads are read.
    assert first.cancelled() and office.read == [ONE] and not second.done()
    go_on.set()
    told, other = await asyncio.gather(second, elsewhere)
    assert told.basis.leads == other.basis.leads == 100
    assert office.read == [ONE, TWO]


async def test_leads_in_hand_wait_for_no_other_companys_reading(office: Office) -> None:
    await office.report()
    office.go_on.clear()
    office.begun.clear()
    elsewhere = office.report(TWO)
    await office.begun.wait()
    month = await office.report(asked=service.Asked("month"))
    assert (month.period.key, month.basis.leads) == ("month", 100)
    assert not elsewhere.done()
    office.go_on.set()
    await elsewhere
    assert office.read == [ONE, TWO]


async def test_who_came_while_the_reader_signed_in_takes_its_reading(office: Office) -> None:
    await office.report()
    kept = service._kept[ONE]
    came = kept.reading.at - timedelta(milliseconds=40)
    look = service._Look(next(service._numbers), ONE, ADMIN, came, kept.reading.mark)
    assert service._good(look) is kept


async def test_companies_are_read_one_after_the_other(office: Office) -> None:
    offices = [UUID(int=number) for number in range(201, 206)]
    reports = await asyncio.gather(*(office.report(tenant) for tenant in offices))
    assert {report.basis.leads for report in reports} == {100}
    assert sorted(office.read) == offices and office.most == 1


# ----- never older than what was written ------------------------------------------------


async def test_the_report_is_read_again_once_something_was_written(office: Office) -> None:
    assert (await office.report()).basis.leads == 100
    office.now += timedelta(seconds=59)
    assert (await office.page()).total == 100 and office.read == [ONE]
    office.written = 7
    assert (await office.report()).basis.leads == 107
    assert (await office.page()).total == 107 and office.read == [ONE, ONE]
    # And after a minute in any case: what is late now depends on the time.
    office.now += timedelta(seconds=60)
    await office.report()
    assert office.read == [ONE, ONE, ONE]


async def test_what_was_written_while_somebody_read_is_not_missed_by_who_came_after(
    office: Office,
) -> None:
    office.go_on.clear()
    first = office.report()
    await office.begun.wait()
    office.written = 7
    second, third = office.report(), office.page()
    await settled()
    office.go_on.set()
    assert (await first).basis.leads == 100
    assert (await second).basis.leads == 107 and (await third).total == 107
    assert office.read == [ONE, ONE]


async def test_the_next_page_goes_on_from_the_same_reading_for_a_minute(office: Office) -> None:
    first = await office.page()
    office.written = 7
    office.now += timedelta(seconds=59)
    second, third = await office.page(40), await office.page(80)
    assert [page.total for page in (first, second, third)] == [100, 100, 100]
    assert [page.next for page in (first, second, third)] == [40, 80, None]
    told = [row.lead_id for page in (first, second, third) for row in page.leads]
    assert len(told) == len(set(told)) == 100 and office.read == [ONE]
    # The first page is of this moment again, and the next one follows it.
    assert (await office.page()).total == (await office.page(40)).total == 107
    assert office.read == [ONE, ONE]
    office.now += timedelta(seconds=60)
    office.written = 8
    assert (await office.page(40)).total == 108


async def test_a_page_goes_on_only_from_the_reading_the_page_before_came_from(
    office: Office,
) -> None:
    # The first page came from another worker: this one read the leads before that.
    await office.report()
    office.written = 7
    assert (await office.page(40)).total == 107 and office.read == [ONE, ONE]
    office.written = 8
    # The page after it does, and so does nobody else's.
    assert (await office.page(80)).total == 107 and office.read == [ONE, ONE]
    assert (await office.page(40, person=SELLER)).total == 108
    assert office.read == [ONE, ONE, ONE]


async def test_changed_settings_count_from_the_very_next_page(office: Office) -> None:
    await office.page()
    office.settings += 1
    await office.page(40)
    assert office.read == [ONE, ONE]
    # What that page read serves the report too: nothing was written since.
    await office.report()
    assert office.read == [ONE, ONE]


# ----- only to who may see it -----------------------------------------------------------


@pytest.mark.parametrize("after", [None, 0, 40])
async def test_who_may_not_see_the_team_is_told_nothing(office: Office, after: int | None) -> None:
    await office.report()
    office.role = NOT_A_SEER
    look = office.report() if after is None else office.page(after)
    with pytest.raises(DeskError) as refused:
        await look
    assert refused.value.status == 403 and office.read == [ONE]


async def test_a_role_taken_away_meanwhile_counts_for_who_reads_and_who_waits(
    office: Office,
) -> None:
    office.go_on.clear()
    looks = [office.report()]
    await office.begun.wait()
    looks += [office.report(), office.page()]
    await settled()
    office.role = NOT_A_SEER
    office.go_on.set()
    for told in await asyncio.gather(*looks, return_exceptions=True):
        assert isinstance(told, DeskError) and told.status == 403


async def test_who_is_in_another_company_by_then_is_asked_to_open_the_page_again(
    office: Office,
) -> None:
    companies = iter((ONE, TWO, TWO))

    @asynccontextmanager
    async def moving() -> AsyncIterator[Any]:
        async with office.signs_in(next(companies))() as desk:
            yield desk

    with pytest.raises(DeskError) as refused:
        await service.report(moving, ASKED)
    assert refused.value.status == 409 and not office.read
