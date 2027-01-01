"""Every paid AI request this environment made, read from each feature's own rows.

No feature writes here: each already records its requests where it works, so this is
one read across them, grouped by day (India time), feature, who started it, provider
and model:

- call analysis: ``conversation_inference_tasks`` with the job's provider receipt
  (C2 transcription by its tokens on Gemini and by audio length on the older services,
  C4 facts and C5 report by tokens). A fixture canary call is "Release checks", not call
  analysis.
- pointer review: ``conversation_pointer_reviews`` (tokens). Operator runs are bulk
  re-scores.
- call data engine: ``call_data_runs`` (its own rupee estimate; a start without an
  outcome counts ₹2, exactly as the engine's own cap counts it).
- AI replies: ``lead_desk_ai_replies`` (its own rupee estimate).
- partner quote facts: ``partner_quote_facts`` (tokens).
- the one-pass trial: ``one_pass_runs`` on real calls (its own rupee estimate), one line
  per stage (Flash-Lite transcription, the 3.8 Flash pass); a start without an outcome
  counts ₹2. Fictional benchmark runs are the research's money and are not here.
- Brain 4.0 shadow reads: ``conversation_brain4_reviews`` (tokens); a start without an
  outcome counts ₹2.
- Your market: the audit log's ``market_watch`` looks (its own rupees, web searches in them);
  a look without an outcome counts all that was set aside for it.

Rupees are list-price estimates from the Admin price sheet (``admin_pricing``), never a
charge. Nothing here reads a transcript, prompt, answer, message or name.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import text

from ac_platform.conversation_intelligence import gemini_audio, gemini_tiers
from ac_platform.conversation_intelligence.admin_pricing import (
    FX_USD_TO_INR,
    LISTENING_INPUT_USD_PER_MILLION,
    LISTENING_OUTPUT_USD_PER_MILLION,
    snapshot_on,
)

INDIA = ZoneInfo("Asia/Kolkata")
OPEN_ATTEMPT_INR = Decimal(2)  # the call data engine's own count for a start with no outcome


def _number(expression: str) -> str:
    """A JSON counter as a bigint, 0 when missing or not a plain number."""
    return f"(CASE WHEN ({expression}) ~ '^[0-9]{{1,12}}$' THEN ({expression})::bigint ELSE 0 END)"


_USAGE = "j.provider_receipt -> 'usage'"
_IN = " + ".join(
    _number(f"{_USAGE} ->> '{key}'")
    for key in ("promptTokenCount", "input_tokens", "prompt_tokens")
)
_OUT = " + ".join(
    _number(f"{_USAGE} ->> '{key}'")
    for key in ("candidatesTokenCount", "output_tokens", "completion_tokens", "thoughtsTokenCount")
)
# On the half-price listening route each request costs the rate it went at, and audio that got
# no answer may be charged on either: the rule of ``admin_pricing``, one receipt at a time.
_HEARD, _AT_STANDARD, _UNANSWERED = (
    _number(f"{_USAGE} ->> '{key}'")
    for key in (
        gemini_audio.REQUEST_AUDIO_MS,
        gemini_audio.STANDARD_AUDIO_MS,
        gemini_audio.UNANSWERED_AUDIO_MS,
    )
)
_LISTENING_INR = f"""CASE WHEN t.stage = 'C2'
      AND j.provider_receipt ->> 'provider' = 'gemini'
      AND (j.provider_receipt ->> 'model' = '{gemini_audio.MODEL}:flex'
           OR (j.provider_receipt ->> 'model' = '{gemini_audio.MODEL}' AND {_UNANSWERED} > 0))
      AND {_IN} > 0 AND {_HEARD} > 0
      THEN (({_IN}) * {LISTENING_INPUT_USD_PER_MILLION}
            + ({_OUT}) * {LISTENING_OUTPUT_USD_PER_MILLION}) * {FX_USD_TO_INR} / 1000000
           * ({_HEARD} + least({_AT_STANDARD}, {_HEARD}) + {_UNANSWERED}) / (2 * {_HEARD})
      END"""
# A text step on a half-price route that was answered at normal speed is billed as the plain
# model, so it counts as the plain model.
_AT_NORMAL_SPEED = _number(f"{_USAGE} ->> '{gemini_tiers.FALLBACK_USAGE}'")
_MODEL = f"""CASE WHEN t.stage <> 'C2' AND {_AT_NORMAL_SPEED} > 0
             THEN split_part(coalesce(j.provider_receipt ->> 'model', ''), ':', 1)
             ELSE coalesce(j.provider_receipt ->> 'model', '') END"""
_CANARY = """EXISTS (
      SELECT 1 FROM conversation_guest_submissions g
      JOIN conversation_canary_submissions c
        ON c.submission_id = g.submission_id AND c.tenant_id = g.tenant_id
      WHERE g.recording_id = {recording})"""
_REPLY_AT = """coalesce((SELECT e.occurred_at FROM audit_events e
      WHERE e.tenant_id = a.tenant_id AND e.resource_type = 'lead_ai_reply'
        AND e.resource_id = a.id::text AND e.action = 'lead.ai_route_reserved'
        AND e.payload ->> 'usage_ref' = a.usage_ref
      ORDER BY e.sequence_no LIMIT 1), a.created_at)"""

SPEND_SQL = text(
    f"""
    WITH line AS (
      SELECT CASE WHEN {_CANARY.format(recording="t.recording_id")} THEN 'canary'
                  WHEN t.stage = 'C2' THEN 'call_transcription'
                  WHEN t.stage = 'C4' THEN 'call_facts'
                  ELSE 'call_report' END AS feature,
             CASE WHEN {_CANARY.format(recording="t.recording_id")} THEN 'release'
                  ELSE 'person' END AS trigger,
             coalesce(j.created_at, t.created_at) AS at,
             coalesce(j.provider_receipt ->> 'provider', '') AS provider,
             {_MODEL} AS model,
             CASE WHEN t.stage <> 'C2' OR j.provider_receipt ->> 'provider' = 'gemini'
                  THEN {_IN} ELSE 0 END AS input_tokens,
             CASE WHEN t.stage <> 'C2' OR j.provider_receipt ->> 'provider' = 'gemini'
                  THEN {_OUT} ELSE 0 END AS output_tokens,
             CASE WHEN t.stage = 'C2' THEN {_number("t.intent ->> 'duration_ms'")} ELSE 0 END
               AS audio_ms,
             {_LISTENING_INR} AS cost_inr
      FROM conversation_inference_tasks t
      JOIN jobs j ON j.id = t.job_id
      WHERE j.provider_receipt IS NOT NULL AND coalesce(j.created_at, t.created_at) >= :since
      UNION ALL
      SELECT CASE WHEN {_CANARY.format(recording="p.recording_id")} THEN 'canary'
                  ELSE 'pointer_review' END,
             CASE WHEN {_CANARY.format(recording="p.recording_id")} THEN 'release'
                  WHEN p.created_by LIKE 'operator:%' THEN 'backfill' ELSE 'auto' END,
             p.created_at, 'gemini', coalesce(p.model_id, ''),
             coalesce(p.input_tokens, 0), coalesce(p.output_tokens, 0), 0, NULL::numeric
      FROM conversation_pointer_reviews p
      WHERE p.created_at >= :since
      UNION ALL
      SELECT 'ask_dipak', 'person', h.started_at,
             coalesce(k.meta->>'provider', 'unknown'), h.model,
             coalesce(h.input_tokens, 0), coalesce(h.output_tokens, 0),
             coalesce(h.cached_tokens, 0),
             CASE WHEN h.cost_usd IS NOT NULL THEN h.cost_usd * {FX_USD_TO_INR}
                  ELSE coalesce(h.reserved_cost_usd * {FX_USD_TO_INR}, {OPEN_ATTEMPT_INR}) END
      FROM ai_provider_attempts h JOIN integration_secrets k ON k.id = h.connection_id
      WHERE h.feature = 'ask_dipak' AND h.started_at >= :since
      UNION ALL
      SELECT 'call_data_' || d.pipeline,
             CASE WHEN d.trigger = 'backfill' THEN 'backfill'
                  WHEN d.trigger = 'operator' THEN 'operator' ELSE 'auto' END,
             d.created_at, coalesce(d.provider, 'gemini'), coalesce(d.model_id, ''),
             coalesce(d.input_tokens, 0), coalesce(d.output_tokens, 0), 0,
             CASE WHEN d.state = 'running' THEN coalesce(d.cost_inr, {OPEN_ATTEMPT_INR})
                  ELSE coalesce(d.cost_inr, 0) END
      FROM call_data_runs d
      WHERE d.created_at >= :since
        AND (d.state <> 'running'
             OR NOT EXISTS (SELECT 1 FROM call_data_runs o WHERE o.supersedes_id = d.id))
      UNION ALL
      SELECT 'lead_desk_ai', CASE WHEN a.mode = 'auto' THEN 'auto' ELSE 'person' END,
             {_REPLY_AT},
             CASE WHEN a.usage_ref LIKE 'hub:%' THEN 'reserved'
                  ELSE coalesce(a.provider, 'gemini') END,
             CASE WHEN a.usage_ref LIKE 'hub:%' THEN '' ELSE coalesce(a.model, '') END,
             coalesce(a.input_tokens, 0), coalesce(a.output_tokens, 0), 0,
             coalesce(a.cost_inr, 0)
      FROM lead_desk_ai_replies a
      WHERE {_REPLY_AT} >= :since AND a.input_tokens IS NOT NULL
        AND (a.usage_ref IS NULL OR a.usage_ref NOT LIKE 'hub:%'
             OR NOT EXISTS (
               SELECT 1 FROM audit_events e
               WHERE e.tenant_id = a.tenant_id AND e.resource_type = 'lead_ai_reply'
                 AND e.resource_id = a.id::text AND e.action = 'lead.ai_route_settled'
                 AND e.payload ->> 'usage_ref' = a.usage_ref))
      UNION ALL
      SELECT 'lead_desk_ai', CASE WHEN a.mode = 'auto' THEN 'auto' ELSE 'person' END,
             {_REPLY_AT}, attempt ->> 'provider', attempt ->> 'model',
             coalesce((attempt ->> 'input_tokens')::bigint, 0),
             coalesce((attempt ->> 'output_tokens')::bigint, 0), 0,
             (attempt ->> 'cost_inr')::numeric
      FROM lead_desk_ai_replies a
      JOIN audit_events e ON e.tenant_id = a.tenant_id
        AND e.resource_type = 'lead_ai_reply' AND e.resource_id = a.id::text
        AND e.action = 'lead.ai_route_settled' AND e.payload ->> 'usage_ref' = a.usage_ref
      CROSS JOIN LATERAL jsonb_array_elements(e.payload::jsonb -> 'attempts') attempt
      WHERE {_REPLY_AT} >= :since AND a.usage_ref LIKE 'hub:%'
      UNION ALL
      SELECT 'partner_quote_facts', 'auto', f.created_at, 'gemini', coalesce(f.model_id, ''),
             coalesce(f.input_tokens, 0), coalesce(f.output_tokens, 0), 0, NULL::numeric
      FROM partner_quote_facts f
      WHERE f.created_at >= :since AND f.input_tokens IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM audit_events s JOIN audit_events r
            ON r.tenant_id = s.tenant_id AND r.resource_type = s.resource_type
            AND r.resource_id = s.resource_id
            AND r.payload ->> 'attempt_id' = s.payload ->> 'attempt_id'
            AND r.action = 'partner_events.ai_route_reserved'
          WHERE s.tenant_id = f.tenant_id AND s.resource_type = 'conversation_recording'
            AND s.resource_id = f.recording_id::text
            AND s.action = 'partner_events.quote_facts.dispatch_started'
            AND s.payload ->> 'report_draft_id' = f.report_draft_id::text
            AND s.payload ->> 'profile' = f.profile
            AND s.payload ->> 'attempt' = f.attempt::text)
      UNION ALL
      SELECT 'partner_quote_facts', 'auto', r.occurred_at, 'reserved', '', 0, 0, 0,
             (r.payload ->> 'reserved_inr')::numeric
      FROM audit_events r
      WHERE r.action = 'partner_events.ai_route_reserved' AND r.occurred_at >= :since
        AND NOT EXISTS (SELECT 1 FROM audit_events e
          WHERE e.tenant_id = r.tenant_id AND e.resource_type = r.resource_type
            AND e.resource_id = r.resource_id AND e.action = 'partner_events.ai_route_settled'
            AND e.payload ->> 'attempt_id' = r.payload ->> 'attempt_id')
      UNION ALL
      SELECT 'partner_quote_facts', 'auto', r.occurred_at,
             attempt ->> 'provider', attempt ->> 'model',
             coalesce((attempt ->> 'input_tokens')::bigint, 0),
             coalesce((attempt ->> 'output_tokens')::bigint, 0), 0,
             (attempt ->> 'cost_inr')::numeric
      FROM audit_events r JOIN audit_events e
        ON e.tenant_id = r.tenant_id AND e.resource_type = r.resource_type
        AND e.resource_id = r.resource_id AND e.action = 'partner_events.ai_route_settled'
        AND e.payload ->> 'attempt_id' = r.payload ->> 'attempt_id'
      CROSS JOIN LATERAL jsonb_array_elements(e.payload::jsonb -> 'attempts') attempt
      WHERE r.action = 'partner_events.ai_route_reserved' AND r.occurred_at >= :since
      UNION ALL
      SELECT 'one_pass', CASE WHEN o.trigger = 'operator' THEN 'operator' ELSE 'auto' END,
             o.created_at, 'gemini', coalesce(o.transcription_model, ''),
             coalesce(o.transcription_input_tokens, 0), coalesce(o.transcription_output_tokens, 0),
             coalesce(o.audio_ms, 0), o.transcription_cost_inr
      FROM one_pass_runs o
      WHERE o.created_at >= :since AND o.source = 'call' AND o.state <> 'running'
        AND o.transcription_cost_inr IS NOT NULL
      UNION ALL
      SELECT 'one_pass', CASE WHEN o.trigger = 'operator' THEN 'operator' ELSE 'auto' END,
             o.created_at, 'gemini', coalesce(o.analysis_model, ''),
             coalesce(o.analysis_input_tokens, 0), coalesce(o.analysis_output_tokens, 0), 0,
             o.analysis_cost_inr
      FROM one_pass_runs o
      WHERE o.created_at >= :since AND o.source = 'call' AND o.state <> 'running'
        AND o.analysis_cost_inr IS NOT NULL
      UNION ALL
      SELECT 'one_pass', CASE WHEN o.trigger = 'operator' THEN 'operator' ELSE 'auto' END,
             o.created_at, 'gemini', coalesce(o.analysis_model, ''), 0, 0, 0,
             {OPEN_ATTEMPT_INR}
      FROM one_pass_runs o
      WHERE o.created_at >= :since AND o.source = 'call' AND o.state = 'running'
        AND NOT EXISTS (SELECT 1 FROM one_pass_runs d WHERE d.supersedes_id = o.id)
      UNION ALL
      SELECT 'brain4_shadow', CASE
               WHEN b.created_by = 'automatic:brain4-backfill' THEN 'backfill'
               WHEN b.trigger = 'operator' THEN 'operator' ELSE 'auto' END,
             b.created_at, 'gemini', b.model_id,
             coalesce(b.input_tokens, 0), coalesce(b.output_tokens, 0), 0,
             coalesce(b.cost_inr, CASE WHEN b.state = 'running' THEN {OPEN_ATTEMPT_INR} END)
      FROM conversation_brain4_reviews b
      WHERE b.created_at >= :since AND b.created_by <> 'automatic:brain4-one-pass'
      UNION ALL
      SELECT 'market_watch', 'auto', r.occurred_at, 'reserved', '', 0, 0, 0,
             (r.payload ->> 'reserved_inr')::numeric
      FROM audit_events r
      WHERE r.action = 'market_watch.look_reserved' AND r.occurred_at >= :since
        AND NOT EXISTS (SELECT 1 FROM audit_events e
          WHERE e.tenant_id = r.tenant_id AND e.resource_type = 'market_watch'
            AND e.resource_id = r.resource_id AND e.action = 'market_watch.look_settled')
      UNION ALL
      SELECT 'market_watch', 'auto', e.occurred_at,
             attempt ->> 'provider', attempt ->> 'model',
             coalesce((attempt ->> 'input_tokens')::bigint, 0),
             coalesce((attempt ->> 'output_tokens')::bigint, 0), 0,
             (attempt ->> 'cost_inr')::numeric
      FROM audit_events e
      CROSS JOIN LATERAL jsonb_array_elements(e.payload::jsonb -> 'attempts') attempt
      WHERE e.action = 'market_watch.look_settled' AND e.occurred_at >= :since
    )
    SELECT feature, trigger, (at AT TIME ZONE 'Asia/Kolkata')::date AS day, provider, model,
           count(*) AS requests, sum(input_tokens) AS input_tokens,
           sum(output_tokens) AS output_tokens, sum(audio_ms) AS audio_ms,
           sum(cost_inr) AS cost_inr, count(cost_inr) AS costed,
           sum(input_tokens) FILTER (WHERE cost_inr IS NULL) AS uncosted_input_tokens,
           sum(output_tokens) FILTER (WHERE cost_inr IS NULL) AS uncosted_output_tokens,
           sum(audio_ms) FILTER (WHERE cost_inr IS NULL) AS uncosted_audio_ms
    FROM line
    GROUP BY 1, 2, 3, 4, 5
    """  # noqa: S608 - built only from the fixed fragments above
)


@dataclass(frozen=True, slots=True)
class SpendRow:
    feature: str
    trigger: str
    day: date
    provider: str
    model: str
    requests: int
    input_tokens: int
    output_tokens: int
    audio_ms: int
    inr: Decimal
    priced: bool  # False: no list price for this model, counted as ₹0


def _fx(snapshot: Any) -> Decimal:
    return Decimal(snapshot.as_dict()["usd_to_inr"])


def price_inr(
    provider: str,
    model: str,
    input_tokens: int,
    output_tokens: int,
    audio_ms: int,
    day: date | None = None,
) -> tuple[Decimal, bool]:
    """List-price rupees for usage summed over one India day (today when none is given), and
    whether the model has a price. The listening step is priced by its own tokens.

    A Gemini model missing from the sheet is priced as Gemini 3.8 Flash, so an
    unknown model never reads as free."""
    snapshot = snapshot_on(provider, model, day)
    if snapshot is None and provider == "gemini":
        snapshot = snapshot_on("gemini", "gemini-3.8-flash", day)
    if snapshot is None:
        return Decimal(0), input_tokens == 0 and output_tokens == 0 and audio_ms == 0
    fx = _fx(snapshot)
    if (provider, model) == ("gemini", gemini_audio.MODEL) and input_tokens:
        usd = (
            Decimal(input_tokens) * LISTENING_INPUT_USD_PER_MILLION
            + Decimal(output_tokens) * LISTENING_OUTPUT_USD_PER_MILLION
        ) / Decimal(1_000_000)
    elif snapshot.rate_basis == "per_hour" and snapshot.usd_per_hour is not None:
        usd = Decimal(audio_ms) / Decimal(3_600_000) * snapshot.usd_per_hour
    elif snapshot.rate_basis == "per_minute" and snapshot.usd_per_minute is not None:
        usd = Decimal(audio_ms) / Decimal(60_000) * snapshot.usd_per_minute
    else:
        usd = (
            Decimal(input_tokens) * (snapshot.input_usd_per_million_tokens or 0)
            + Decimal(output_tokens) * (snapshot.output_usd_per_million_tokens or 0)
        ) / Decimal(1_000_000)
    return (usd * fx).quantize(Decimal("0.0001")), True


def rows_from(records: Iterable[Mapping[str, Any]]) -> list[SpendRow]:
    rows: list[SpendRow] = []
    for record in records:
        tokens_in = int(record["input_tokens"] or 0)
        tokens_out = int(record["output_tokens"] or 0)
        audio = int(record["audio_ms"] or 0)
        if int(record["costed"] or 0) == int(record["requests"]):
            inr, priced = Decimal(record["cost_inr"] or 0), True
        else:
            inr, priced = price_inr(
                str(record["provider"]),
                str(record["model"]),
                int(record.get("uncosted_input_tokens", tokens_in) or 0),
                int(record.get("uncosted_output_tokens", tokens_out) or 0),
                int(record.get("uncosted_audio_ms", audio) or 0),
                record["day"],
            )
            inr += Decimal(record["cost_inr"] or 0)
        rows.append(
            SpendRow(
                feature=str(record["feature"]),
                trigger=str(record["trigger"]),
                day=record["day"],
                provider=str(record["provider"]),
                model=str(record["model"]),
                requests=int(record["requests"]),
                input_tokens=tokens_in,
                output_tokens=tokens_out,
                audio_ms=audio,
                inr=inr,
                priced=priced,
            )
        )
    return rows


def read(connection: Any, since: datetime) -> list[SpendRow]:
    """Spend since ``since`` (a synchronous SQLAlchemy connection)."""
    return rows_from(connection.execute(SPEND_SQL, {"since": since}).mappings().all())


async def read_async(database: Any, since: datetime) -> list[SpendRow]:
    """The same for an ``AsyncSession``."""
    result = await database.execute(SPEND_SQL, {"since": since})
    return rows_from(result.mappings().all())


def month_start(now: datetime) -> datetime:
    """The first of this calendar month, midnight India time."""
    local = now.astimezone(INDIA)
    return datetime.combine(local.date().replace(day=1), time.min, tzinfo=INDIA)


def window_start(now: datetime, days: int) -> datetime:
    """Midnight India time, ``days`` days ago including today."""
    local = now.astimezone(INDIA).date() - timedelta(days=days - 1)
    return datetime.combine(local, time.min, tzinfo=INDIA)


@dataclass(frozen=True, slots=True)
class Totals:
    """Spend of a window: in all, per feature, and by backfills and bulk re-scores."""

    total: Decimal
    by_feature: dict[str, Decimal]
    backfill: Decimal


def totals(rows: Iterable[SpendRow]) -> Totals:
    by_feature: dict[str, Decimal] = defaultdict(Decimal)
    backfill = Decimal(0)
    for row in rows:
        by_feature[row.feature] += row.inr
        if row.trigger == "backfill":
            backfill += row.inr
    return Totals(sum(by_feature.values(), Decimal(0)), dict(by_feature), backfill)
