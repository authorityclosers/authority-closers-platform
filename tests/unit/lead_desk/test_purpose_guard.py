"""Whoever counts or lists leads says whose leads they mean (26 Dec 2026).

A company keeps people it deals with who will not buy from it in lists of their own, and they
change no sales number (lead_desk/purposes.py). So a function that reads leads either

- uses the shared rule: ``purposes.sales`` and its forms for a sales number,
  ``LeadDesk.list_leads`` or ``purposes.shown`` for the list on screen, ``LeadDesk._visible``
  or ``purposes.open_to`` for what a person may open; or
- stands in ``CHOSEN`` below, because another function chose its leads by the rule; or
- stands in ``EVERYONE``, because it reads the record itself and no number.

When this test fails for a function you wrote, use the rule. Add a name to ``EVERYONE`` only
when each lead counts alike whatever its list: a lead already chosen by its id, a match by
phone, a health check."""

from __future__ import annotations

import ast
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3] / "packages" / "python" / "ac_platform"

RULE = re.compile(
    r"\bpurposes\.(?:sales|sales_everywhere|sales_events|shown|open_to|open_sql|opens|may_open)\b"
    r"|\bsales_sql\("
    r"|\b_?counted_leads\b|\breal_leads\b|\blist_leads\b|\bno_tests\b"
    r"|\._(?:visible|seen|readable)\(|\bcounted\("
)
LEAD = re.compile(r"(?<![A-Za-z_.\"'])Lead(?![A-Za-z_])")
READS = frozenset({"select", "join", "outerjoin", "select_from"})

# Leads another function chose by the rule: their names, their side, one page of them.
CHOSEN: dict[str, frozenset[str]] = {
    "lead_desk/leakage/read.py": frozenset({"_leads"}),
    "lead_desk/leakage/service.py": frozenset({"_lead_names"}),
    "lead_desk/lead_map/read.py": frozenset({"door", "everything", "people"}),
    "lead_desk/owner_alerts.py": frozenset({"items"}),
    "lead_desk/purposes.py": frozenset({"sales_events"}),
    "lead_desk/reports.py": frozenset({"pipeline_report"}),
    "lead_desk/sla.py": frozenset({"_tenant_breaches", "late_now"}),
    "lead_desk/store.py": frozenset(
        {
            "LeadDesk.not_to_ring",
            "LeadDesk._call_back",
            "LeadDesk._column_cards",
            "LeadDesk._next_on",
            "LeadDesk._no_reply",
            "LeadDesk._sides",
            "LeadDesk._stages_then",
            "LeadDesk._to_call_today",
            "LeadDesk._unanswered",
            "LeadDesk.board",
        }
    ),
    "lead_desk/home_now.py": frozenset({"_sales"}),
    "lead_desk/worths.py": frozenset({"_priced_today", "facts_of"}),
}

# The record itself, whatever its list.
EVERYONE: dict[str, frozenset[str]] = {
    "admin_actions/people.py": frozenset({"open_leads", "people_view_as"}),
    "call_ai/missing_recordings.py": frozenset({"lead_names"}),
    "call_ai/upload_funnel.py": frozenset({"read"}),
    "call_data/commitments.py": frozenset({"add_unanswered"}),
    "call_data/engine.py": frozenset({"lead_for_call", "lead_state"}),
    "conversation_intelligence/acquisition_library.py": frozenset({"_CALL_LEADS"}),
    "http/sales_xray_home.py": frozenset({"lead_counts"}),
    "integrations/ai_writes.py": frozenset(
        {
            "AiWrites._give_one",
            "AiWrites.bulk",
            "AiWrites.changes",
            "AiWrites.share_out",
        }
    ),
    "integrations/manager_tools.py": frozenset({"_undo_tags", "tag_leads"}),
    "integrations/outreach_api.py": frozenset({"_match", "check", "opt_outs", "touches"}),
    "lead_desk/ai_replies/asked.py": frozenset({"heard"}),
    "lead_desk/ai_replies/booking.py": frozenset({"_busy"}),
    "lead_desk/ai_replies/gate.py": frozenset({"_hold_still", "arrival", "hold", "reached"}),
    "lead_desk/ai_replies/runner.py": frozenset({"_settle_one"}),
    "lead_desk/ai_replies/service.py": frozenset({"_GONE", "come_back", "prepare_drafts"}),
    "lead_desk/bell.py": frozenset({"stale"}),
    "lead_desk/bulk_jobs.py": frozenset({"_still_given"}),
    "lead_desk/chat_push.py": frozenset({"words"}),
    "lead_desk/chats/waiting.py": frozenset({"turns"}),
    "lead_desk/commitment_push.py": frozenset({"latest_words"}),
    "lead_desk/company_profile/profile.py": frozenset({"_has_leads"}),
    "lead_desk/connected_apps.py": frozenset({"lead_status", "test_whatsapp"}),
    "lead_desk/connectors/meta_backfill.py": frozenset({"earlier_lead"}),
    "lead_desk/connectors/meta_capi.py": frozenset({"_GONE", "summary"}),
    "lead_desk/deletion.py": frozenset({"lock", "remove"}),
    "lead_desk/duplicate_queue.py": frozenset({"_out_of_the_bin", "_sides", "hints"}),
    "lead_desk/duplicate_scan.py": frozenset({"_rows", "run_scans"}),
    "lead_desk/email/inbox.py": frozenset({"sync_one"}),
    "lead_desk/email/runner.py": frozenset({"recover"}),
    "lead_desk/email/webhook.py": frozenset({"apply"}),
    "lead_desk/imports.py": frozenset(
        {
            "ImportBook._kept",
            "ImportBook._put_back",
            "ImportBook._worked",
        }
    ),
    "lead_desk/interest.py": frozenset({"_only_written_to"}),
    "lead_desk/intake.py": frozenset(
        {
            "Intake._refresh",
            "Intake.check",
            "Intake.preview",
            "Intake.seed_sandbox",
            "caller_ref",
            "form_ref",
        }
    ),
    "lead_desk/journey/engine.py": frozenset({"no_by_merge", "_GONE", "_LEGACY_SWEEP", "summary"}),
    "lead_desk/journey/model.py": frozenset({"lead_counts", "lead_pairs"}),
    "lead_desk/leakage/service.py": frozenset({"_MARK"}),
    "lead_desk/merging.py": frozenset({"_return_numbers.free", "_views", "came_with", "live"}),
    "lead_desk/outreach.py": frozenset({"views"}),
    "lead_desk/report_push.py": frozenset({"_lead_for", "call_words", "latest_words"}),
    "lead_desk/shelf.py": frozenset({"purge", "purge_due"}),
    "lead_desk/social/inbox.py": frozenset({"_GONE", "_auto_lead", "_chat_lead", "lead_for"}),
    "lead_desk/store.py": frozenset(
        {
            "LeadDesk._sales",
            "LeadDesk.joined",
            "LeadDesk._live",
            "LeadDesk.bring_back",
            "LeadDesk.hold",
            "LeadDesk.ingest",
            "LeadDesk.lead_for_call",
            "LeadDesk.match",
            "LeadDesk.place_leads",
            "LeadDesk.release_held",
            "LeadDesk.routing_view",
            "LeadDesk.sweep",
        }
    ),
    "lead_desk/task_push.py": frozenset({"collect"}),
    "lead_desk/tasks.py": frozenset({"TaskBook._paying", "views"}),
    "lead_desk/telephony/pipeline.py": frozenset({"Pipeline._advance", "Pipeline.notify"}),
    "lead_desk/telephony/service.py": frozenset({"_history", "call_back", "refresh"}),
    "lead_desk/whatsapp/inbox.py": frozenset(
        {
            "_GONE",
            "_GONE_PROOF",
            "_auto_lead",
            "_lead_at",
            "first_replies",
            "last_inbound_for_number",
            "lead_for",
            "team_conversation",
            "treat_as_lead",
        }
    ),
    "organisations/leaving.py": frozenset({"leaving_facts", "people_who_left"}),
    "organisations/member_exit.py": frozenset({"unassign_open_leads"}),
    "partner_events/payload.py": frozenset({"call_lead"}),
    "provider_hub/lead_replies.py": frozenset({"source_digest"}),
    "lead_desk/ai_replies/memory_store.py": frozenset({"_hold"}),
    "lead_desk/money/book.py": frozenset(
        {
            "Book._others",
            "Book._plan",
            "Book._purse",
            "Book._whose",
            "Book.undo_list",
            "Book.whole",
        }
    ),
    "lead_desk/money/commission.py": frozenset(
        {"Commission._bought_before", "Commission._names_left", "Commission.purse"}
    ),
    "lead_desk/money/remind.py": frozenset({"_one"}),
    # Money rings from whoever pays; what is a sale, `_stands` asks.
    "lead_desk/paid_push.py": frozenset({"_decide"}),
    "lead_desk/permission.py": frozenset({"_form_yes", "callable_now", "keep_stop", "states"}),
    "lead_desk/practice_leads.py": frozenset(
        {"_cleared", "_kinds", "clear.ids", "make_real", "people_in", "view"}
    ),
    "lead_desk/products/offering.py": frozenset({"Counter._homes"}),
    "lead_desk/razorpay/links.py": frozenset({"_held", "joined"}),
    "organisations/closing.py": frozenset({"what_goes"}),
}


def _reading(path: Path) -> dict[str, bool]:
    """Each function here that reads leads, and whether it uses the shared rule; a query kept
    as text at the top of a module goes by its own words."""
    source = path.read_text(encoding="utf-8")
    if "Lead" not in source and "lead_desk_leads" not in source:
        return {}
    lines = source.splitlines()
    found: dict[str, bool] = {}

    def words(node: ast.AST) -> str:
        return "\n".join(lines[node.lineno - 1 : node.end_lineno])  # type: ignore[attr-defined]

    def walk(node: ast.AST, names: tuple[str, ...], around: ast.AST | None) -> None:
        for child in ast.iter_child_nodes(node):
            inside, body = names, around
            if isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef):
                inside = (*names, child.name)
                body = (
                    around if isinstance(around, ast.FunctionDef | ast.AsyncFunctionDef) else child
                )
            elif isinstance(child, ast.ClassDef):
                inside = (*names, child.name)
            elif around is None and isinstance(child, ast.Assign | ast.AnnAssign):
                target = child.targets[0] if isinstance(child, ast.Assign) else child.target
                inside, body = (*names, ast.unparse(target)), child
            reads = (
                isinstance(child, ast.Call)
                and (getattr(child.func, "id", None) or getattr(child.func, "attr", None)) in READS
                and LEAD.search(ast.unparse(child)) is not None
            ) or (
                isinstance(child, ast.Constant)
                and isinstance(child.value, str)
                and re.search(r"\b(?:FROM|JOIN) lead_desk_leads\b", child.value) is not None
            )
            if reads and body is not None:
                name = ".".join(inside)
                found[name] = found.get(name, False) or RULE.search(words(body)) is not None
            walk(child, inside, body)

    walk(ast.parse(source), (), None)
    return found


def test_every_reader_of_leads_says_whose() -> None:
    silent = {
        f"{path.relative_to(ROOT).as_posix()}: {name}"
        for path in sorted(ROOT.rglob("*.py"))
        for name, ruled in _reading(path).items()
        if not ruled
        and not any(
            name in table.get(path.relative_to(ROOT).as_posix(), ()) for table in (CHOSEN, EVERYONE)
        )
    }
    assert not silent, "These read leads without the shared rule:\n" + "\n".join(sorted(silent))


def test_the_test_sees_a_new_count(tmp_path: Path) -> None:
    new = tmp_path / "new.py"
    new.write_text(
        "from x import Lead, func, purposes, select\n"
        "async def waiting(db, tenant):\n"
        "    return await db.scalar(select(func.count(Lead.id)).where(Lead.tenant_id == tenant))\n"
        "async def sold(db, tenant):\n"
        "    return await db.scalar(select(Lead.id).where(purposes.sales(tenant)))\n"
        'QUERY = text("SELECT count(*) FROM lead_desk_leads l WHERE l.tenant_id = :tenant")\n',
        encoding="utf-8",
    )
    assert _reading(new) == {"waiting": False, "sold": True, "QUERY": False}
