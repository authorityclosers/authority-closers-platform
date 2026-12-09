"""Admin actions: one definition each, run by the superadmin CLI/MCP/REST and by an
organisation's own key (core.py has the full note; docs/ops/ADMIN-ACTIONS.md the guide)."""

from ac_platform.admin_actions import leads, people, profile, runner, workspaces  # noqa: F401
from ac_platform.admin_actions.core import REGISTRY, ActionError, Caller

__all__ = ["REGISTRY", "ActionError", "Caller"]
