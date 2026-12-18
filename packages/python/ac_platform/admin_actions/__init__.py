"""Admin actions: one definition each, run by the superadmin CLI/MCP/REST and by an
organisation's own key (core.py has the full note; docs/ops/ADMIN-ACTIONS.md the guide)."""

# Importing a module registers its actions.
import ac_platform.admin_actions.billing
import ac_platform.admin_actions.integrations
import ac_platform.admin_actions.leads
import ac_platform.admin_actions.payments
import ac_platform.admin_actions.people
import ac_platform.admin_actions.people_merge
import ac_platform.admin_actions.profile
import ac_platform.admin_actions.reports
import ac_platform.admin_actions.runner
import ac_platform.admin_actions.workspaces  # noqa: F401
from ac_platform.admin_actions.core import REGISTRY, ActionError, Caller

__all__ = ["REGISTRY", "ActionError", "Caller"]
