"""Whose change this is, as the app that sends it says.

The web app keeps a seller's changes on the phone until they are saved
(``sync/write-queue.ts``) and may send one long after it was made. Each goes with the person
and the company it was made for. A session of anybody else, or in another company, answers
425 before the desk is opened: nothing is written, and the app keeps the change and sends it
again once that person is back in that company.

The header may be left out: the phone's own jobs, an older web app and other clients send
none, and nothing is asked of them.
"""

from __future__ import annotations

from typing import Final

from fastapi import HTTPException, Request

from ac_platform.kernel.authz import ActorContext

HEADER: Final = "x-lead-desk-sender"
WORDS: Final = "This was made in another workspace. It is saved once you are back there."


def require_same(request: Request, actor: ActorContext) -> None:
    """Go on only for the person and the company this change names, if it names any."""
    said = request.headers.getlist(HEADER)
    # A single request can open two transactions around a provider call. Even
    # without a header, its result must stay with the original person and company.
    who = f"{actor.person_id}:{actor.tenant_id}"
    if (said and said != [who]) or getattr(request.state, "desk_sender", who) != who:
        raise HTTPException(
            425, WORDS, headers={"Cache-Control": "private, no-store", "Vary": "Cookie"}
        )
    request.state.desk_sender = who
