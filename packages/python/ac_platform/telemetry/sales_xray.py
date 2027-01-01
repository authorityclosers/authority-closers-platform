"""Sales X-Ray product telemetry (owner, 22 Oct 2026: "optimize based on user telemetry… better
quality and very cheap").

What people do in Sales X-Ray, as counts for Admin and the cost optimiser: reports opened,
report sections read and for how long, what people do in a section, on-demand, full-report and
re-analyse taps, outcomes saved and errors shown. Since 24 Oct 2026 (owner: "Build full
performance and usage telemetry") also how the app performs: screens and the flow between them,
tap-to-response time for key actions, Web Vitals, app start, script errors, slow API calls, rage
and dead taps and feature use. The client (``apps/sales-xray-web/app/telemetry.ts`` and
``telemetry-auto.tsx``) sends these; the server takes only the events below. Who it is recorded
for (on by default, any person or workspace can turn it off) is ``sales_xray_consent.py``.

- Every payload value is one of a fixed set, a short code token, a version or fingerprint
  label, a bounded number or a flag: no free text, no call content, no lead names or numbers,
  nothing personal. The device class, device tier, network, app and app version may ride on
  any event. Since 27 Oct 2026 the tier is the CPU test's (sx.app_start cpu_ms) once a device
  has run it, and a web event's app version is its build's commit (12 characters).
- A call is named only by ``call_ref``: ``c_`` and 16 hex characters of HMAC(this
  environment's metrics key, ``call:`` and the recording id), filled in by the server after it
  finds the call in the caller's workspace. The cost export can make the same reference, so
  "cost per useful report" joins without either side holding a call id.
- Events are disposable analytics (``analytics_events``): never progress, payment, access or
  score state (AGENTS.md). Kept 180 days; at most 20,000 per person in any 24 hours.
"""

from __future__ import annotations

import hashlib
import json
import threading
import time
from collections.abc import Callable, Iterable, Mapping
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import MappingProxyType
from typing import Any
from uuid import UUID

from sqlalchemy import select

from ac_platform.conversation_intelligence.brain4 import DIMENSION_IDS
from ac_platform.conversation_intelligence.guest_models import ConversationGuestSubmission
from ac_platform.telemetry.ingest import (
    MAX_PAYLOAD_FIELDS,
    MAX_WIDE_PAYLOAD_FIELDS,
    SALES_XRAY_ROUTE_TEMPLATES,
    TelemetryEventDefinition,
    TelemetrySurface,
)
from ac_platform.usage_people.pseudonyms import ensure_key

RETENTION_DAYS = 180
RETENTION_POLICY_ID = "sx-product-analytics-v1"
PERSON_DAILY_CAP = 20_000
PROVENANCE_SOURCE = "authenticated_sales_xray_api"
PROVENANCE_VERSION = "sales-xray-product-telemetry-v1"

CALL_REF_PREFIX = "c_"
CALL_REF_LENGTH = 16

# Longest a section read counts for, so a report left open on a desk does not skew dwell.
MAX_DWELL_MS = 600_000

_DEVICES = frozenset({"phone", "tablet", "desktop"})
_APPS = frozenset({"web", "android"})
# How capable the device is (its cores and memory), its network speed and link as the browser
# reports them: what makes "40% of devices are slow when clicking a lead" answerable.
TIERS = frozenset({"low", "mid", "high", "unknown"})
NETWORKS = frozenset({"slow_2g", "2g", "3g", "4g", "unknown"})
LINKS = frozenset({"wifi", "cellular", "ethernet", "offline", "unknown"})
# The app's screens, one per route template (telemetry.ts screenOf), a lead open on Leads, and
# phone setup's walk over any page ("setup").
SCREENS = frozenset(
    {
        "home",
        "dashboard",
        "analysis",
        "new_call",
        "calls_list",
        "report",
        "calls",
        "leads",
        "lead",
        "chats",
        "askdipak",
        "growth",
        "help",
        "outreach",
        "performance",
        "policy",
        "reports",
        "signin",
        "coaching",
        "prospects",
        "prospect",
        "organisation",
        "org_insights",
        "org_invites",
        "org_person",
        "settings",
        "settings_section",
        "account",
        "billing",
        "plans",
        "apps",
        "developers",
        "review",
        "welcome",
        "setup",
        "other",
    }
)
# Key actions whose tap-to-response time is measured (telemetry-auto.tsx actionOf).
ACTIONS = frozenset(
    {
        "lead_open",
        "call_start",
        "tab_switch",
        "outcome_save",
        "report_open",
        "nav_switch",
        "sheet_open",
        "search",
        "save",
        "send",
        "filter",
        "back",
        "other",
    }
)
TAP_TARGETS = frozenset(
    {"button", "link", "tab", "row", "card", "input", "icon", "text", "image", "other"}
)
VITALS = frozenset({"lcp", "inp", "cls", "fcp", "ttfb"})
RATINGS = frozenset({"good", "needs_improvement", "poor"})
ERROR_KINDS = frozenset({"error", "rejection", "react", "chunk"})
ERROR_NAMES = frozenset(
    {
        "typeerror",
        "referenceerror",
        "rangeerror",
        "syntaxerror",
        "chunkloaderror",
        "aborterror",
        "networkerror",
        "securityerror",
        "notallowederror",
        "quotaexceedederror",
        "error",
        "other",
    }
)
ERROR_SOURCES = frozenset({"app", "vendor", "extension", "unknown"})
API_STATUSES = frozenset({"2xx", "3xx", "4xx", "5xx", "network", "unknown"})
# Longest a tap is timed for, a screen is stayed on and a start or vital is counted.
MAX_ACTION_MS = 60_000
# Lead OS (24 Oct 2026): a lead's desk stage kinds, Junk included, never a business's labels.
LEAD_KINDS = frozenset({"new", "not_connected", "follow_up", "interested", "won", "lost", "junk"})
WAIT_BANDS = frozenset({"under_2m", "2_to_5m", "5_to_15m", "over_15m", "unknown"})
MAX_WAIT_MS = 3_600_000
YES_NO = ("yes", "no")
# sx.capture_scan (the Android app's CaptureScanRules): a known recordings folder's state,
# and why a call waits.
CAPTURE_FOLDERS = 8
CAPTURE_FOLDER_STATES = ("missing", "empty", "found", "hidden", "no_access", "unknown")
CAPTURE_HOLDS = (
    "profile",
    "allowance",
    "signed_out",
    "consent",
    "notices",
    "workspace",
    "folder",
    "network",
    "access",
    "off",
    "review",
    "expired",
    "other",
)
CAPTURE_MAX_AGE_S = 30 * 24 * 60 * 60
# sx.old_calls (Find my old calls, owner 20 Nov 2026): each step of the 14-day look-back, from
# the card to the last Report, with counts only.
OLD_CALLS_STAGES = (
    "card_shown",
    "scan_started",
    "scan_done",
    "asked",
    "chose_all",
    "chose_pick",
    "not_now",
    "auto_started",
    "stopped",
    "done",
    "assign",
    "not_lead",
    "no_app",
    "failed",
)
PERMISSION_STATES = ("granted", "denied", "not_in_build")
# The Android app's own permissions, by short names the intake's personal-data guard allows.
APP_PERMISSIONS = ("calls", "rec_files", "notifications", "mic", "all_files", "folder", "call_log")
MAX_STAY_MS = 1_800_000
MAX_LOAD_MS = 120_000
# The CPU test takes about 1 ms on a laptop; a minute is far past any phone.
MAX_CPU_MS = 60_000
# The Report's parts as its components name them (xray-report/panels.tsx: Overview, the AI
# coaching score or detailed analysis, Final Call Outcome, Prospect's Information) and the
# call's other tabs. One skill of the coaching score is "analysis" with its ``skill``.
REPORT_SECTIONS = frozenset(
    {"overview", "analysis", "outcome", "prospect-information", "coaching", "transcript"}
)
# Brain 4.0's 18 skills, "d01" to "d18" (the client sends lower case only).
SKILLS = frozenset(dimension.lower() for dimension in DIMENSION_IDS)
# Which Report the call showed: the Brain 4.0 coaching score or the earlier pointers.
LOOKS = frozenset({"brain4", "pointers"})
READ_BANDS = frozenset({"under_5s", "5_30s", "30_120s", "over_120s"})
SECTION_ACTIONS = frozenset({"expand", "collapse", "copy", "clip", "helpful", "not_helpful"})
# The call's AI-on-calls level when the person tapped (call-ai-client.ts).
AI_LEVELS = frozenset({"off", "data_only", "auto", "full"})
# Where people get stuck (owner, 25 Oct 2026: "automatically find where users stop, which
# screen they get stuck on, where they try to tap"; telemetry-flows.ts and the weekly
# friction report, telemetry/friction.py).
# Journeys of several steps, and the names their screens give each step: first-run setup
# (welcome/setup-state.ts), phone setup (leads/phone-setup-steps.ts, callLog as call_log),
# adding a lead, and "How did it go?" after a call.
FLOWS = frozenset({"onboarding", "phone_setup", "add_lead", "log_result"})
FLOW_OUTCOMES = frozenset({"start", "step", "blocked", "done", "skip", "cancel", "abandon", "fail"})
FLOW_STEPS = frozenset(
    {
        "start",
        "name",
        "business",
        "team",
        "first",
        # First-run setup's role and photo (owner, 10 Dec 2026).
        "role",
        "photo",
        # What a company sells, on the website (25 Dec 2026).
        "closest",
        "usual_sale",
        "path",
        "calls",
        "notifications",
        "recordings",
        "battery",
        "autostart",
        "call_log",
        "recorder",
        "form",
        "duplicate",
        "talk",
        "reason",
        "stage",
        "next",
        "save",
        # Phone setup's one-ask walk (20 Nov 2026): its welcome, the consent, the test call
        # and the end; the other screens use the names above.
        "welcome",
        "analyse",
        "test_call",
        "all_set",
    }
)
# Which way into a flow: setup's path, all of phone setup or one Fix, quick add or the
# Add lead sheet, and where "How did it go?" was asked.
FLOW_VIAS = frozenset(
    {
        "business",
        "solo",
        "join",
        # Someone already in a business: their role and photo only (10 Dec 2026).
        "about",
        "all",
        "fix",
        "quick",
        "sheet",
        "after_call",
        "lead",
        "first_run",
    }
)
MAX_FLOW_MS = 3_600_000
MAX_FLOW_COUNT = 20
# An Android permission or settings screen asked for (the snapshot's names, plus the
# settings the phone can't report), and what came of it: blocked is Android no longer
# asking, so only the app's settings can allow it.
PROMPT_PERMISSIONS = frozenset(
    {
        "calls",
        "notifications",
        "rec_files",
        "all_files",
        "folder",
        "battery",
        "autostart",
        "call_log",
        "recorder",
    }
)
PROMPT_OUTCOMES = frozenset({"granted", "denied", "blocked", "not_opened", "unknown"})
MAX_PROMPT_MS = 600_000
# The sound library's Sales X-Ray moments and its packs, plus none and the phone's own sound
# (lead_desk/sound_prefs.py keeps the same lists).
SOUND_EVENTS = (
    "sx.incoming_call",
    "sx.new_lead",
    "sx.new_message",
    "sx.follow_up_due",
    "sx.report_ready",
    "sx.upload_failed",
    "sx.payment",
)
SOUND_PACKS = (
    "glass-v1",
    "glass-v2",
    "glass-v3",
    "warm-v1",
    "warm-v2",
    "warm-v3",
    "pulse-v1",
    "pulse-v2",
    "pulse-v3",
    "A",
    "B",
    "C",
    "none",
    "system",
)
# Where on the screen a rage or dead tap landed: the viewport in 4 rows of 3.
TAP_ZONES = frozenset(f"r{row}c{column}" for row in range(1, 5) for column in range(1, 4))


_ANALYTICS_CONTRACT = Path(__file__).with_name("lake_contracts") / "analytics_events.json"
_FEATURE_VALUES = frozenset(
    json.loads(_ANALYTICS_CONTRACT.read_text(encoding="utf-8"))["columns"]["feature_value"]["enum"]
)


def _event(
    *,
    values: Mapping[str, Iterable[str]] | None = None,
    numbers: Mapping[str, float] | None = None,
    tokens: Iterable[str] = (),
    labels: Iterable[str] = (),
    required: Iterable[str] = (),
    takes_call: bool = False,
    wide: bool = False,
) -> TelemetryEventDefinition:
    # Every event may say where it ran: device class and tier, network and link, app.
    typed = {"device": _DEVICES, "app": _APPS, "tier": TIERS, "net": NETWORKS, "link": LINKS}
    typed.update({key: frozenset(items) for key, items in (values or {}).items()})
    limits = dict(numbers or {})
    codes = frozenset(tokens)
    names = frozenset({"app_version", *labels})
    keys = tuple(sorted({*typed, *limits, *codes, *names}))
    return TelemetryEventDefinition(
        event_version="1.0",
        allowed_payload_keys=keys,
        values=MappingProxyType(typed),
        numbers=MappingProxyType(limits),
        tokens=codes,
        labels=names,
        required=frozenset(required),
        takes_call=takes_call,
        # A wide event may hold every key it lists (at most MAX_WIDE_PAYLOAD_FIELDS); others 20.
        max_fields=min(len(keys), MAX_WIDE_PAYLOAD_FIELDS) if wide else MAX_PAYLOAD_FIELDS,
    )


SALES_XRAY_EVENTS: Mapping[str, TelemetryEventDefinition] = MappingProxyType(
    {
        # Sent once the app has the new session (27 Oct 2026); providers as the sign-in offers them.
        "sx.sign_in": _event(
            values={"method": ("password", "email_code", "google", "apple", "facebook", "pulse")},
            required=("method",),
        ),
        "sx.sign_out": _event(),
        "sx.upload_started": _event(
            values={
                "size_band": ("under_5mb", "5_to_20mb", "over_20mb"),
                "format": ("mp3", "wav", "m4a", "ogg", "flac", "other"),
            }
        ),
        "sx.upload_finished": _event(
            values={"outcome": ("saved", "interrupted", "cancelled")},
            numbers={"seconds": 86_400},
            required=("outcome",),
        ),
        "sx.analysis_seen_done": _event(
            values={"wait_band": ("under_2m", "2_to_5m", "5_to_15m", "over_15m", "unknown")}
        ),
        # A report shown: the view it opened in, brief (one pass) or full, and where from.
        "sx.report_opened": _event(
            values={
                "view": ("report", "coaching", "transcript", "document", "share"),
                "level": ("brief", "full"),
                "source": ("calls", "lead", "prospect", "notification", "link", "upload", "other"),
            },
            required=("view",),
            takes_call=True,
        ),
        # One report section read: its band (and the milliseconds, capped), sent when it
        # leaves the screen or the page is hidden.
        "sx.section_read": _event(
            values={
                "section": REPORT_SECTIONS,
                "skill": SKILLS,
                "look": LOOKS,
                "read_band": READ_BANDS,
            },
            numbers={"dwell_ms": MAX_DWELL_MS},
            required=("section", "read_band"),
            takes_call=True,
        ),
        "sx.section_action": _event(
            values={"section": REPORT_SECTIONS, "skill": SKILLS, "action": SECTION_ACTIONS},
            required=("section", "action"),
            takes_call=True,
        ),
        # A section's deeper analysis asked for on demand.
        "sx.on_demand_requested": _event(
            values={"section": REPORT_SECTIONS, "level": AI_LEVELS},
            required=("section", "level"),
            takes_call=True,
        ),
        # "Get full report" for the whole call.
        "sx.full_report_requested": _event(
            values={"surface": ("call", "report", "lead", "calls"), "level": AI_LEVELS},
            required=("surface",),
            takes_call=True,
        ),
        "sx.reanalyse_requested": _event(
            values={"surface": ("call", "report", "lead", "calls")},
            required=("surface",),
            takes_call=True,
        ),
        "sx.coaching_opened": _event(values={"scope": ("call", "mine", "team")}),
        "sx.clip_played": _event(values={"kind": ("preview", "full")}),
        "sx.paywall_seen": _event(tokens=("surface",)),
        "sx.paywall_clicked": _event(tokens=("surface", "action")),
        "sx.mission_started": _event(),
        "sx.mission_completed": _event(),
        "sx.prospect_edited": _event(tokens=("field",)),
        "sx.outcome_set": _event(tokens=("outcome",), required=("outcome",), takes_call=True),
        "sx.error_shown": _event(tokens=("surface", "code"), required=("surface", "code")),
        # Performance and usage (owner, 24 Oct 2026). A screen shown, the one before it and
        # how long that one was stayed on: flows, drop-offs and the screen heatmap. Since 25
        # Oct also how long it was seen (seen_ms, the time the page was visible: a call in
        # the dialer doesn't count as dwell).
        "sx.screen_viewed": _event(
            values={
                "screen": SCREENS,
                "from": SCREENS | {"none"},
                "nav": ("first", "push", "back", "reload"),
            },
            numbers={"stay_ms": MAX_STAY_MS, "seen_ms": MAX_STAY_MS},
            required=("screen", "nav"),
        ),
        # The page went to the background or closed on a screen, and how long that screen
        # was seen: the last screen's dwell, and where people leave the app.
        "sx.screen_hidden": _event(
            values={"screen": SCREENS, "kind": ("background", "exit")},
            numbers={"seen_ms": MAX_STAY_MS},
            required=("screen", "kind"),
        ),
        # Tap to response: from the tap to the screen settling (no change for 150 ms), and
        # the browser's own input-to-paint time for the same tap.
        "sx.action_timing": _event(
            values={
                "action": ACTIONS,
                "result": ("settled", "timeout", "no_change"),
                "screen": SCREENS,
            },
            numbers={"ms": MAX_ACTION_MS, "paint_ms": MAX_ACTION_MS},
            required=("action", "ms", "result"),
        ),
        # Core Web Vitals per screen; CLS is sent times 1,000.
        "sx.web_vital": _event(
            values={"metric": VITALS, "rating": RATINGS, "screen": SCREENS},
            numbers={"value": MAX_LOAD_MS},
            required=("metric", "value"),
        ),
        # The app's start: from the page or app opening to the first screen working. Since 27
        # Oct 2026 also the CPU test run once the app is idle (cpu_ms: the best of five passes
        # over the same JSON; the tier on every event is this test's once the device has run
        # it) and, on Android, the phone's model ("redmi-note-8-pro"), never an identifier.
        "sx.app_start": _event(
            values={
                "start": ("cold", "warm"),
                "nav_type": ("navigate", "reload", "back_forward", "prerender"),
                "screen": SCREENS,
            },
            numbers={"ms": MAX_LOAD_MS, "cpu_ms": MAX_CPU_MS},
            labels=("model_label",),
            required=("start", "ms"),
        ),
        # A script error: its kind and class, and a fingerprint of where it was thrown (a
        # hash of the error class and the top stack frame's file and line), never its text.
        "sx.js_error": _event(
            values={
                "kind": ERROR_KINDS,
                "error": ERROR_NAMES,
                "source": ERROR_SOURCES,
                "screen": SCREENS,
            },
            labels=("where",),
            required=("kind", "error"),
        ),
        # An API call slower than 1.5 s or failed: its route with every id taken out. Since 27
        # Oct 2026 slow means wait_ms, to the answer's first byte (a recording downloading is
        # not a slow server), and never while the page was out of view.
        "sx.api_timing": _event(
            values={
                "status": API_STATUSES,
                "screen": SCREENS,
                "band": ("lt100", "100_300", "300_1000", "1000_3000", "3000_10000", "ge10000"),
                "background": ("yes", "no"),
            },
            tokens=("endpoint",),
            required=("endpoint", "status", "band", "background"),
        ),
        "sx.tap": _event(
            values={"target": TAP_TARGETS, "zone": TAP_ZONES, "screen": SCREENS},
            required=("target", "zone", "screen"),
        ),
        "sx.scroll_depth": _event(
            values={"screen": SCREENS},
            numbers={"depth": 100},
            required=("screen", "depth"),
        ),
        "sx.route_timing": _event(
            values={
                "screen": SCREENS,
                "nav": ("first", "push", "back"),
                "band": ("lt100", "100_300", "300_1000", "1000_3000", "3000_10000", "ge10000"),
            },
            required=("screen", "nav", "band"),
        ),
        "sx.api_slow": _event(
            values={"status": API_STATUSES, "screen": SCREENS},
            tokens=("endpoint",),
            numbers={"ms": MAX_LOAD_MS, "wait_ms": MAX_LOAD_MS},
            required=("endpoint", "status", "ms"),
        ),
        # Three or more taps in a second on one spot, or a tap that changed nothing. Since 25
        # Oct also where: the screen zone, the element as the code names it (its
        # data-sx-action or data-sx-feature, or its style's name, e.g.
        # "leads-table.stagechip"; never its words) and a fingerprint of its place on the page.
        "sx.tap_issue": _event(
            values={
                "kind": ("rage", "dead"),
                "target": TAP_TARGETS,
                "action": ACTIONS,
                "screen": SCREENS,
                "zone": TAP_ZONES,
            },
            labels=("element", "where"),
            required=("kind", "target"),
        ),
        # Values are a code enum. Provisioning a control never exposes a live form value.
        "sx.feature_used": _event(
            values={
                "screen": SCREENS,
                "kind": (
                    "other",
                    "tap",
                    "change",
                    "toggle",
                    "open",
                    "close",
                    "submit",
                    "swipe",
                    "refresh",
                    "more",
                    "long_press",
                    "searched",
                    "search_cleared",
                ),
                "action": ("call_start", "complete", "dismiss", "next", "previous", "snooze"),
                "value": _FEATURE_VALUES,
                "query_len": ("1-2", "3-5", "6+"),
                "results": ("0", "1-5", "6-20", "21+"),
                "target": TAP_TARGETS,
                "zone": TAP_ZONES,
            },
            tokens=("feature",),
            required=("feature",),
        ),
        # Shake to report (26 Oct 2026): opened, or a near miss (two swings, not three), with
        # the strongest swing's force in m/s² and the swings counted, to tune from real phones.
        "sx.shake": _event(
            values={"outcome": ("opened", "near")},
            numbers={"peak": 200, "swings": 20},
            required=("outcome",),
        ),
        # Calling a lead (27 Oct 2026, the first-tap Call fix): a call that really started (by touch
        # or by click), a touch a glide would have lost (rescued), a touch on Call that placed no
        # call (a drag, a finger that moved, a long press), and the phone app's hand-off steps with
        # their time. Codes and milliseconds only, never a number or a lead.
        "sx.phone_call": _event(
            values={
                "step": (
                    "started",
                    "rescued",
                    "touch_no_call",
                    "status",
                    "permits",
                    "bridge_ok",
                    "bridge_error",
                    "fallback_tel",
                ),
                "via": ("touch", "click"),
                "why": ("drag", "moved", "long", "timeout", "error"),
                "mode": ("dialer", "direct", "browser"),
                "screen": SCREENS,
            },
            numbers={"ms": MAX_ACTION_MS},
            required=("step",),
        ),
        # Lead OS (24 Oct 2026, asked by the Lead OS session): the pipeline board and sheet.
        # A stage move: how it was made, whether an AI suggestion made it, the stage kinds
        # either side, how many required fields it asked for, and the wait from opening the
        # stage sheet to saving.
        "sx.lead_stage_moved": _event(
            values={
                "via": ("board", "sheet", "after_call", "table", "bulk", "meeting"),
                "source": ("seller", "ai_suggestion"),
                "from_kind": LEAD_KINDS,
                "to_kind": LEAD_KINDS,
                "wait": WAIT_BANDS,
            },
            numbers={"needs": 4, "wait_ms": MAX_WAIT_MS},
            required=("via", "to_kind"),
        ),
        "sx.board_drag": _event(
            values={"result": ("moved", "sheet", "refused", "undone")}, required=("result",)
        ),
        # From opening a lead to its first call, message or move.
        "sx.lead_open_to_action": _event(
            values={"wait": WAIT_BANDS, "first": ("call", "message", "move")},
            numbers={"wait_ms": MAX_WAIT_MS},
            required=("wait",),
        ),
        # The Android app (1.0.26, asked by the Android session): collected by the app,
        # sent by the page under the same switch (telemetry-auto.tsx drains the bridge).
        # Launch: process start or resume to first paint, and whether the app pages or
        # the live site were shown.
        "sx.app_launch": _event(
            values={"start": ("cold", "warm"), "pages": ("app", "live")},
            numbers={"ms": MAX_ACTION_MS},
            required=("start", "ms"),
        ),
        # Frames drawn in a session, slow (over 16.7 ms) and frozen (over 700 ms).
        "sx.app_frames": _event(
            numbers={
                "frames": 10_000_000,
                "slow": 10_000_000,
                "frozen": 10_000_000,
                "p90_ms": 1_000,
            },
            required=("frames",),
        ),
        # Why the app last closed (Android 11+), counted once each.
        "sx.app_exit": _event(
            values={
                "reason": (
                    "anr",
                    "crash",
                    "crash_native",
                    "low_memory",
                    "excessive_resource",
                    "killed_by_system",
                    "other",
                ),
                "foreground": YES_NO,
            },
            required=("reason",),
        ),
        # Once a day: the phone's make and model, versions and tiers (never an identifier).
        "sx.device_profile": _event(
            values={
                "ram_tier": ("2", "3", "4", "6", "8", "12plus"),
                "low_ram": YES_NO,
                "storage_free": ("lt1", "1to4", "4to16", "16plus"),
                "store": ("direct", "play"),
            },
            numbers={"android": 100, "memory_class": 65_536},
            tokens=("maker",),
            labels=("model_label", "webview"),
        ),
        "sx.device_state": _event(
            values={
                "battery_saver": YES_NO,
                "battery_unrestricted": YES_NO,
                "standby_bucket": (
                    "exempted",
                    "active",
                    "working_set",
                    "frequent",
                    "rare",
                    "restricted",
                    "unknown",
                ),
                "notifications": ("on", "off"),
            }
        ),
        "sx.network_state": _event(
            values={
                "transport": ("wifi", "cellular", "ethernet", "vpn", "other", "none"),
                "metered": YES_NO,
                "validated": YES_NO,
                "down_tier": ("unknown", "lt1", "1to5", "5to20", "20plus"),
                "cell_gen": ("2g", "3g", "4g", "5g", "unknown"),
            }
        ),
        # When a permission changes: each of the app's permissions, granted or not.
        "sx.permission_snapshot": _event(
            values={permission: PERMISSION_STATES for permission in APP_PERMISSIONS}
        ),
        # After each capture scan in the Android app (orchestrator, 3 Nov 2026: the owner's OnePlus
        # waited two hours for recordings): the Phone app, its kind and recording state, each known
        # folder as a code with its state and newest file's age, the media index's call recordings,
        # and how recent lead calls matched. Never a file name, a number or a contact name.
        "sx.capture_scan": _event(
            values={
                "outcome": ("ran", "notices", "workspace", "consent", "off"),
                "kind": ("folder", "private", "unknown"),
                "rec": ("on", "off", "unknown", "private"),
                **{f"f{i}_state": CAPTURE_FOLDER_STATES for i in range(1, CAPTURE_FOLDERS + 1)},
                "picked_covers": YES_NO,
                "hidden": YES_NO,
                "call_log": YES_NO,
                "hold": CAPTURE_HOLDS,
            },
            numbers={
                **{f"f{i}_age_s": CAPTURE_MAX_AGE_S for i in range(1, CAPTURE_FOLDERS + 1)},
                "newest_age_s": CAPTURE_MAX_AGE_S,
                "picked": 20,
                "media_calls_24h": 10_000,
                "files_seen": 10_000,
                "files_matched": 10_000,
                "calls": 1_000,
                "calls_matched": 1_000,
                "calls_none": 1_000,
                "calls_ambiguous": 1_000,
                "none_age_s": CAPTURE_MAX_AGE_S,
                "jobs_waiting": 1_000,
                "jobs_held": 1_000,
            },
            tokens=(
                *(f"f{i}" for i in range(1, CAPTURE_FOLDERS + 1)),
                "picked_folder",
                "media_folder",
            ),
            labels=("dialer",),
            required=("outcome",),
            # Up to 8 folders with a name, state and age each, plus the call counts: about 50
            # keys, so the 20-key cap refused every scan (20 Nov 2026: none ever stored).
            wide=True,
        ),
        # Find my old calls (owner, 20 Nov 2026): a step of the look-back (the card, the phone's
        # scan, the seller's choice, the uploads), where it began and the consent it ran under,
        # with counts: calls found by match (sure, likely, time only), recordings not placed,
        # recordings the phone looked at, calls done and failed. Never a name, number or file.
        "sx.old_calls": _event(
            values={
                "stage": OLD_CALLS_STAGES,
                "entry": ("calls", "card", "setup"),
                "consent": ("on", "off", "ask", "unavailable"),
            },
            numbers={
                "found": 1_000,
                "sure": 1_000,
                "likely": 1_000,
                "time_only": 1_000,
                "unplaced": 1_000,
                "scanned": 10_000,
                "done": 1_000,
                "failed": 1_000,
                "took_ms": 3_600_000,
            },
            required=("stage",),
        ),
        # A seller's changes this device holds that the server doesn't have yet
        # (sync/write-queue.ts): how many wait, how many the server refused when sent
        # again, and the oldest one's age in minutes. Counts only, never what they say.
        "sx.writes_waiting": _event(
            numbers={"waiting": 1_000, "refused": 1_000, "oldest_min": 43_200},
            required=("waiting",),
        ),
        "sx.lead_suggestion": _event(
            values={
                "action": ("shown", "accepted", "changed", "dismissed"),
                "from": ("call", "chat", "rule"),
            },
            required=("action",),
        ),
        # Sounds (round-2 board 4, 20 Nov 2026; brand kit SOUND-PICKER.md): a sound picked for a
        # moment (just me, the team, or a personal workspace's phone), a preview, and what really
        # played, one in ten. The library's moments and packs only, never a file.
        "sx.sound_picked": _event(
            values={"event": SOUND_EVENTS, "pack": SOUND_PACKS, "scope": ("me", "team", "phone")},
            required=("event", "pack", "scope"),
        ),
        "sx.sound_previewed": _event(
            values={"event": SOUND_EVENTS, "pack": SOUND_PACKS}, required=("pack",)
        ),
        "sx.sound_played": _event(
            values={
                "event": SOUND_EVENTS,
                "pack": SOUND_PACKS,
                "platform": ("web", "android", "ios"),
            },
            required=("event", "pack"),
        ),
        # A journey of several steps (telemetry-flows.ts): its start, each step reached, a
        # Continue or Save refused for something missing (blocked), and how it ended: done,
        # skipped, cancelled, left half way (abandon) or failed. With the step, its place,
        # the number of steps, what was left to do and the time since the start.
        "sx.flow": _event(
            values={
                "flow": FLOWS,
                "outcome": FLOW_OUTCOMES,
                "step": FLOW_STEPS,
                "via": FLOW_VIAS,
            },
            numbers={
                "index": MAX_FLOW_COUNT,
                "steps": MAX_FLOW_COUNT,
                "left": MAX_FLOW_COUNT,
                "ms": MAX_FLOW_MS,
            },
            required=("flow", "outcome"),
        ),
        # One Android permission or settings screen asked for in phone setup (all of it,
        # or one Fix from Settings), what came of it and how long the answer took.
        "sx.permission_prompt": _event(
            values={
                "permission": PROMPT_PERMISSIONS,
                "outcome": PROMPT_OUTCOMES,
                "via": ("prompt", "settings"),
                "from": ("setup", "fix"),
            },
            numbers={"ms": MAX_PROMPT_MS},
            required=("permission", "outcome"),
        ),
    }
)

# The words people are shown about usage analytics, one entry per version (the Sales X-Ray
# privacy page's "Usage analytics" section, word for word; a test pins them). Every stored
# event and every opt-out or opt-in records the version. A change of words is a new version,
# never an edit (supersede, never overwrite).
# v1 (24 Oct 2026, 00:00 IST) was the web app's alone; v2 adds what the Android app records
# (1.0.26) and Firebase Crashlytics, so its words change and so does the version.
# v2 named app 1.0.25 until 24 Oct, corrected to 1.0.26 (1.0.25 is the review build with no
# telemetry) before it shipped or anything was recorded under it.
# v3 (owner, 28 Oct 2026: Microsoft Clarity, "get that done") keeps v2's words and adds
# Clarity's session replays and heatmaps, so its words change and so does the version.
NOTICE_V1 = "sx-product-analytics-2026-10-24-v1"
NOTICE_V2 = "sx-product-analytics-2026-10-24-v2"
NOTICE_VERSION = "sx-product-analytics-2026-10-28-v3"
# v3 is in force from 21:00 UTC on 27 Oct 2026 (02:30 IST, 28 Oct): already past when it was
# written and before any release could carry it, so recording never pauses for a notice not
# yet in force (sales_xray_consent's since()). v2 was in force from 22:30 UTC on 23 Oct 2026.
NOTICE_EFFECTIVE_AT = datetime(2026, 10, 27, 21, 0, tzinfo=UTC)
_V2_WORDS = (
    "Sales X-Ray records how its app is used and how fast it responds, to make it faster, "
    "easier to use and cheaper to run. It records the screens and report sections you open"
    " and for how long, taps and how quickly the app responds to them, errors, page speed,"
    " the app version and the type of device and network. In the Android app it also "
    "records how the app itself runs (how fast it starts, how smoothly it draws and why it"
    " last closed), the phone's make, model, Android and WebView versions, its memory and "
    "free-storage tier, its battery-saver and notification settings, its network type and "
    "speed tier, and which of the app's permissions are on. It never records call content,"
    " transcripts, lead names, phone numbers, email addresses, contacts or location. "
    "Records are kept for 180 days and are never used to score you or to set your access, "
    "payments or plan.",
    "This is on in every workspace unless it is turned off. You can turn it off for "
    "yourself at any time in Settings, Privacy; an owner or admin can turn it off for the "
    "whole workspace there. Sandbox workspaces never record it. Crash reports from the "
    "Android app go to Firebase Crashlytics (provided by Google); from app version 1.0.26 "
    "they stop too when this is turned off.",
)
NOTICES: Mapping[str, tuple[str, ...]] = MappingProxyType(
    {
        NOTICE_V1: (
            "Sales X-Ray records how its app is used and how fast it responds, to make it "
            "faster, easier to use and cheaper to run. It records the screens and report "
            "sections you open and for how long, taps and how quickly the app responds to "
            "them, errors, page speed, the app version and the type of device and network. "
            "It never records call content, transcripts, lead names, phone numbers or email "
            "addresses. Records are kept for 180 days and are never used to score you or to "
            "set your access, payments or plan.",
            "This is on in every workspace unless it is turned off. You can turn it off for "
            "yourself at any time in Settings, Privacy; an owner or admin can turn it off for "
            "the whole workspace there. Sandbox workspaces never record it.",
        ),
        NOTICE_V2: _V2_WORDS,
        NOTICE_VERSION: (
            *_V2_WORDS,
            "While this is on for someone signed in, Sales X-Ray may also use Microsoft Clarity "
            "(provided by Microsoft Corporation, USA) to see where its screens are hard to use: "
            "replays of how pages are used and heatmaps of taps and scrolling, on the web and in "
            "the Android app. All text, and everything in leads, calls, reports, transcripts and "
            "chats, is masked on your device before anything reaches Clarity, and Sales X-Ray "
            "never tells Clarity who you are. Clarity stores two cookies of its own to link a "
            "visit's pages, keeps replays for 30 days (13 months for one we save to study) and "
            "heatmaps for 13 months. When this is turned off, Clarity stops from the next time the "
            "app opens.",
        ),
    }
)


def call_ref(inner: bytes, outer: bytes, recording_id: UUID | str) -> str:
    """``c_`` and 16 hex characters of HMAC(key, ``call:`` and the recording id)."""
    message = f"call:{recording_id}".encode()
    digest = hashlib.sha256(outer + hashlib.sha256(inner + message).digest()).hexdigest()
    return CALL_REF_PREFIX + digest[:CALL_REF_LENGTH]


def call_refs(
    connection: Any, tenant_id: UUID, call_ids: frozenset[UUID], now: datetime
) -> dict[UUID, str]:
    """Each call id found in this workspace, with its recording's reference."""
    if not call_ids:
        return {}
    rows = connection.execute(
        select(
            ConversationGuestSubmission.submission_id, ConversationGuestSubmission.recording_id
        ).where(
            ConversationGuestSubmission.tenant_id == tenant_id,
            ConversationGuestSubmission.submission_id.in_(sorted(call_ids)),
        )
    ).all()
    if not rows:
        return {}
    inner, outer = ensure_key(connection, now)
    return {submission: call_ref(inner, outer, recording) for submission, recording in rows}


SALES_XRAY_SURFACE = TelemetrySurface(
    events=SALES_XRAY_EVENTS,
    routes=frozenset(SALES_XRAY_ROUTE_TEMPLATES),
    provenance_source=PROVENANCE_SOURCE,
    provenance_version=PROVENANCE_VERSION,
    disclaimer=(
        "Sales X-Ray product telemetry is disposable usage and performance analytics, on unless "
        "a person or workspace turns it off: screens and report sections opened and for how "
        "long, taps and response times, errors and page speed, never call content. It never "
        "creates progress, payment, access, audit or scoring state."
    ),
    call_refs=call_refs,
    person_daily_cap=PERSON_DAILY_CAP,
    purge_every=timedelta(hours=1),
)


class SalesXrayAdmission:
    """A coarse per-process shield: at most ``per_minute`` events per workspace a minute.

    The durable limit is the per-person daily cap the intake counts in the database.
    """

    def __init__(
        self, *, per_minute: int = 1200, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self._per_minute = per_minute
        self._clock = clock
        self._windows: dict[UUID, tuple[float, int]] = {}
        self._lock = threading.Lock()

    def admit(self, *, tenant_id: UUID, event_count: int, payload_bytes: int) -> bool:
        now = self._clock()
        with self._lock:
            start, used = self._windows.get(tenant_id, (now, 0))
            if now - start >= 60:
                start, used = now, 0
            if used + event_count > self._per_minute:
                return False
            self._windows[tenant_id] = (start, used + event_count)
            if len(self._windows) > 10_000:
                for key, (began, _) in list(self._windows.items()):
                    if now - began >= 60:
                        del self._windows[key]
            return True


__all__ = [
    "ACTIONS",
    "AI_LEVELS",
    "CALL_REF_PREFIX",
    "LEAD_KINDS",
    "LINKS",
    "LOOKS",
    "MAX_ACTION_MS",
    "MAX_DWELL_MS",
    "NETWORKS",
    "APP_PERMISSIONS",
    "FLOWS",
    "FLOW_OUTCOMES",
    "FLOW_STEPS",
    "FLOW_VIAS",
    "NOTICES",
    "NOTICE_V1",
    "NOTICE_V2",
    "NOTICE_EFFECTIVE_AT",
    "NOTICE_VERSION",
    "PERSON_DAILY_CAP",
    "PROMPT_OUTCOMES",
    "PROMPT_PERMISSIONS",
    "READ_BANDS",
    "REPORT_SECTIONS",
    "RETENTION_DAYS",
    "RETENTION_POLICY_ID",
    "SALES_XRAY_EVENTS",
    "SALES_XRAY_SURFACE",
    "SCREENS",
    "SECTION_ACTIONS",
    "SKILLS",
    "TAP_ZONES",
    "TIERS",
    "SalesXrayAdmission",
    "call_ref",
    "call_refs",
]
